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

// Only this bridge can opt into a helper. Check the context again after
// any native dialog and before probing the pod or changing its containers.
func (a *App) podFileTarget(namespace, pod, container, permission, expectedContext string) (*k8s.PodFileTarget, error) {
	if err := a.plugins.require(podFilesPlugin.id, permission); err != nil {
		return nil, err
	}
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	target := a.k8sClient.PodFileTarget(namespace, pod, container)
	if expectedContext != "" && expectedContext != target.ContextName() {
		return nil, fmt.Errorf("context changed while choosing a file")
	}
	if a.plugins.require(podFilesPlugin.id, podFilesHelper) == nil && target.UseFileHelper(a.ctx) {
		a.emitEvent("file:helper", map[string]string{
			"context": target.ContextName(), "namespace": namespace, "pod": pod, "container": container,
			"helper": k8s.EphemeralContainerName,
		})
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
func (a *App) ListPodFiles(namespace, pod, container, path string) ([]PodFileInfo, error) {
	target, err := a.podFileTarget(namespace, pod, container, "", "")
	if err != nil {
		return nil, err
	}
	debug.LogK8s("ListPodFiles called", map[string]interface{}{"namespace": namespace, "pod": pod, "container": container, "path": path})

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
func (a *App) savePodFile(namespace, pod, container, title, filename string,
	download func(*k8s.PodFileTarget, string, k8s.ProgressCallback) error) error {
	if err := a.requirePodTransfer(podFilesDownload); err != nil {
		return err
	}
	contextName := a.GetCurrentContext()
	localPath, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		DefaultFilename: filename, Title: title,
	})
	if err != nil || localPath == "" {
		return err
	}
	target, err := a.podFileTarget(namespace, pod, container, podFilesDownload, contextName)
	if err != nil {
		return err
	}
	progress := a.podTransferProgress(target.ContextName(), namespace, pod, container)
	progress(k8s.FileProgress{Operation: "download", FileName: filename, TotalBytes: -1})
	if err := download(target, localPath, progress); err != nil {
		progress(k8s.FileProgress{Operation: "download", FileName: filename, Done: true, Error: err.Error()})
		return err
	}
	return nil
}

// DownloadPodFile downloads a file from a pod to the local filesystem.
func (a *App) DownloadPodFile(namespace, pod, container, remotePath string) error {
	return a.savePodFile(namespace, pod, container, "Save File", path.Base(remotePath),
		func(target *k8s.PodFileTarget, localPath string, progress k8s.ProgressCallback) error {
			return target.DownloadFile(a.ctx, remotePath, localPath, progress)
		})
}

// DownloadPodFolder downloads a folder from a pod as a tar.gz file.
func (a *App) DownloadPodFolder(namespace, pod, container, remotePath string) error {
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
	return a.savePodFile(namespace, pod, container, "Save Folder as Archive", folder+".tar.gz",
		func(target *k8s.PodFileTarget, localPath string, progress k8s.ProgressCallback) error {
			return target.DownloadFolder(a.ctx, remotePath, localPath, progress)
		})
}

// DownloadPodFiles downloads selected directory entries as one archive.
func (a *App) DownloadPodFiles(namespace, pod, container, basePath string, names []string) error {
	if len(names) == 0 {
		return fmt.Errorf("select at least one file or directory")
	}
	filename := fmt.Sprintf("%s_%s_%d.tar.gz", pod, container, time.Now().Unix())
	return a.savePodFile(namespace, pod, container, "Save Files as Archive", filename,
		func(target *k8s.PodFileTarget, localPath string, progress k8s.ProgressCallback) error {
			return target.DownloadFiles(a.ctx, basePath, names, localPath, progress)
		})
}

// UploadToPod uploads a file to a pod using file picker dialog
func (a *App) UploadToPod(namespace, pod, container, remotePath string) error {
	if err := a.requirePodTransfer(podFilesWrite); err != nil {
		return err
	}
	debug.LogK8s("UploadToPod called", map[string]interface{}{"namespace": namespace, "pod": pod, "container": container, "remotePath": remotePath})

	contextName := a.GetCurrentContext()
	// Open file picker dialog
	localPath, err := runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title: "Select File to Upload",
	})
	if err != nil {
		return err
	}
	if localPath == "" {
		return nil // User canceled
	}

	return a.uploadFileInternal(contextName, namespace, pod, container, localPath, remotePath)
}

// UploadFileToPod handles desktop drag and drop.
func (a *App) UploadFileToPod(namespace, pod, container, localPath, remotePath string) error {
	return a.uploadFileInternal(a.GetCurrentContext(), namespace, pod, container, localPath, remotePath)
}

func (a *App) uploadFileInternal(contextName, namespace, pod, container, localPath, remotePath string) error {
	if err := a.requirePodTransfer(podFilesWrite); err != nil {
		return err
	}
	stat, err := os.Stat(localPath)
	if err != nil {
		return fmt.Errorf("failed to stat local file: %w", err)
	}
	target, err := a.podFileTarget(namespace, pod, container, podFilesWrite, contextName)
	if err != nil {
		return err
	}

	progress := a.podTransferProgress(target.ContextName(), namespace, pod, container)
	filename := stat.Name()
	targetPath := remotePath
	if targetPath == "" || targetPath[len(targetPath)-1] == '/' {
		targetPath = targetPath + filename
	}

	progress(k8s.FileProgress{Operation: "upload", FileName: filename, TotalBytes: stat.Size()})
	if stat.IsDir() {
		err = target.UploadFolder(a.ctx, localPath, remotePath, progress)
	} else {
		err = target.UploadFile(a.ctx, localPath, targetPath, progress)
	}
	if err != nil {
		progress(k8s.FileProgress{Operation: "upload", FileName: filename, Done: true, Error: err.Error()})
	}
	return err
}

// CreatePodDirectory creates a directory in a pod
func (a *App) CreatePodDirectory(namespace, pod, container, dirPath string) error {
	target, err := a.podFileTarget(namespace, pod, container, podFilesWrite, "")
	if err != nil {
		return err
	}
	debug.LogK8s("CreatePodDirectory called", map[string]interface{}{"namespace": namespace, "pod": pod, "container": container, "path": dirPath})
	return target.CreateDirectory(a.ctx, dirPath)
}

// DeletePodFile deletes a file or directory in a pod
func (a *App) DeletePodFile(namespace, pod, container, filePath string) error {
	target, err := a.podFileTarget(namespace, pod, container, podFilesWrite, "")
	if err != nil {
		return err
	}
	debug.LogK8s("DeletePodFile called", map[string]interface{}{"namespace": namespace, "pod": pod, "container": container, "path": filePath})
	return target.DeleteFile(a.ctx, filePath)
}
