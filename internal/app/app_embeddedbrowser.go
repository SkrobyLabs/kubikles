package app

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"kubikles/pkg/debug"
	"kubikles/pkg/k8s"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

const (
	browserSendText      = "browser.sendText"
	browserPodName       = "kubikles-browser"
	browserPodLabel      = "kubikles.io/component"
	browserPodLabelVal   = "embedded-browser"
	browserImage         = "lscr.io/linuxserver/chromium:latest"
	browserContainerPort = 3000
	browserPortFwdLabel  = "Browser: Chromium"
	browserStartTimeout  = 3 * time.Minute
)

var embeddedBrowserPlugin = bundledPlugin{
	id: "embedded-browser", name: "Embedded Browser",
	description: "Run Chromium in a cluster pod through a local port forward.",
	permissions: map[string]bool{browserSendText: true},
	canDisable: func(a *App) error {
		// Starting can take minutes. Never wait for it under the plugin lock.
		// Start checks activation under this same session lock, so a successful
		// disable cannot race a new pod into existence.
		if !a.embeddedBrowser.mu.TryLock() {
			return errors.New("Embedded Browser is busy. Wait for the operation to finish and try again.")
		}
		defer a.embeddedBrowser.mu.Unlock()
		if a.embeddedBrowser.session != nil {
			return errors.New("Stop the browser in Diagnostics → Embedded Browser before disabling this plugin.")
		}
		return nil
	},
}

// EmbeddedBrowserSession is the public state returned to the frontend.
type EmbeddedBrowserSession struct {
	Context       string `json:"context,omitempty"`
	PodUID        string `json:"podUID,omitempty"`
	ForwardID     string `json:"forwardID,omitempty"`
	Listener      string `json:"listener,omitempty"`
	ListenerError string `json:"listenerError,omitempty"`
	PodName       string `json:"podName"`
	Namespace     string `json:"namespace"`
	LocalPort     int    `json:"localPort"`
	Status        string `json:"status"` // "stopped", "starting", "running", "error"
	Error         string `json:"error,omitempty"`
}

// Retain a client bound to the starting context for the whole session.
// Switching the main view to another cluster must not retarget cleanup or paste.
type browserPodClient interface {
	GetPod(namespace, name string) (*corev1.Pod, error)
	ExecCommandInPod(namespace, pod, container string, cmd []string) (string, error)
	ForceDeletePodChecked(contextName, namespace, name, uid string) error
}

type browserSession struct {
	EmbeddedBrowserSession
	client    browserPodClient
	podUID    string
	portFwdID string
}

type embeddedBrowserState struct {
	mu      sync.Mutex
	session *browserSession
}

// StartEmbeddedBrowser creates a Chromium pod in the given namespace and
// port-forwards its noVNC interface to a random local port.
func (a *App) StartEmbeddedBrowser(namespace string) (EmbeddedBrowserSession, error) {
	a.embeddedBrowser.mu.Lock()
	defer a.embeddedBrowser.mu.Unlock()

	if err := a.plugins.require(embeddedBrowserPlugin.id, ""); err != nil {
		return EmbeddedBrowserSession{}, err
	}
	if current := a.embeddedBrowser.session; current != nil {
		return a.browserStatusLocked(current), nil
	}
	if a.k8sClient == nil {
		return EmbeddedBrowserSession{}, fmt.Errorf("k8s client not initialized")
	}
	if a.portForwardManager == nil {
		return EmbeddedBrowserSession{}, fmt.Errorf("port forward manager not initialized")
	}

	currentCtx, paths := a.k8sClient.ContextWithExtraPaths()
	client, err := k8s.NewClientForContext(currentCtx, paths)
	if err != nil {
		return EmbeddedBrowserSession{}, err
	}
	// Request a unique name. Starting a session never deletes another user's
	// pod or a leftover with the same human-readable name.
	pod, err := client.CreatePod("", namespace, buildBrowserPod(namespace))
	if err != nil {
		return EmbeddedBrowserSession{}, fmt.Errorf("create browser pod: %w", err)
	}
	sess := &browserSession{
		EmbeddedBrowserSession: EmbeddedBrowserSession{
			Context: currentCtx, PodName: pod.Name, Namespace: namespace, Status: "starting",
		},
		client: client, podUID: string(pod.UID),
	}
	a.embeddedBrowser.session = sess
	fail := func(cause error) (EmbeddedBrowserSession, error) {
		err := errors.Join(cause, a.stopBrowserLocked())
		return EmbeddedBrowserSession{Status: "error", Error: err.Error()}, err
	}
	if err := client.WaitForPodRunning("", namespace, pod.Name, browserStartTimeout); err != nil {
		return fail(err)
	}
	localPort := a.portForwardManager.GetRandomAvailablePort()
	if localPort == 0 {
		return fail(errors.New("no available local port"))
	}

	cfg, err := a.portForwardManager.AddConfig(PortForwardConfig{
		Context:      currentCtx,
		Namespace:    namespace,
		ResourceType: "pod",
		ResourceName: pod.Name,
		LocalPort:    localPort,
		RemotePort:   browserContainerPort,
		Label:        browserPortFwdLabel,
		AutoStart:    false,
		KeepAlive:    true,
	})
	if err != nil {
		return fail(err)
	}
	sess.portFwdID = cfg.ID
	if err := a.portForwardManager.Start(cfg.ID); err != nil {
		return fail(err)
	}

	sess.LocalPort = localPort
	sess.Status = "running"
	debug.LogPortforward("StartEmbeddedBrowser: ready", map[string]interface{}{
		"namespace": namespace, "localPort": localPort,
	})
	return a.browserStatusLocked(sess), nil
}

// StopEmbeddedBrowser stops the port-forward and deletes the session's pod.
func (a *App) StopEmbeddedBrowser() error {
	if err := a.plugins.require(embeddedBrowserPlugin.id, ""); err != nil {
		return err
	}
	return a.stopBrowser()
}

func (a *App) stopBrowser() error {
	a.embeddedBrowser.mu.Lock()
	defer a.embeddedBrowser.mu.Unlock()
	return a.stopBrowserLocked()
}

// Keep failed cleanup visible and retryable. An already removed or replaced
// pod is no longer ours and must not be deleted by name.
func (a *App) stopBrowserLocked() error {
	sess := a.embeddedBrowser.session
	if sess == nil {
		return nil
	}
	if sess.portFwdID != "" {
		// DeleteConfig also stops an active forward. It may already have
		// been removed from the Port Forwards page.
		_ = a.portForwardManager.DeleteConfig(sess.portFwdID)
		sess.portFwdID = ""
		sess.LocalPort = 0
	}
	err := sess.client.ForceDeletePodChecked("", sess.Namespace, sess.PodName, sess.podUID)
	var replaced *k8s.ObjectReplacedError
	if err != nil && !apierrors.IsNotFound(err) && !errors.As(err, &replaced) {
		sess.Status = "error"
		sess.Error = fmt.Sprintf("Could not remove the browser pod %s/%s: %v", sess.Namespace, sess.PodName, err)
		return errors.New(sess.Error)
	}
	a.embeddedBrowser.session = nil
	return nil
}

// SendTextToEmbeddedBrowser injects text into the remote X11 session via xdotool,
// making it available to paste (Ctrl+V) in the remote Chromium.
// It first sets the X11 clipboard with xclip, falling back to xdotool type if xclip
// is not available.
func (a *App) SendTextToEmbeddedBrowser(text string) error {
	a.embeddedBrowser.mu.Lock()
	defer a.embeddedBrowser.mu.Unlock()
	if err := a.plugins.require(embeddedBrowserPlugin.id, browserSendText); err != nil {
		return err
	}
	sess := a.embeddedBrowser.session
	if sess == nil || sess.Status != "running" {
		return fmt.Errorf("browser not running")
	}
	pod, err := sess.client.GetPod(sess.Namespace, sess.PodName)
	if err != nil {
		return err
	}
	if string(pod.UID) != sess.podUID {
		return errors.New("the browser pod was replaced")
	}

	// Try xclip first (sets X11 clipboard — user can then Ctrl+V)
	_, err = sess.client.ExecCommandInPod(sess.Namespace, sess.PodName, "chromium",
		[]string{"/bin/sh", "-c", fmt.Sprintf("printf '%%s' %s | xclip -selection clipboard -i", shellescape(text))},
	)
	if err == nil {
		return nil
	}

	// Fallback: xdotool type (types the text into whatever is focused)
	_, err = sess.client.ExecCommandInPod(sess.Namespace, sess.PodName, "chromium",
		[]string{"xdotool", "type", "--clearmodifiers", "--", text},
	)
	return err
}

// shellescape wraps a string in single quotes for safe shell interpolation.
func shellescape(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'"
}

// GetEmbeddedBrowserStatus returns the current session state.
func (a *App) GetEmbeddedBrowserStatus() EmbeddedBrowserSession {
	a.embeddedBrowser.mu.Lock()
	defer a.embeddedBrowser.mu.Unlock()
	if !a.plugins.isActive(embeddedBrowserPlugin.id) || a.embeddedBrowser.session == nil {
		return EmbeddedBrowserSession{Status: "stopped"}
	}
	return a.browserStatusLocked(a.embeddedBrowser.session)
}

// A running pod does not imply that its listener is still running. The
// forward can be stopped or removed from the Port Forwards page.
func (a *App) browserStatusLocked(session *browserSession) EmbeddedBrowserSession {
	state := session.EmbeddedBrowserSession
	state.PodUID = session.podUID
	state.ForwardID = session.portFwdID
	state.Listener = "stopped"
	manager := a.portForwardManager
	if manager == nil || session.portFwdID == "" {
		return state
	}
	manager.mutex.RLock()
	defer manager.mutex.RUnlock()
	if active := manager.active[session.portFwdID]; active != nil {
		state.Listener = active.Status
		state.ListenerError = active.Error
		if active.Config.Context != state.Context || active.Config.Namespace != state.Namespace || active.Config.ResourceName != state.PodName || active.Config.LocalPort != state.LocalPort || active.Config.RemotePort != browserContainerPort {
			state.Listener = "error"
			state.ListenerError = "The listener no longer points at this browser pod"
		}
	}
	return state
}

// =============================================================================
// Helpers
// =============================================================================

// buildBrowserPod constructs the Pod spec for the Chromium container.
func buildBrowserPod(namespace string) *corev1.Pod {
	return &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			GenerateName: browserPodName + "-",
			Namespace:    namespace,
			Labels: map[string]string{
				"app":           browserPodName,
				browserPodLabel: browserPodLabelVal,
			},
		},
		Spec: corev1.PodSpec{
			RestartPolicy: corev1.RestartPolicyNever,
			Containers: []corev1.Container{
				{
					Name:  "chromium",
					Image: browserImage,
					Ports: []corev1.ContainerPort{
						{ContainerPort: browserContainerPort, Protocol: corev1.ProtocolTCP},
					},
					Env: []corev1.EnvVar{
						{Name: "TZ", Value: "UTC"},
						{Name: "PUID", Value: "1000"},
						{Name: "PGID", Value: "1000"},
						{Name: "CUSTOM_PORT", Value: fmt.Sprintf("%d", browserContainerPort)},
						// Lower resolution = smaller frames = less encoding/transfer lag
						{Name: "DISPLAY_WIDTH", Value: "1280"},
						{Name: "DISPLAY_HEIGHT", Value: "800"},
					},
					Resources: corev1.ResourceRequirements{
						Requests: corev1.ResourceList{
							corev1.ResourceCPU:    resource.MustParse("500m"),
							corev1.ResourceMemory: resource.MustParse("512Mi"),
						},
					},
					SecurityContext: &corev1.SecurityContext{
						SeccompProfile: &corev1.SeccompProfile{
							Type: corev1.SeccompProfileTypeUnconfined,
						},
					},
				},
			},
		},
	}
}
