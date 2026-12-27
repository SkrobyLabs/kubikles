package app

import (
	"fmt"
	"os"
	"path"
	"strings"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"kubikles/pkg/debug"
	"kubikles/pkg/k8s"
)

const (
	podFilesDownload = "pod.files.download"
	podFilesWrite    = "pod.files.write"
	podFilesHelper   = "pod.files.helper"
)

var podFilesPlugin = bundledPlugin{
	id: "pod-files", name: "Pod Files",
	description: "Browse files in a pod using Kubernetes exec. File transfers and helper containers are optional.",
	permissions: map[string]bool{podFilesDownload: true, podFilesWrite: true, podFilesHelper: true},
}

// Native pickers and dropped local paths belong to the desktop. Check before
// showing a dialog, then authorize again after it returns, before any I/O.
func (a *App) requirePodTransfer(permission string) error {
	if err := a.plugins.require(podFilesPlugin.id, permission); err != nil {
		return err
	}
	if !a.plugins.desktop {
		return fmt.Errorf("pod file transfers require the desktop application")
	}
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return nil
}

// PodFileScope is captured when a tab connects. Helper fallback is available
// only on directory listing. Subsequent operations must use the reviewed filesystem.
type PodFileScope struct {
	Context   string `json:"context"`
	Namespace string `json:"namespace"`
	Pod       string `json:"pod"`
	UID       string `json:"uid"`
	Container string `json:"container"`
	Mode      string `json:"mode"` // direct, fallback or helper
}

func (a *App) podFileTarget(scope PodFileScope, permission, filePath string, preview bool) (*k8s.PodFileTarget, error) {
	if err := a.plugins.require(podFilesPlugin.id, permission); err != nil {
		return nil, err
	}
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	target := a.k8sClient.PodFileTarget(scope.Namespace, scope.Pod, scope.Container)
	if scope.Context == "" || target.ContextName() != scope.Context {
		return nil, fmt.Errorf("context changed. Reconnect to Files")
	}
	if scope.Mode != "direct" && scope.Mode != "helper" && !(scope.Mode == "fallback" && permission == "") {
		return nil, fmt.Errorf("select the file access method again")
	}
	if err := target.VerifyIdentity(a.ctx, scope.UID, filePath, permission == podFilesWrite, preview); err != nil {
		return nil, err
	}
	if scope.Mode != "direct" {
		if err := a.plugins.require(podFilesPlugin.id, podFilesHelper); err != nil {
			return nil, err
		}
		if target.UseFileHelper(a.ctx) {
			a.emitEvent("file:helper", map[string]string{
				"context": scope.Context, "namespace": scope.Namespace, "pod": scope.Pod, "container": scope.Container, "helper": k8s.EphemeralContainerName,
			})
		} else if scope.Mode == "helper" {
			return nil, fmt.Errorf("helper filesystem unavailable. Refresh Files")
		}
	}
	return target, nil
}

// Scope progress to the originating tab. Other pods and containers may have
// mounted file browsers too, including links still awaiting confirmation.
func (a *App) podTransferProgress(contextName, namespace, pod, container string) k8s.ProgressCallback {
	return func(p k8s.FileProgress) {
		a.emitEvent("file:progress", map[string]any{
			"context": contextName, "namespace": namespace, "pod": pod, "container": container,
			"operation": p.Operation, "fileName": p.FileName, "bytesTransferred": p.BytesTransferred,
			"totalBytes": p.TotalBytes, "done": p.Done, "error": p.Error,
		})
	}
}

// PodFileInfo represents a file or directory in a pod (re-exported for Wails binding)
type PodFileInfo struct {
	Name        string `json:"name"`
	IsDir       bool   `json:"isDir"`
	Size        int64  `json:"size"`
	Permissions string `json:"permissions"`
	Owner       string `json:"owner"`
	Group       string `json:"group"`
	ModTime     string `json:"modTime"`
}

// ListPodFiles lists files in a directory inside a pod
func (a *App) ListPodFiles(scope PodFileScope, path string) ([]PodFileInfo, error) {
	target, err := a.podFileTarget(scope, "", path, false)
	if err != nil {
		return nil, err
	}
	debug.LogK8s("ListPodFiles called", map[string]interface{}{"namespace": scope.Namespace, "pod": scope.Pod, "container": scope.Container, "path": path})

	files, err := target.ListFiles(a.ctx, path)
	if err != nil {
		return nil, err
	}

	// Convert to PodFileInfo
	result := make([]PodFileInfo, len(files))
	for i, f := range files {
		result[i] = PodFileInfo{
			Name:        f.Name,
			IsDir:       f.IsDir,
			Size:        f.Size,
			Permissions: f.Permissions,
			Owner:       f.Owner,
			Group:       f.Group,
			ModTime:     f.ModTime,
		}
	}

	return result, nil
}

// All three download actions share one authorization and save-dialog path.
func (a *App) savePodFile(scope PodFileScope, remotePath, title, filename string,
	download func(*k8s.PodFileTarget, string, k8s.ProgressCallback) error) error {
	if err := a.requirePodTransfer(podFilesDownload); err != nil {
		return err
	}
	localPath, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		DefaultFilename: filename, Title: title,
	})
	if err != nil {
		return err
	}
	if localPath == "" {
		return fmt.Errorf("download cancelled")
	}
	target, err := a.podFileTarget(scope, podFilesDownload, remotePath, false)
	if err != nil {
		return err
	}
	progress := a.podTransferProgress(target.ContextName(), scope.Namespace, scope.Pod, scope.Container)
	progress(k8s.FileProgress{Operation: "download", FileName: filename, TotalBytes: -1})
	if err := download(target, localPath, progress); err != nil {
		progress(k8s.FileProgress{Operation: "download", FileName: filename, Done: true, Error: err.Error()})
		return err
	}
	return nil
}

// DownloadPodFile downloads a file from a pod to the local filesystem.
func (a *App) DownloadPodFile(scope PodFileScope, remotePath string) error {
	return a.savePodFile(scope, remotePath, "Save File", path.Base(remotePath),
		func(target *k8s.PodFileTarget, localPath string, progress k8s.ProgressCallback) error {
			return target.DownloadFile(a.ctx, remotePath, localPath, progress)
		})
}

// DownloadPodFolder downloads a folder from a pod as a tar.gz file.
func (a *App) DownloadPodFolder(scope PodFileScope, remotePath string) error {
	folder := path.Base(remotePath)
	if folder == "." || folder == "/" {
		folder = "root"
	}
	// macOS treats bundle extensions specially in the save dialog.
	for _, ext := range []string{".app", ".bundle", ".framework", ".plugin", ".kext"} {
		if strings.HasSuffix(strings.ToLower(folder), ext) {
			folder = folder[:len(folder)-len(ext)] + "_" + ext[1:]
			break
		}
	}
	return a.savePodFile(scope, remotePath, "Save Folder as Archive", folder+".tar.gz",
		func(target *k8s.PodFileTarget, localPath string, progress k8s.ProgressCallback) error {
			return target.DownloadFolder(a.ctx, remotePath, localPath, progress)
		})
}

// DownloadPodFiles downloads selected directory entries as one archive.
func (a *App) DownloadPodFiles(scope PodFileScope, basePath string, names []string) error {
	if len(names) == 0 {
		return fmt.Errorf("select at least one file or directory")
	}
	filename := fmt.Sprintf("%s_%s_%d.tar.gz", scope.Pod, scope.Container, time.Now().Unix())
	return a.savePodFile(scope, basePath, "Save Files as Archive", filename,
		func(target *k8s.PodFileTarget, localPath string, progress k8s.ProgressCallback) error {
			return target.DownloadFiles(a.ctx, basePath, names, localPath, progress)
		})
}

// ChoosePodUpload does no transfer. Picking a file leads to a destination and conflict review.
func (a *App) ChoosePodUpload() (string, error) {
	if err := a.requirePodTransfer(podFilesWrite); err != nil {
		return "", err
	}
	return runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{Title: "Select file to review"})
}

func (a *App) PreviewPodText(scope PodFileScope, filePath string) (string, error) {
	if err := a.requirePodTransfer(podFilesDownload); err != nil {
		return "", err
	}
	target, err := a.podFileTarget(scope, podFilesDownload, filePath, true)
	if err != nil {
		return "", err
	}
	return target.PreviewText(a.ctx, filePath)
}

func checkUploadDestination(filename string, entries []k8s.FileInfo) error {
	for _, entry := range entries {
		if entry.Name == filename {
			return fmt.Errorf("%s already exists. Refresh and review the conflict", filename)
		}
	}
	return nil
}

// UploadFileToPod handles desktop drop and picker after the same review.
func (a *App) UploadFileToPod(scope PodFileScope, localPath, remotePath string, overwrite bool) error {
	if err := a.requirePodTransfer(podFilesWrite); err != nil {
		return err
	}
	stat, err := os.Stat(localPath)
	if err != nil {
		return fmt.Errorf("failed to stat local file: %w", err)
	}
	filename := stat.Name()
	targetPath := path.Join(remotePath, filename)
	target, err := a.podFileTarget(scope, podFilesWrite, targetPath, false)
	if err != nil {
		return err
	}
	// Refresh just before starting. A conflict that appeared after the
	// review must not silently overwrite a file or merge directories.
	if !overwrite {
		entries, err := target.ListFiles(a.ctx, remotePath)
		if err != nil {
			return err
		}
		if err := checkUploadDestination(filename, entries); err != nil {
			return err
		}
	}
	progress := a.podTransferProgress(target.ContextName(), scope.Namespace, scope.Pod, scope.Container)
	progress(k8s.FileProgress{Operation: "upload", FileName: filename, TotalBytes: stat.Size()})
	if stat.IsDir() {
		err = target.UploadFolder(a.ctx, localPath, remotePath, overwrite, progress)
	} else {
		err = target.UploadFile(a.ctx, localPath, targetPath, overwrite, progress)
	}
	if err != nil {
		progress(k8s.FileProgress{Operation: "upload", FileName: filename, Done: true, Error: err.Error()})
	}
	return err
}

// CreatePodDirectory creates a directory in a pod
func (a *App) CreatePodDirectory(scope PodFileScope, dirPath string) error {
	target, err := a.podFileTarget(scope, podFilesWrite, dirPath, false)
	if err != nil {
		return err
	}
	debug.LogK8s("CreatePodDirectory called", map[string]interface{}{"namespace": scope.Namespace, "pod": scope.Pod, "container": scope.Container, "path": dirPath})
	return target.CreateDirectory(a.ctx, dirPath)
}

// DeletePodFile deletes a file or directory in a pod
func (a *App) DeletePodFile(scope PodFileScope, filePath string) error {
	target, err := a.podFileTarget(scope, podFilesWrite, filePath, false)
	if err != nil {
		return err
	}
	debug.LogK8s("DeletePodFile called", map[string]interface{}{"namespace": scope.Namespace, "pod": scope.Pod, "container": scope.Container, "path": filePath})
	return target.DeleteFile(a.ctx, filePath)
}
