package ingressnet

import (
	_ "embed"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf16"

	"kubikles/pkg/ingressproxy"
)

//go:embed nrpt.ps1
var nrptScript string

var ownerSID = regexp.MustCompile(`^S-1-[0-9]+(-[0-9]+)+$`)

// Limit module resolution to the system copy of Windows PowerShell in both
// processes. The elevated process gets no paths to user-writable scripts.
const nrptSetup = `$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\Modules"
Import-Module "$PSHOME\Modules\DnsClient\DnsClient.psd1"
`

var errNRPTRollback = errors.New("Windows could not undo all DNS changes. Retry cleanup in Ingress Forwards")

// The only interpolated data is a Windows SID and canonical DNS labels. Neither
// can contain PowerShell syntax, quotes or whitespace. Never evaluate a script
// from a writable location with administrator permissions.
func nrptCommand(owner string, domains []string, port int, commit bool) (string, error) {
	if !ownerSID.MatchString(owner) {
		return "", errors.New("invalid Windows account SID")
	}
	if len(domains) > 0 && port != 53 {
		return "", errors.New("Windows ingress DNS requires TCP and UDP port 53")
	}
	normalized, err := ingressproxy.NormalizeDomains(domains)
	if err != nil {
		return "", err
	}
	for i, domain := range normalized {
		normalized[i] = "'" + domain + "'"
	}
	return fmt.Sprintf("$owner = '%s'\n$domains = @(%s)\n$commit = $%t\n", owner, strings.Join(normalized, ","), commit) + nrptScript, nil
}

// Windows PowerShell accepts UTF-16LE for -EncodedCommand. This keeps argument
// parsing independent of local code pages and the two process boundaries.
func elevationCommand(script string) (string, error) {
	raw, err := binary.Append(nil, binary.LittleEndian, utf16.Encode([]rune(script)))
	if err != nil {
		return "", err
	}
	encoded := base64.StdEncoding.EncodeToString(raw)
	command := `$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\Modules"
try {
    $process = Start-Process -FilePath "$PSHOME\powershell.exe" -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoLogo -NoProfile -NonInteractive -EncodedCommand ` + encoded + `'
    exit $process.ExitCode
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 15
}`
	// Leave room for the process path, options and terminating NUL.
	if len(command) > 32000 {
		return "", errors.New("too many domains for one Windows DNS update. Use fewer or shorter suffixes")
	}
	return command, nil
}

// Only a change or a permission-restricted inspection (10) can lead to UAC.
func applyNRPT(sid string, domains []string, port int, elevated bool, run func(string) (int, string, error)) error {
	script, err := nrptCommand(sid, domains, port, elevated)
	if err != nil {
		return &PreflightError{err}
	}
	if len(nrptSetup)+len(script) > 32000 {
		return &PreflightError{errors.New("too many domains for one Windows DNS update. Use fewer or shorter suffixes")}
	}
	code, detail, err := run(nrptSetup + script)
	if err != nil || code == 0 {
		return err
	}
	if !elevated {
		if code != 10 {
			return &PreflightError{nrptError(code, detail)}
		}
		script, err = nrptCommand(sid, domains, port, true)
		if err != nil {
			return &PreflightError{err}
		}
		command, err := elevationCommand(nrptSetup + script)
		if err != nil {
			return &PreflightError{err}
		}
		code, detail, err = run(command)
		if err != nil || code == 0 {
			return err
		}
	}
	// The privileged process rechecks policy before writing. A conflict at
	// this point (11) is as safe to abandon as a declined UAC prompt (15).
	if code == 11 || code == 15 {
		return &PreflightError{nrptError(code, detail)}
	}
	return nrptError(code, detail)
}

func nrptError(code int, detail string) error {
	message := "Windows DNS setup failed. Check that Windows PowerShell and the DnsClient module are available"
	switch code {
	case 11:
		message = "could not verify Windows DNS rules. Check for a conflicting VPN or DNS policy"
	case 12:
		message = "Windows did not apply the DNS rules. Check for a VPN or Group Policy override"
	case 13:
		message = "Windows could not update the DNS rules. Check administrator permissions and retry"
	case 14:
		return errNRPTRollback
	case 15:
		message = "Windows administrator approval was cancelled or unavailable. Retry and approve the DNS change"
	}
	if detail = strings.TrimSpace(detail); detail != "" {
		return fmt.Errorf("%s: %s", message, detail)
	}
	return errors.New(message)
}
