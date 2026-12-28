package k8s

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/tools/clientcmd"
	"k8s.io/client-go/tools/remotecommand"
	"k8s.io/client-go/transport/spdy"
)

const (
	// EphemeralContainerName is the name used for the file helper ephemeral container
	EphemeralContainerName = "kk-file-helper"
	// EphemeralContainerImage is the image used for the ephemeral container
	EphemeralContainerImage = "busybox:stable"
)

// FileInfo represents a file or directory in a pod
type FileInfo struct {
	Name        string `json:"name"`
	IsDir       bool   `json:"isDir"`
	Size        int64  `json:"size"`
	Permissions string `json:"permissions"`
	Owner       string `json:"owner"`
	Group       string `json:"group"`
	ModTime     string `json:"modTime"`
}

// FileProgress represents progress of a file transfer operation
type FileProgress struct {
	Operation        string `json:"operation"` // "upload" or "download"
	FileName         string `json:"fileName"`
	BytesTransferred int64  `json:"bytesTransferred"`
	TotalBytes       int64  `json:"totalBytes"` // -1 if unknown
	Done             bool   `json:"done"`
	Error            string `json:"error,omitempty"`
}

// ProgressCallback is called during file transfers to report progress
type ProgressCallback func(progress FileProgress)

// PodFileTarget binds every step of a file operation to one client and
// container, even if the user switches contexts during a transfer.
type PodFileTarget struct {
	clientset                              kubernetes.Interface
	configLoading                          clientcmd.ClientConfig
	contextName, namespace, pod, container string
}

// PodFileTarget takes a snapshot without performing any network operations.
func (c *Client) PodFileTarget(namespace, pod, container string) *PodFileTarget {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return &PodFileTarget{
		clientset: c.clientset, configLoading: c.configLoading, contextName: c.currentContext,
		namespace: namespace, pod: pod, container: container,
	}
}

func (c *PodFileTarget) ContextName() string { return c.contextName }

// ListFiles lists files in a directory inside a pod.
func (c *PodFileTarget) ListFiles(ctx context.Context, dirPath string) ([]FileInfo, error) {
	if dirPath == "" {
		dirPath = "/"
	}

	// Use ls with consistent output format
	// -l: long format, -a: all files, -L: follow symlinks for type detection
	// --time-style=long-iso: consistent time format
	// We avoid -h (human readable) to get exact byte sizes
	cmd := []string{"ls", "-laL", "--time-style=long-iso", dirPath}

	stdout, _, err := c.execInPod(ctx, cmd)
	if err != nil {
		// Try without -L (some systems don't support it or have broken symlinks)
		cmd = []string{"ls", "-la", "--time-style=long-iso", dirPath}
		stdout, _, err = c.execInPod(ctx, cmd)
		if err != nil {
			// Final fallback: basic ls
			cmd = []string{"ls", "-la", dirPath}
			var stderr string
			stdout, stderr, err = c.execInPod(ctx, cmd)
			if err != nil {
				return nil, fmt.Errorf("failed to list files: %w, stderr: %s", err, stderr)
			}
		}
	}

	return parseListOutput(stdout), nil
}

// parseListOutput parses ls -la output into FileInfo structs
func parseListOutput(output string) []FileInfo {
	var files []FileInfo
	lines := strings.Split(output, "\n")

	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "total") {
			continue
		}

		fi := parseLsLine(line)
		if fi != nil && fi.Name != "." {
			files = append(files, *fi)
		}
	}

	// Sort: directories first, then alphabetically by name
	sort.Slice(files, func(i, j int) bool {
		if files[i].IsDir != files[j].IsDir {
			return files[i].IsDir
		}
		return strings.ToLower(files[i].Name) < strings.ToLower(files[j].Name)
	})

	return files
}

// parseLsLine parses a single line from ls -la output
func parseLsLine(line string) *FileInfo {
	// ls -la output format:
	// -rw-r--r-- 1 root root 1234 2024-01-15 10:30 filename
	// drwxr-xr-x 2 root root 4096 2024-01-15 10:30 dirname
	fields := strings.Fields(line)
	if len(fields) < 8 {
		return nil
	}

	perms := fields[0]
	owner := fields[2]
	group := fields[3]

	// Size is typically field 4, but could vary
	sizeStr := fields[4]
	size, _ := strconv.ParseInt(sizeStr, 10, 64)

	// Find the filename - it's everything after the timestamp
	// Look for date pattern (YYYY-MM-DD or Mon DD or similar)
	nameStartIdx := 0
	for i := 5; i < len(fields); i++ {
		// Check if this looks like a time (HH:MM)
		if strings.Contains(fields[i], ":") && len(fields[i]) <= 5 {
			nameStartIdx = i + 1
			break
		}
		// Check for year (4 digits)
		if len(fields[i]) == 4 {
			if _, err := strconv.Atoi(fields[i]); err == nil {
				nameStartIdx = i + 1
				break
			}
		}
	}

	if nameStartIdx == 0 || nameStartIdx >= len(fields) {
		// Fallback: assume standard format with date and time
		if len(fields) >= 9 {
			nameStartIdx = 8
		} else {
			return nil
		}
	}

	name := strings.Join(fields[nameStartIdx:], " ")
	// Handle symlinks: "name -> target"
	if idx := strings.Index(name, " -> "); idx != -1 {
		name = name[:idx]
	}

	// Build modTime from available fields
	modTime := ""
	if nameStartIdx >= 2 {
		modTime = strings.Join(fields[5:nameStartIdx], " ")
	}

	return &FileInfo{
		Name:        name,
		IsDir:       perms[0] == 'd',
		Size:        size,
		Permissions: perms,
		Owner:       owner,
		Group:       group,
		ModTime:     modTime,
	}
}

// GetFileSize gets the size of a file in a pod
func (c *PodFileTarget) GetFileSize(ctx context.Context, filePath string) (int64, error) {
	cmd := []string{"stat", "-c", "%s", filePath}
	stdout, _, err := c.execInPod(ctx, cmd)
	if err != nil {
		// Try macOS/BSD stat format
		cmd = []string{"stat", "-f", "%z", filePath}
		var stderr string
		stdout, stderr, err = c.execInPod(ctx, cmd)
		if err != nil {
			return -1, fmt.Errorf("failed to get file size: %w, stderr: %s", err, stderr)
		}
	}

	size, err := strconv.ParseInt(strings.TrimSpace(stdout), 10, 64)
	if err != nil {
		return -1, fmt.Errorf("failed to parse file size: %w", err)
	}

	return size, nil
}

// DownloadFile downloads a file from a pod to local filesystem
func (c *PodFileTarget) DownloadFile(ctx context.Context, remotePath, localPath string, progress ProgressCallback) error {
	// Get file size first for progress reporting
	totalSize, _ := c.GetFileSize(ctx, remotePath)
	if progress != nil {
		progress(FileProgress{Operation: "download", FileName: path.Base(remotePath), TotalBytes: totalSize})
	}

	// Create local file
	localFile, err := os.Create(localPath)
	if err != nil {
		return fmt.Errorf("failed to create local file: %w", err)
	}
	defer localFile.Close()

	// Use cat for single files
	cmd := []string{"cat", remotePath}

	// Create progress writer
	pw := &progressWriter{
		writer:    localFile,
		fileName:  path.Base(remotePath),
		totalSize: totalSize,
		callback:  progress,
		operation: "download",
	}

	err = c.execInPodStream(ctx, cmd, nil, pw, nil)
	if err != nil {
		os.Remove(localPath)
		return fmt.Errorf("failed to download file: %w", err)
	}

	// Report completion
	if progress != nil {
		progress(FileProgress{
			Operation:        "download",
			FileName:         path.Base(remotePath),
			BytesTransferred: pw.written,
			TotalBytes:       totalSize,
			Done:             true,
		})
	}

	return nil
}

// DownloadFolder downloads a folder from a pod as a tar.gz file
func (c *PodFileTarget) DownloadFolder(ctx context.Context, remotePath, localPath string, progress ProgressCallback) error {
	// Create local file
	localFile, err := os.Create(localPath)
	if err != nil {
		return fmt.Errorf("failed to create local file: %w", err)
	}
	defer localFile.Close()

	// Archive relative to the parent to avoid absolute paths in the archive.
	parentDir := path.Dir(remotePath)
	baseName := path.Base(remotePath)
	cmd := []string{"tar", "-czf", "-", "-C", parentDir, "--", baseName}

	pw := &progressWriter{
		writer:    localFile,
		fileName:  baseName + ".tar.gz",
		totalSize: -1, // Unknown for folders
		callback:  progress,
		operation: "download",
	}

	err = c.execInPodStream(ctx, cmd, nil, pw, nil)
	if err != nil {
		os.Remove(localPath)
		return fmt.Errorf("failed to download folder: %w", err)
	}

	if progress != nil {
		progress(FileProgress{
			Operation:        "download",
			FileName:         baseName + ".tar.gz",
			BytesTransferred: pw.written,
			TotalBytes:       pw.written,
			Done:             true,
		})
	}

	return nil
}

// DownloadFiles downloads multiple files/folders from a pod as a single tar.gz archive
func (c *PodFileTarget) DownloadFiles(ctx context.Context, basePath string, names []string, localPath string, progress ProgressCallback) error {
	// Create local file
	localFile, err := os.Create(localPath)
	if err != nil {
		return fmt.Errorf("failed to create local file: %w", err)
	}
	defer localFile.Close()

	// Treat paths and names as data, including spaces and leading dashes.
	cmd := append([]string{"tar", "-czf", "-", "-C", basePath, "--"}, names...)

	archiveName := path.Base(localPath)
	pw := &progressWriter{
		writer:    localFile,
		fileName:  archiveName,
		totalSize: -1, // Unknown for multi-file archive
		callback:  progress,
		operation: "download",
	}

	err = c.execInPodStream(ctx, cmd, nil, pw, nil)
	if err != nil {
		os.Remove(localPath)
		return fmt.Errorf("failed to download files: %w", err)
	}

	if progress != nil {
		progress(FileProgress{
			Operation:        "download",
			FileName:         archiveName,
			BytesTransferred: pw.written,
			TotalBytes:       pw.written,
			Done:             true,
		})
	}

	return nil
}

// Keep existing files at extraction too, in case a name appeared between
// refreshing the directory and streaming the archive.
func extractUpload(directory string, compressed, overwrite bool) []string {
	flags := "-x"
	if compressed {
		flags += "z"
	}
	if !overwrite {
		flags += "k"
	}
	return []string{"tar", flags + "f", "-", "-C", directory}
}

// UploadFile uploads a local file to a pod
func (c *PodFileTarget) UploadFile(ctx context.Context, localPath, remotePath string, overwrite bool, progress ProgressCallback) error {
	// Open local file
	localFile, err := os.Open(localPath)
	if err != nil {
		return fmt.Errorf("failed to open local file: %w", err)
	}
	defer localFile.Close()

	// Get file info for size
	stat, err := localFile.Stat()
	if err != nil {
		return fmt.Errorf("failed to stat local file: %w", err)
	}

	// Create tar archive in memory with single file
	var tarBuf bytes.Buffer
	tw := tar.NewWriter(&tarBuf)

	hdr := &tar.Header{
		Name: path.Base(remotePath),
		Mode: 0644,
		Size: stat.Size(),
	}

	if err := tw.WriteHeader(hdr); err != nil {
		return fmt.Errorf("failed to write tar header: %w", err)
	}

	if _, err := io.Copy(tw, localFile); err != nil {
		return fmt.Errorf("failed to write file to tar: %w", err)
	}

	if err := tw.Close(); err != nil {
		return fmt.Errorf("failed to close tar writer: %w", err)
	}

	// Extract tar in the target directory
	targetDir := path.Dir(remotePath)
	cmd := extractUpload(targetDir, false, overwrite)

	// Create progress reader
	pr := &progressReader{
		reader:    &tarBuf,
		fileName:  path.Base(localPath),
		totalSize: int64(tarBuf.Len()),
		callback:  progress,
		operation: "upload",
	}

	err = c.execInPodStream(ctx, cmd, pr, io.Discard, nil)
	if err != nil {
		return fmt.Errorf("failed to upload file: %w", err)
	}

	if progress != nil {
		progress(FileProgress{
			Operation:        "upload",
			FileName:         path.Base(localPath),
			BytesTransferred: stat.Size(),
			TotalBytes:       stat.Size(),
			Done:             true,
		})
	}

	return nil
}

// UploadFolder uploads a local folder to a pod as tar
func (c *PodFileTarget) UploadFolder(ctx context.Context, localPath, remotePath string, overwrite bool, progress ProgressCallback) error {
	// Create tar.gz of the local folder
	var buf bytes.Buffer
	gw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gw)

	basePath := path.Base(localPath)

	err := addToTar(tw, localPath, basePath)
	if err != nil {
		return fmt.Errorf("failed to create tar archive: %w", err)
	}

	tw.Close()
	gw.Close()

	// Extract in target directory
	cmd := extractUpload(remotePath, true, overwrite)

	pr := &progressReader{
		reader:    &buf,
		fileName:  basePath,
		totalSize: int64(buf.Len()),
		callback:  progress,
		operation: "upload",
	}

	err = c.execInPodStream(ctx, cmd, pr, io.Discard, nil)
	if err != nil {
		return fmt.Errorf("failed to upload folder: %w", err)
	}

	if progress != nil {
		progress(FileProgress{
			Operation:        "upload",
			FileName:         basePath,
			BytesTransferred: int64(buf.Len()),
			TotalBytes:       int64(buf.Len()),
			Done:             true,
		})
	}

	return nil
}

// CreateDirectory creates a directory in a pod
func (c *PodFileTarget) CreateDirectory(ctx context.Context, dirPath string) error {
	cmd := []string{"mkdir", "-p", dirPath}
	_, stderr, err := c.execInPod(ctx, cmd)
	if err != nil {
		return fmt.Errorf("failed to create directory: %w, stderr: %s", err, stderr)
	}
	return nil
}

// DeleteFile deletes a file or directory in a pod
func (c *PodFileTarget) DeleteFile(ctx context.Context, filePath string) error {
	cmd := []string{"rm", "-rf", filePath}
	_, stderr, err := c.execInPod(ctx, cmd)
	if err != nil {
		return fmt.Errorf("failed to delete file: %w, stderr: %s", err, stderr)
	}
	return nil
}

// execInPod executes a command in a pod and returns stdout/stderr
func (c *PodFileTarget) execInPod(ctx context.Context, cmd []string) (string, string, error) {
	var stdout, stderr bytes.Buffer

	err := c.execInPodStream(ctx, cmd, nil, &stdout, &stderr)
	if err != nil {
		return "", stderr.String(), err
	}

	return stdout.String(), stderr.String(), nil
}

// ExecCommandInPod runs cmd in the given pod/container and returns stdout output.
func (c *Client) ExecCommandInPod(namespace, pod, container string, cmd []string) (string, error) {
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	stdout, stderr, err := c.PodFileTarget(namespace, pod, container).execInPod(ctx, cmd)
	if err != nil {
		if stderr != "" {
			return "", fmt.Errorf("%w: %s", err, stderr)
		}
		return "", err
	}
	return stdout, nil
}

// execInPodStream executes a command in a pod with streaming I/O.
// If stderr is nil, stderr output is captured internally and embedded in the returned error.
func (c *PodFileTarget) execInPodStream(ctx context.Context, cmd []string, stdin io.Reader, stdout io.Writer, stderr io.Writer) error {
	if c.clientset == nil || c.configLoading == nil {
		return fmt.Errorf("pod exec is unavailable in this context")
	}
	// Get REST config from the client config
	restConfig, err := c.configLoading.ClientConfig()
	if err != nil {
		return fmt.Errorf("failed to get REST config: %w", err)
	}

	req := c.clientset.CoreV1().RESTClient().Post().
		Resource("pods").
		Name(c.pod).
		Namespace(c.namespace).
		SubResource("exec").
		VersionedParams(&corev1.PodExecOptions{
			Container: c.container,
			Command:   cmd,
			Stdin:     stdin != nil,
			Stdout:    true,
			Stderr:    true,
			TTY:       false,
		}, scheme.ParameterCodec)

	transport, upgrader, err := spdy.RoundTripperFor(restConfig)
	if err != nil {
		return fmt.Errorf("failed to create exec transport: %w", err)
	}
	transport, err = GuardExecAuthTransport(restConfig, transport)
	if err != nil {
		return fmt.Errorf("failed to guard exec authentication: %w", err)
	}
	exec, err := remotecommand.NewSPDYExecutorForTransports(transport, upgrader, "POST", req.URL())
	if err != nil {
		return fmt.Errorf("failed to create executor: %w", err)
	}

	var stderrBuf bytes.Buffer
	stderrDst := stderr
	if stderrDst == nil {
		stderrDst = &stderrBuf
	}

	streamOpts := remotecommand.StreamOptions{
		Stdout: stdout,
		Stderr: stderrDst,
		Tty:    false,
	}

	if stdin != nil {
		streamOpts.Stdin = stdin
	}

	err = exec.StreamWithContext(ctx, streamOpts)
	if err != nil {
		if stderrStr := stderrBuf.String(); stderrStr != "" {
			return fmt.Errorf("%w: %s", err, stderrStr)
		}
		return err
	}

	return nil
}

// A denied exec, cancellation or connection failure is not evidence that
// tools are missing. Only an explicit result or a missing shell justifies a
// change to the pod.
func (c *PodFileTarget) fileToolsMissing(ctx context.Context) bool {
	cmd := []string{"sh", "-c", "command -v ls >/dev/null && command -v cat >/dev/null && command -v tar >/dev/null || echo missing"}
	out, _, err := c.execInPod(ctx, cmd)
	if err == nil {
		return strings.TrimSpace(out) == "missing"
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, `exec: "sh"`) &&
		(strings.Contains(message, "executable file not found") || strings.Contains(message, "no such file or directory"))
}

// hasEphemeralContainer checks if the ephemeral container already exists
func (c *PodFileTarget) hasEphemeralContainer(ctx context.Context) (bool, bool, error) {
	pod, err := c.clientset.CoreV1().Pods(c.namespace).Get(ctx, c.pod, metav1.GetOptions{})
	if err != nil {
		return false, false, err
	}

	for _, ec := range pod.Spec.EphemeralContainers {
		if ec.Name == EphemeralContainerName {
			if ec.TargetContainerName != c.container {
				return true, false, fmt.Errorf("existing file helper belongs to container %q", ec.TargetContainerName)
			}
			// Check if it's running
			for _, status := range pod.Status.EphemeralContainerStatuses {
				if status.Name == EphemeralContainerName {
					if status.State.Running != nil {
						return true, true, nil
					}
					return true, false, nil
				}
			}
			return true, false, nil
		}
	}
	return false, false, nil
}

// injectEphemeralContainer adds an ephemeral container with file tools to the pod
func (c *PodFileTarget) injectEphemeralContainer(ctx context.Context) error {
	// Get the pod to find volume mounts from target container
	pod, err := c.clientset.CoreV1().Pods(c.namespace).Get(ctx, c.pod, metav1.GetOptions{})
	if err != nil {
		return fmt.Errorf("failed to get pod: %w", err)
	}

	// Find the target container to copy its volume mounts
	var target *corev1.Container
	for i := range pod.Spec.Containers {
		candidate := &pod.Spec.Containers[i]
		if candidate.Name == c.container {
			target = candidate
			break
		}
	}
	if target == nil {
		return fmt.Errorf("cannot add a file helper for unknown container %q", c.container)
	}

	// Create the ephemeral container spec
	ec := corev1.EphemeralContainer{
		EphemeralContainerCommon: corev1.EphemeralContainerCommon{
			Name:            EphemeralContainerName,
			Image:           EphemeralContainerImage,
			ImagePullPolicy: corev1.PullIfNotPresent,
			Command:         []string{"sh", "-c", "sleep 3600"},
			VolumeMounts:    target.VolumeMounts,
		},
		TargetContainerName: c.container,
	}

	// Inherit the pod-level security context if one is set
	if sc := pod.Spec.SecurityContext; sc != nil {
		ec.SecurityContext = &corev1.SecurityContext{
			RunAsUser:  sc.RunAsUser,
			RunAsGroup: sc.RunAsGroup,
		}
	}

	// Patch the pod to add the ephemeral container
	patch := map[string]interface{}{
		"spec": map[string]interface{}{
			"ephemeralContainers": append(pod.Spec.EphemeralContainers, ec),
		},
	}

	patchBytes, err := json.Marshal(patch)
	if err != nil {
		return fmt.Errorf("failed to marshal patch: %w", err)
	}

	_, err = c.clientset.CoreV1().Pods(c.namespace).Patch(
		ctx,
		c.pod,
		types.StrategicMergePatchType,
		patchBytes,
		metav1.PatchOptions{},
		"ephemeralcontainers",
	)
	if err != nil {
		return fmt.Errorf("failed to inject ephemeral container: %w", err)
	}

	return nil
}

// waitForEphemeralContainer waits for the ephemeral container to be running
func (c *PodFileTarget) waitForEphemeralContainer(ctx context.Context, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)

	for time.Now().Before(deadline) {
		_, running, err := c.hasEphemeralContainer(ctx)
		if err != nil {
			return err
		}
		if running {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
	}

	return fmt.Errorf("timeout waiting for ephemeral container to start")
}

// UseFileHelper may add an ephemeral container, so only call it when
// authorized. If no helper is available, try the target's own tools. An
// existing helper for a different container has different volume mounts.
func (c *PodFileTarget) UseFileHelper(ctx context.Context) bool {
	if !c.fileToolsMissing(ctx) || ctx.Err() != nil {
		return false
	}
	exists, running, err := c.hasEphemeralContainer(ctx)
	if err != nil {
		return false
	}
	if !exists {
		if err := c.injectEphemeralContainer(ctx); err != nil {
			return false
		}
	}
	if running || c.waitForEphemeralContainer(ctx, 30*time.Second) == nil {
		c.container = EphemeralContainerName
		return true
	}
	return false
}

// progressWriter wraps a writer to track progress
type progressWriter struct {
	writer    io.Writer
	written   int64
	totalSize int64
	fileName  string
	callback  ProgressCallback
	operation string
	lastEmit  int64
}

func (pw *progressWriter) Write(p []byte) (int, error) {
	n, err := pw.writer.Write(p)
	pw.written += int64(n)

	// Emit progress every 64KB or on completion
	if pw.callback != nil && (pw.written-pw.lastEmit >= 65536 || err != nil) {
		pw.callback(FileProgress{
			Operation:        pw.operation,
			FileName:         pw.fileName,
			BytesTransferred: pw.written,
			TotalBytes:       pw.totalSize,
			Done:             false,
		})
		pw.lastEmit = pw.written
	}

	return n, err
}

// progressReader wraps a reader to track progress
type progressReader struct {
	reader    io.Reader
	read      int64
	totalSize int64
	fileName  string
	callback  ProgressCallback
	operation string
	lastEmit  int64
}

func (pr *progressReader) Read(p []byte) (int, error) {
	n, err := pr.reader.Read(p)
	pr.read += int64(n)

	// Emit progress every 64KB
	if pr.callback != nil && (pr.read-pr.lastEmit >= 65536 || err == io.EOF) {
		pr.callback(FileProgress{
			Operation:        pr.operation,
			FileName:         pr.fileName,
			BytesTransferred: pr.read,
			TotalBytes:       pr.totalSize,
			Done:             false,
		})
		pr.lastEmit = pr.read
	}

	return n, err
}

// addToTar recursively adds files to a tar archive
func addToTar(tw *tar.Writer, srcPath, basePath string) error {
	return addToTarWalk(tw, srcPath, basePath)
}

func addToTarWalk(tw *tar.Writer, srcPath, basePath string) error {
	info, err := os.Stat(srcPath)
	if err != nil {
		return err
	}

	if info.IsDir() {
		entries, err := os.ReadDir(srcPath)
		if err != nil {
			return err
		}

		for _, entry := range entries {
			childPath := path.Join(srcPath, entry.Name())
			childBase := path.Join(basePath, entry.Name())
			if err := addToTarWalk(tw, childPath, childBase); err != nil {
				return err
			}
		}
		return nil
	}

	// Regular file
	file, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer file.Close()

	hdr := &tar.Header{
		Name: basePath,
		Mode: int64(info.Mode()),
		Size: info.Size(),
	}

	if err := tw.WriteHeader(hdr); err != nil {
		return err
	}

	_, err = io.Copy(tw, file)
	return err
}

// VerifyIdentity checks the captured client before probing or acting. Mount
// permissions are read from the actual pod, never inferred from file mode.
func (c *PodFileTarget) VerifyIdentity(ctx context.Context, uid, filePath string, write, preview bool) error {
	if !usableUID(uid) || c.clientset == nil || c.namespace == "" || c.pod == "" || c.container == "" {
		return fmt.Errorf("missing pod identity")
	}
	if !path.IsAbs(filePath) || path.Clean(filePath) != filePath || (write && filePath == "/") {
		return fmt.Errorf("invalid pod path")
	}
	pod, err := c.clientset.CoreV1().Pods(c.namespace).Get(ctx, c.pod, metav1.GetOptions{})
	if err != nil {
		return err
	}
	if string(pod.UID) != uid || pod.DeletionTimestamp != nil {
		return fmt.Errorf("pod was replaced or is terminating. Reopen Files")
	}
	for _, containers := range [][]corev1.Container{pod.Spec.InitContainers, pod.Spec.Containers} {
		for _, container := range containers {
			if container.Name == c.container {
				return verifyMountAccess(pod, container, filePath, write, preview)
			}
		}
	}
	return fmt.Errorf("container is no longer in this pod")
}

func verifyMountAccess(pod *corev1.Pod, container corev1.Container, filePath string, write, preview bool) error {
	if !write && !preview {
		return nil
	}
	readOnly := container.SecurityContext != nil && container.SecurityContext.ReadOnlyRootFilesystem != nil && *container.SecurityContext.ReadOnlyRootFilesystem
	sensitive := false
	longest := 0
	for _, mount := range container.VolumeMounts {
		base := path.Clean(mount.MountPath)
		if write && (base == filePath || strings.HasPrefix(base, filePath+"/")) {
			return fmt.Errorf("cannot change a mount point or its parent")
		}
		if len(base) <= longest || (base != "/" && base != filePath && !strings.HasPrefix(filePath, base+"/")) {
			continue
		}
		longest = len(base)
		readOnly = mount.ReadOnly
		sensitive = false
		for _, volume := range pod.Spec.Volumes {
			if volume.Name != mount.Name {
				continue
			}
			sensitive = volume.Secret != nil || volume.Projected != nil
			readOnly = readOnly || sensitive || volume.ConfigMap != nil || volume.DownwardAPI != nil ||
				(volume.PersistentVolumeClaim != nil && volume.PersistentVolumeClaim.ReadOnly)
		}
	}
	if write && readOnly {
		return fmt.Errorf("read-only filesystem")
	}
	if preview && sensitive {
		return fmt.Errorf("preview unavailable for Secret and projected volumes")
	}
	return nil
}

// Drain excess bytes without retaining them. A container's head command
// is not guaranteed to implement its byte limit.
type previewPrefix struct{ data []byte }

func (p *previewPrefix) Write(b []byte) (int, error) {
	n := min(len(b), 8193-len(p.data))
	p.data = append(p.data, b[:n]...)
	return len(b), nil
}

// PreviewText reads a small prefix only on an explicit user request. Bound
// both the requested bytes and the duration, including for special files.
func (c *PodFileTarget) PreviewText(ctx context.Context, filePath string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	var prefix previewPrefix
	if err := c.execInPodStream(ctx, []string{"head", "-c", "8193", filePath}, nil, &prefix, io.Discard); err != nil {
		return "", fmt.Errorf("text preview unavailable")
	}
	text := string(prefix.data)
	if strings.IndexByte(text, 0) >= 0 {
		return "", fmt.Errorf("binary preview unavailable")
	}
	if len(text) > 8192 {
		return strings.ToValidUTF8(text[:8192], "") + "\n… (first 8 KiB)", nil
	}
	return strings.ToValidUTF8(text, "�"), nil
}
