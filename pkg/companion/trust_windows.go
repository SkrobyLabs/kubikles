package companion

import (
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

func trustConfigDir() (string, error) {
	return windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
}

var errWindowsTrustAccess = errors.New("Windows cannot verify owner-only access to the saved certificate. Use a private NTFS folder or your own certificate")

// Use an explicit owner even in an elevated process. A protected DACL with a
// single allow entry prevents permissions from a shared parent being inherited.
// The descriptor is supplied at creation, before writing even staged material.
func trustAttributes() (*windows.SecurityAttributes, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, err
	}
	sid := user.User.Sid.String()
	sd, err := windows.SecurityDescriptorFromString("O:" + sid + "D:P(A;;FA;;;" + sid + ")")
	if err != nil {
		return nil, err
	}
	return &windows.SecurityAttributes{
		Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd,
	}, nil
}

func makeTrustDirectory(path string) error {
	attributes, err := trustAttributes()
	if err != nil {
		return err
	}
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	return windows.CreateDirectory(name, attributes)
}

func checkTrustDirectory(path string) error {
	file, err := openWindowsTrustObject(path, false, true)
	if err != nil {
		return err
	}
	return file.Close()
}

func openTrustFile(path string, create bool) (*os.File, error) {
	return openWindowsTrustObject(path, create, false)
}

func openWindowsTrustObject(path string, create, directory bool) (*os.File, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	var attributes *windows.SecurityAttributes
	access, disposition := uint32(windows.GENERIC_READ), uint32(windows.OPEN_EXISTING)
	if create {
		attributes, err = trustAttributes()
		if err != nil {
			return nil, err
		}
		access |= windows.GENERIC_WRITE
		disposition = windows.CREATE_NEW
	}
	flags := uint32(windows.FILE_FLAG_OPEN_REPARSE_POINT)
	if directory {
		flags |= windows.FILE_FLAG_BACKUP_SEMANTICS
	}
	// Verify the same handle we use for I/O. Never follow a junction or symlink.
	handle, err := windows.CreateFile(name, access, windows.FILE_SHARE_READ|windows.FILE_SHARE_DELETE, attributes, disposition, flags, 0)
	if err != nil {
		return nil, err
	}
	if err := verifyTrustObject(handle, directory); err != nil {
		_ = windows.CloseHandle(handle)
		return nil, err
	}
	return os.NewFile(uintptr(handle), path), nil
}

func verifyTrustObject(handle windows.Handle, directory bool) error {
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
		return err
	}
	if info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 ||
		(info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0) != directory ||
		(!directory && info.NumberOfLinks != 1) {
		return errWindowsTrustAccess
	}
	sd, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return fmt.Errorf("%w: %v", errWindowsTrustAccess, err)
	}
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return err
	}
	owner, _, err := sd.Owner()
	if err != nil || owner == nil || !owner.Equals(user.User.Sid) {
		return errWindowsTrustAccess
	}
	control, _, err := sd.Control()
	if err != nil || control&windows.SE_DACL_PROTECTED == 0 {
		return errWindowsTrustAccess
	}
	acl, _, err := sd.DACL()
	if err != nil || acl == nil || acl.AceCount != 1 {
		return errWindowsTrustAccess
	}
	var ace *windows.ACCESS_ALLOWED_ACE
	if err := windows.GetAce(acl, 0, &ace); err != nil || ace == nil ||
		ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || ace.Header.AceFlags != 0 ||
		!(*windows.SID)(unsafe.Pointer(&ace.SidStart)).Equals(user.User.Sid) {
		return errWindowsTrustAccess
	}
	return nil
}

const protectedPEMType = "KUBIKLES DPAPI KEY"

func protectTrustKey(name string, data []byte) ([]byte, error) {
	encrypted, err := windowsKeyData(name, data, true)
	if err != nil {
		return nil, fmt.Errorf("protect companion key with Windows Data Protection: %w", err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: protectedPEMType, Bytes: encrypted}), nil
}

func unprotectTrustKey(name string, data []byte) ([]byte, error) {
	block, rest := pem.Decode(data)
	if block == nil || block.Type != protectedPEMType || len(rest) != 0 {
		return nil, errors.New("invalid protected companion key")
	}
	plain, err := windowsKeyData(name, block.Bytes, false)
	if err != nil {
		return nil, fmt.Errorf("Windows could not unlock this certificate. Sign in with the account that created it: %w", err)
	}
	return plain, nil
}

func trustBlob(data []byte) (windows.DataBlob, error) {
	size := len(data)
	if size < 1 || size > maxTrustFileSize {
		return windows.DataBlob{}, errors.New("invalid companion key size")
	}
	return windows.DataBlob{Size: uint32(size), Data: &data[0]}, nil
}

// The default DPAPI scope is the current user. Never use LOCAL_MACHINE.
// Bind each encrypted blob to its role so a leaf key cannot stand in for a CA.
func windowsKeyData(name string, data []byte, encrypt bool) ([]byte, error) {
	input, err := trustBlob(data)
	if err != nil {
		return nil, err
	}
	extra, err := trustBlob([]byte("Kubikles Companion v1/" + name))
	if err != nil {
		return nil, err
	}
	var output windows.DataBlob
	if encrypt {
		err = windows.CryptProtectData(&input, nil, &extra, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &output)
	} else {
		err = windows.CryptUnprotectData(&input, nil, &extra, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &output)
	}
	if err != nil {
		return nil, err
	}
	defer func() { _, _ = windows.LocalFree(windows.Handle(unsafe.Pointer(output.Data))) }()
	buf := unsafe.Slice(output.Data, output.Size)
	defer clear(buf)
	return append([]byte(nil), buf...), nil
}
