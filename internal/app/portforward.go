package app

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"kubikles/pkg/k8s"

	"github.com/google/uuid"
	"k8s.io/client-go/tools/portforward"
	"k8s.io/client-go/transport/spdy"
)

// PortForwardConfig represents a saved port forward configuration
type PortForwardConfig struct {
	ID           string `json:"id"`
	Context      string `json:"context"` // K8s context name
	Namespace    string `json:"namespace"`
	ResourceType string `json:"resourceType"` // "pod" or "service"
	ResourceName string `json:"resourceName"`
	LocalAddress string `json:"localAddress,omitempty"`
	LocalPort    int    `json:"localPort"`
	RemotePort   int    `json:"remotePort"`
	Label        string `json:"label"`     // User-friendly name
	Favorite     bool   `json:"favorite"`  // Marks as favorite
	AutoStart    bool   `json:"autoStart"` // Auto-start on context switch / app launch
	KeepAlive    bool   `json:"keepAlive"` // Don't stop when switching away from this context
	HTTPS        bool   `json:"https"`     // Use HTTPS when opening in browser
	// IngressProfileID identifies an internal tunnel owned by the ingress
	// profile manager. Such tunnels are ephemeral and cannot be edited alone.
	IngressProfileID string    `json:"ingressProfileId,omitempty"`
	CreatedAt        time.Time `json:"createdAt"`
}

// ActivePortForward represents a running port forward
type ActivePortForward struct {
	Config    PortForwardConfig `json:"config"`
	Status    string            `json:"status"` // "starting", "running", "reconnecting", "stopped", "error"
	Error     string            `json:"error"`
	StartedAt time.Time         `json:"startedAt"`
	// Internal fields (not serialized)
	stopChan chan struct{}
	doneChan chan struct{}
	stopOnce sync.Once // Ensures stopChan is only closed once
}

// PortForwardEvent is emitted when port forward status changes
type PortForwardEvent struct {
	Type     string             `json:"type"` // "started", "stopped", "error", "reconnecting", "config_added", "config_removed", "config_updated"
	ConfigID string             `json:"configId"`
	Config   *PortForwardConfig `json:"config,omitempty"`
	Status   string             `json:"status,omitempty"`
	Error    string             `json:"error,omitempty"`
}

// PortForwardManager manages port forward configurations and active forwards
type PortForwardManager struct {
	app        *App
	configs    map[string]*PortForwardConfig
	active     map[string]*ActivePortForward
	usedPorts  map[int]string // localPort -> configID
	mutex      sync.RWMutex
	configPath string
}

// PortForwardStorage is the JSON structure for persisting configs
type PortForwardStorage struct {
	Configs []PortForwardConfig `json:"configs"`
}

// NewPortForwardManager creates a new port forward manager
func NewPortForwardManager(app *App) *PortForwardManager {
	configDir, err := os.UserConfigDir()
	if err != nil {
		configDir = os.TempDir()
	}

	pfDir := filepath.Join(configDir, "kubikles")
	os.MkdirAll(pfDir, 0755)

	m := &PortForwardManager{
		app:        app,
		configs:    make(map[string]*PortForwardConfig),
		active:     make(map[string]*ActivePortForward),
		usedPorts:  make(map[int]string),
		configPath: filepath.Join(pfDir, "port_forwards.json"),
	}

	m.loadConfigs()
	return m
}

// loadConfigs loads saved configurations from disk
func (m *PortForwardManager) loadConfigs() {
	data, err := os.ReadFile(m.configPath)
	if err != nil {
		if !os.IsNotExist(err) {
			m.app.logDebug("PortForward: Failed to read config file: %v", err)
		}
		return
	}

	var storage PortForwardStorage
	if err := json.Unmarshal(data, &storage); err != nil {
		m.app.logDebug("PortForward: Failed to parse config file: %v", err)
		return
	}

	for _, cfg := range storage.Configs {
		if cfg.IngressProfileID != "" {
			continue // Runtime allocations are rebuilt by their parent profile.
		}
		cfgCopy := cfg
		m.configs[cfg.ID] = &cfgCopy
		m.usedPorts[cfg.LocalPort] = cfg.ID
	}

	m.app.logDebug("PortForward: Loaded %d configurations", len(m.configs))
}

// saveConfigs persists configurations to disk
func (m *PortForwardManager) saveConfigs() error {
	storage := PortForwardStorage{
		Configs: make([]PortForwardConfig, 0, len(m.configs)),
	}

	for _, cfg := range m.configs {
		if cfg.IngressProfileID != "" {
			continue
		}
		storage.Configs = append(storage.Configs, *cfg)
	}

	data, err := json.MarshalIndent(storage, "", "  ")
	if err != nil {
		return fmt.Errorf("failed to marshal configs: %w", err)
	}

	if err := os.WriteFile(m.configPath, data, 0600); err != nil {
		return fmt.Errorf("failed to write config file: %w", err)
	}

	return nil
}

// GetConfigs returns all configurations, optionally filtered by context
func (m *PortForwardManager) GetConfigs(contextFilter string) []PortForwardConfig {
	m.mutex.RLock()
	defer m.mutex.RUnlock()

	result := make([]PortForwardConfig, 0)
	for _, cfg := range m.configs {
		if cfg.IngressProfileID != "" {
			continue
		}
		if contextFilter == "" || cfg.Context == contextFilter {
			result = append(result, *cfg)
		}
	}
	return result
}

// GetActiveForwards returns all active port forwards
func (m *PortForwardManager) GetActiveForwards() []ActivePortForward {
	m.mutex.RLock()
	defer m.mutex.RUnlock()

	result := make([]ActivePortForward, 0, len(m.active))
	for _, af := range m.active {
		if af.Config.IngressProfileID != "" {
			continue
		}
		result = append(result, ActivePortForward{
			Config:    af.Config,
			Status:    af.Status,
			Error:     af.Error,
			StartedAt: af.StartedAt,
		})
	}
	return result
}

// AddConfig adds a new port forward configuration
func (m *PortForwardManager) AddConfig(cfg PortForwardConfig) (*PortForwardConfig, error) {
	if _, err := listenerAddress(cfg); err != nil {
		return nil, err
	}
	m.mutex.Lock()
	defer m.mutex.Unlock()

	// Generate ID if not provided
	if cfg.ID == "" {
		cfg.ID = uuid.New().String()
	}
	cfg.CreatedAt = time.Now()

	// Check if local port is already used by another config
	if existingID, exists := m.usedPorts[cfg.LocalPort]; exists && existingID != cfg.ID {
		return nil, fmt.Errorf("local port %d is already used by another port forward", cfg.LocalPort)
	}

	m.configs[cfg.ID] = &cfg
	m.usedPorts[cfg.LocalPort] = cfg.ID

	if err := m.saveConfigs(); err != nil {
		m.app.logDebug("PortForward: Failed to save configs: %v", err)
	}

	m.emitEvent(PortForwardEvent{
		Type:     "config_added",
		ConfigID: cfg.ID,
		Config:   &cfg,
	})

	return &cfg, nil
}

// UpdateConfig updates an existing configuration
func (m *PortForwardManager) UpdateConfig(cfg PortForwardConfig) error {
	address, err := listenerAddress(cfg)
	if err != nil {
		return err
	}
	m.mutex.Lock()
	defer m.mutex.Unlock()

	existing, exists := m.configs[cfg.ID]
	if !exists {
		return fmt.Errorf("config not found: %s", cfg.ID)
	}

	existingAddress, _ := listenerAddress(*existing)
	if af := m.active[cfg.ID]; af != nil && af.Status != "error" && (cfg.LocalPort != existing.LocalPort || address != existingAddress) {
		return fmt.Errorf("stop the active forward before changing its local binding")
	}

	// If port changed, check if new port is available
	if existing.LocalPort != cfg.LocalPort {
		if existingID, used := m.usedPorts[cfg.LocalPort]; used && existingID != cfg.ID {
			return fmt.Errorf("local port %d is already used by another port forward", cfg.LocalPort)
		}
		delete(m.usedPorts, existing.LocalPort)
		m.usedPorts[cfg.LocalPort] = cfg.ID
	}

	// Preserve creation time
	cfg.CreatedAt = existing.CreatedAt
	m.configs[cfg.ID] = &cfg

	if err := m.saveConfigs(); err != nil {
		m.app.logDebug("PortForward: Failed to save configs: %v", err)
	}

	m.emitEvent(PortForwardEvent{
		Type:     "config_updated",
		ConfigID: cfg.ID,
		Config:   &cfg,
	})

	return nil
}

// DeleteConfig removes a configuration and stops any active forward
func (m *PortForwardManager) DeleteConfig(configID string) error {
	m.mutex.Lock()

	cfg, exists := m.configs[configID]
	if !exists {
		m.mutex.Unlock()
		return fmt.Errorf("config not found: %s", configID)
	}

	// Stop if active
	if af, isActive := m.active[configID]; isActive {
		m.mutex.Unlock()
		_ = m.Stop(configID) // Best-effort stop before delete
		m.mutex.Lock()
		_ = af // Silence unused warning
	}

	delete(m.usedPorts, cfg.LocalPort)
	delete(m.configs, configID)

	if err := m.saveConfigs(); err != nil {
		m.app.logDebug("PortForward: Failed to save configs: %v", err)
	}

	m.mutex.Unlock()

	m.emitEvent(PortForwardEvent{
		Type:     "config_removed",
		ConfigID: configID,
		Config:   cfg,
	})

	return nil
}

// Start starts a port forward for the given config ID
func (m *PortForwardManager) Start(configID string) error {
	m.mutex.Lock()

	cfg, exists := m.configs[configID]
	if !exists {
		m.mutex.Unlock()
		return fmt.Errorf("config not found: %s", configID)
	}

	address, err := listenerAddress(*cfg)
	if err != nil {
		m.mutex.Unlock()
		return err
	}
	// A terminal error has no forwarding loop left. Retain the failed record
	// until the user explicitly retries it.
	if af := m.active[configID]; af != nil && af.Status != "error" {
		m.mutex.Unlock()
		return fmt.Errorf("port forward already running for %s", configID)
	}

	// Check if port is available
	if !loopbackAvailable(address, cfg.LocalPort) {
		m.mutex.Unlock()
		return fmt.Errorf("local port %d is not available", cfg.LocalPort)
	}

	af := &ActivePortForward{
		Config:    *cfg,
		Status:    "starting",
		StartedAt: time.Now(),
		stopChan:  make(chan struct{}),
		doneChan:  make(chan struct{}),
	}
	m.active[configID] = af

	m.mutex.Unlock()

	m.emitEvent(PortForwardEvent{
		Type:     "started",
		ConfigID: configID,
		Config:   cfg,
		Status:   "starting",
	})

	// Start the port forward in a goroutine with auto-reconnect
	go m.runWithReconnect(af)

	return nil
}

// Stop stops an active port forward
func (m *PortForwardManager) Stop(configID string) error {
	m.mutex.Lock()

	af, exists := m.active[configID]
	if !exists {
		m.mutex.Unlock()
		return fmt.Errorf("no active port forward for %s", configID)
	}

	m.mutex.Unlock()

	// Signal stop (only once to prevent panic on double-close)
	af.stopOnce.Do(func() {
		close(af.stopChan)
	})

	// Wait for goroutine to finish (with timeout)
	select {
	case <-af.doneChan:
	case <-time.After(5 * time.Second):
		m.app.logDebug("PortForward: Timeout waiting for port forward to stop: %s", configID)
	}

	m.mutex.Lock()
	delete(m.active, configID)
	m.mutex.Unlock()

	m.emitEvent(PortForwardEvent{
		Type:     "stopped",
		ConfigID: configID,
		Config:   &af.Config,
		Status:   "stopped",
	})

	return nil
}

// StopAll stops all active port forwards, optionally saving running state first
func (m *PortForwardManager) StopAll() {
	m.mutex.RLock()
	ids := make([]string, 0, len(m.active))
	for id := range m.active {
		ids = append(ids, id)
	}
	m.mutex.RUnlock()

	for _, id := range ids {
		_ = m.Stop(id) // Best-effort stop
	}
}

// CleanupIngressConfigs removes port forward configs that were created by ingress forwarding
// This handles the case where configs persist after a crash/force-quit
func (m *PortForwardManager) CleanupIngressConfigs(contextName string) {
	m.mutex.Lock()
	var toDelete []string
	for id, cfg := range m.configs {
		// Match ingress-managed configs by label pattern and context
		if cfg.IngressProfileID == "" && cfg.Context == contextName && strings.HasPrefix(cfg.Label, "Ingress ") {
			toDelete = append(toDelete, id)
		}
	}
	m.mutex.Unlock()

	// Delete outside lock to avoid deadlock (DeleteConfig acquires lock)
	for _, id := range toDelete {
		m.app.logDebug("PortForward: Cleaning up orphaned ingress config: %s", id)
		_ = m.DeleteConfig(id) // Best-effort cleanup
	}
}

// StopAllForContext stops active forwards for the given context, skipping KeepAlive forwards.
func (m *PortForwardManager) StopAllForContext(contextName string) {
	m.mutex.RLock()
	var toStop []string
	for id, cfg := range m.configs {
		if cfg.Context != contextName {
			continue
		}
		if cfg.KeepAlive {
			continue // Don't stop keep-alive forwards
		}
		if _, isActive := m.active[id]; isActive {
			toStop = append(toStop, id)
		}
	}
	m.mutex.RUnlock()

	m.app.logDebug("PortForward: Stopping %d forwards for context %s", len(toStop), contextName)
	for _, id := range toStop {
		_ = m.Stop(id)
	}
}

// Well-known ports to avoid for random/automatic selection
var wellKnownPorts = map[int]bool{
	20: true, 21: true, 22: true, 23: true, 25: true, 53: true,
	80: true, 110: true, 143: true, 443: true, 465: true, 587: true,
	993: true, 995: true, 1024: true, 1433: true, 1521: true, 3000: true, 3306: true,
	3389: true, 5000: true, 5432: true, 5672: true, 6379: true, 8000: true, 8080: true,
	8443: true, 8888: true, 9000: true, 9090: true, 27017: true,
}

// GetAvailablePort finds an available local port, starting from preferred
func (m *PortForwardManager) GetAvailablePort(preferred int) int {
	m.mutex.RLock()
	defer m.mutex.RUnlock()

	// Try preferred port first if it's not a well-known port
	if preferred > 0 && !wellKnownPorts[preferred] && m.isPortAvailable(preferred) {
		if _, used := m.usedPorts[preferred]; !used {
			if !m.isPortUsedByConfig(preferred) {
				return preferred
			}
		}
	}

	// Find next available port starting from 10000
	for port := 10000; port < 65535; port++ {
		if !wellKnownPorts[port] {
			if _, used := m.usedPorts[port]; !used && m.isPortAvailable(port) && !m.isPortUsedByConfig(port) {
				return port
			}
		}
	}

	return 0
}

// GetRandomAvailablePort returns a random available port avoiding well-known ports and configured ports
func (m *PortForwardManager) GetRandomAvailablePort() int {
	m.mutex.RLock()
	defer m.mutex.RUnlock()

	// Seed the random number generator
	rng := rand.New(rand.NewSource(time.Now().UnixNano()))

	// Try up to 100 random ports in the range 10000-60000
	for i := 0; i < 100; i++ {
		port := 10000 + rng.Intn(50000)

		if wellKnownPorts[port] {
			continue
		}
		if _, used := m.usedPorts[port]; used {
			continue
		}
		if m.isPortUsedByConfig(port) {
			continue
		}
		if !m.isPortAvailable(port) {
			continue
		}
		return port
	}

	// Fallback to sequential search
	for port := 10000; port < 65535; port++ {
		if !wellKnownPorts[port] {
			if _, used := m.usedPorts[port]; !used && m.isPortAvailable(port) && !m.isPortUsedByConfig(port) {
				return port
			}
		}
	}

	return 0
}

// isPortUsedByConfig checks if any port forward config (active or inactive) uses this port.
// Uses O(1) map lookup instead of O(n) linear search.
func (m *PortForwardManager) isPortUsedByConfig(port int) bool {
	_, used := m.usedPorts[port]
	return used
}

// Preserve the dual-stack behavior of saved forwards. Ingress tunnels always
// use IPv4 because the local router dials the exact IPv4 loopback address.
func listenerAddress(cfg PortForwardConfig) (string, error) {
	if cfg.IngressProfileID != "" {
		return "127.0.0.1", nil
	}
	switch cfg.LocalAddress {
	case "", "localhost":
		return "localhost", nil
	case "127.0.0.1", "::1":
		return cfg.LocalAddress, nil
	default:
		return "", fmt.Errorf("choose a loopback address")
	}
}

func loopbackAvailable(address string, port int) bool {
	if address == "localhost" {
		address = "127.0.0.1"
	}
	ln, err := net.Listen("tcp", net.JoinHostPort(address, fmt.Sprint(port)))
	if err != nil {
		return false
	}
	ln.Close()
	return true
}

// Suggest an unused loopback port without changing the saved configuration.
// The final bind at startup is authoritative.
func (m *PortForwardManager) checkBinding(id, address string, port int) (int, error) {
	address, err := listenerAddress(PortForwardConfig{LocalAddress: address})
	if err != nil {
		return 0, err
	}
	m.mutex.RLock()
	defer m.mutex.RUnlock()
	if af := m.active[id]; af != nil && af.Status != "error" && af.Config.LocalPort == port {
		if bound, _ := listenerAddress(af.Config); bound == address {
			return port, nil
		}
	}
	if port > 0 && port <= 65535 {
		if owner, reserved := m.usedPorts[port]; (!reserved || owner == id) && loopbackAvailable(address, port) {
			return port, nil
		}
	}
	if address == "localhost" {
		address = "127.0.0.1"
	}
	for i := 0; i < 16; i++ {
		ln, err := net.Listen("tcp", net.JoinHostPort(address, "0"))
		if err != nil {
			return 0, fmt.Errorf("loopback listener unavailable on %s: %w", address, err)
		}
		suggestion := ln.Addr().(*net.TCPAddr).Port
		ln.Close()
		if !m.isPortUsedByConfig(suggestion) && !wellKnownPorts[suggestion] && suggestion != port {
			return suggestion, nil
		}
	}
	return 0, fmt.Errorf("no free local port found")
}

// isPortAvailable checks if a port is available on the system
func (m *PortForwardManager) isPortAvailable(port int) bool {
	return loopbackAvailable("127.0.0.1", port)
}

// runWithReconnect wraps runPortForward with automatic reconnection on failure.
// It retries with exponential backoff, resetting counters on successful connections.
func (m *PortForwardManager) runWithReconnect(af *ActivePortForward) {
	defer close(af.doneChan)

	const maxRetries = 10
	backoff := time.Second

	for attempt := 0; attempt < maxRetries; attempt++ {
		// Check if stopped before attempting connection
		select {
		case <-af.stopChan:
			return
		default:
		}

		wasConnected, err := m.runPortForward(af)

		// Check if explicitly stopped by the user
		select {
		case <-af.stopChan:
			return
		default:
		}

		// Connection dropped — attempt reconnect
		if wasConnected {
			// Reset retry counter and backoff since we had a working connection
			attempt = -1 // Will become 0 after the for loop increment
			backoff = time.Second
		}

		if err != nil {
			m.app.logDebug("PortForward: Connection lost for %s (attempt %d/%d): %v", af.Config.ID, attempt+1, maxRetries, err)
		} else {
			m.app.logDebug("PortForward: Connection closed for %s (attempt %d/%d)", af.Config.ID, attempt+1, maxRetries)
		}

		m.updateStatus(af.Config.ID, "reconnecting", fmt.Sprintf("Reconnecting (attempt %d/%d)...", attempt+1, maxRetries))

		// Wait with backoff, but bail out immediately if stopped
		select {
		case <-af.stopChan:
			return
		case <-time.After(backoff):
		}

		backoff = backoff * 2
		if backoff > 30*time.Second {
			backoff = 30 * time.Second
		}

		// For pod-targeted forwards, check if the pod still exists before reconnecting
		if af.Config.ResourceType == "pod" {
			if !m.isPodAlive(af.Config.Context, af.Config.Namespace, af.Config.ResourceName) {
				m.app.logDebug("PortForward: Pod %s/%s no longer exists, stopping reconnect", af.Config.Namespace, af.Config.ResourceName)
				m.updateStatus(af.Config.ID, "error", "Pod no longer exists")
				return
			}
		}
	}

	// Max retries exceeded
	m.app.logDebug("PortForward: Max retries exceeded for %s", af.Config.ID)
	m.updateStatus(af.Config.ID, "error", "Connection lost: max reconnect attempts exceeded")
}

// isPodAlive checks whether a pod still exists and is not in a terminal phase.
func (m *PortForwardManager) isPodAlive(contextName, namespace, podName string) bool {
	return m.app.k8sClient.IsPodRunning(contextName, namespace, podName)
}

// runPortForward runs a single port forward attempt. Returns (wasConnected, error).
// wasConnected is true if the connection reached the ready/running state before
// failing. The caller (runWithReconnect) uses this to decide backoff reset.
func (m *PortForwardManager) runPortForward(af *ActivePortForward) (bool, error) {
	cfg := af.Config

	// Get the pod name (for services, find a backing pod)
	podName := cfg.ResourceName
	podNamespace := cfg.Namespace
	podPort := cfg.RemotePort

	if cfg.ResourceType == "service" {
		var err error
		podName, podPort, err = m.app.k8sClient.ResolveServicePortForward(cfg.Context, cfg.Namespace, cfg.ResourceName, cfg.RemotePort, cfg.IngressProfileID != "")
		if err != nil {
			return false, fmt.Errorf("failed to find pod for service: %w", err)
		}
		m.app.logDebug("PortForward: Service %s resolved to pod %s", cfg.ResourceName, podName)
	}

	// Get REST config for the specific context
	restConfig, err := m.app.k8sClient.GetRestConfigForContext(cfg.Context)
	if err != nil {
		return false, fmt.Errorf("failed to get REST config: %w", err)
	}

	// Build the port-forward URL
	path := fmt.Sprintf("/api/v1/namespaces/%s/pods/%s/portforward", podNamespace, podName)
	hostIP := restConfig.Host

	u, err := url.Parse(hostIP)
	if err != nil {
		return false, fmt.Errorf("failed to parse host URL: %w", err)
	}
	u.Path = path

	// Create SPDY transport
	transport, upgrader, err := spdy.RoundTripperFor(restConfig)
	if err != nil {
		return false, fmt.Errorf("failed to create transport: %w", err)
	}

	transport, err = k8s.GuardExecAuthTransport(restConfig, transport)
	if err != nil {
		return false, fmt.Errorf("failed to guard port-forward authentication: %w", err)
	}

	dialer := spdy.NewDialer(upgrader, &http.Client{Transport: transport}, "POST", u)

	// Set up port forward
	ports := []string{fmt.Sprintf("%d:%d", cfg.LocalPort, podPort)}
	readyChan := make(chan struct{})

	// Create a context that cancels when stopChan closes
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		select {
		case <-af.stopChan:
			cancel()
		case <-ctx.Done():
		}
	}()
	defer cancel()

	address, err := listenerAddress(cfg)
	if err != nil {
		return false, err
	}
	addresses := []string{address}
	fw, err := portforward.NewOnAddresses(dialer, addresses, ports, ctx.Done(), readyChan, nil, nil)
	if err != nil {
		return false, fmt.Errorf("failed to create port forwarder: %w", err)
	}

	// Run in goroutine and wait for ready or error
	errChan := make(chan error, 1)
	go func() {
		errChan <- fw.ForwardPorts()
	}()

	// Wait for ready or error
	select {
	case <-readyChan:
		m.updateStatus(cfg.ID, "running", "")
		m.app.logDebug("PortForward: Started %s localhost:%d -> %s:%d", cfg.ID, cfg.LocalPort, podName, podPort)
	case err := <-errChan:
		return false, fmt.Errorf("port forward failed: %w", err)
	case <-af.stopChan:
		return false, nil
	}

	// Connection is established — any error from here is a drop after success
	select {
	case err := <-errChan:
		if err != nil {
			return true, fmt.Errorf("port forward error: %w", err)
		}
		return true, nil
	case <-af.stopChan:
		// Stopped by user
		return true, nil
	}
}

// findServiceBackingPod finds a running pod that backs a service
func (m *PortForwardManager) findServiceBackingPod(contextName, namespace, serviceName string) (string, error) {
	pods, err := m.app.k8sClient.GetServiceBackingPods(contextName, namespace, serviceName)
	if err != nil {
		return "", err
	}
	if len(pods) == 0 {
		return "", fmt.Errorf("no running pods found for service %s", serviceName)
	}
	return pods[0], nil
}

// updateStatus updates the status of an active port forward
func (m *PortForwardManager) updateStatus(configID, status, errMsg string) {
	m.mutex.Lock()
	af, exists := m.active[configID]
	if exists {
		af.Status = status
		af.Error = errMsg
	}
	ingressOwned := exists && af.Config.IngressProfileID != ""
	m.mutex.Unlock()

	// Log errors to debug
	if status == "error" && errMsg != "" {
		m.app.logDebug("PortForward: Error for %s: %s", configID, errMsg)
	}
	if ingressOwned {
		return // Parent profile publishes its aggregate status.
	}

	eventType := status
	if status == "running" {
		eventType = "started"
	}

	m.emitEvent(PortForwardEvent{
		Type:     eventType,
		ConfigID: configID,
		Status:   status,
		Error:    errMsg,
	})
}

// emitEvent emits a port forward event to the frontend
func (m *PortForwardManager) emitEvent(event PortForwardEvent) {
	if event.Config != nil && event.Config.IngressProfileID != "" {
		return
	}
	m.app.emitEvent("port-forward-event", event)
}

// StartAutoStart starts forwards where AutoStart=true for the given context, skipping already-active ones.
// Forwards with both AutoStart and KeepAlive are also started regardless of context.
func (m *PortForwardManager) StartAutoStart(contextName string) {
	m.mutex.RLock()
	var toStart []string
	for id, cfg := range m.configs {
		if cfg.IngressProfileID != "" || !cfg.AutoStart {
			continue
		}
		if _, isActive := m.active[id]; isActive {
			continue
		}
		// Start if it belongs to this context, or if KeepAlive is set (cross-context)
		if cfg.Context != contextName && !cfg.KeepAlive {
			continue
		}
		toStart = append(toStart, id)
	}
	m.mutex.RUnlock()

	m.app.logDebug("PortForward: Auto-starting %d forwards for context '%s'", len(toStart), contextName)
	for _, id := range toStart {
		if err := m.Start(id); err != nil {
			m.app.logDebug("PortForward: Failed to auto-start %s: %v", id, err)
		}
	}
}
