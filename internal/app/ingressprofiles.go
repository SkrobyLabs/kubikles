package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"kubikles/pkg/events"
	"kubikles/pkg/ingressnet"
	"kubikles/pkg/ingressproxy"

	"github.com/google/uuid"
	"golang.org/x/net/publicsuffix"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	"k8s.io/apimachinery/pkg/util/validation"
)

// IngressForwardProfile combines the saved configuration and its current state.
// Only configuration is persisted; forwarding never starts automatically.
type IngressForwardProfile struct {
	ID             string            `json:"id"`
	Label          string            `json:"label"`
	Context        string            `json:"context"`
	Controller     IngressController `json:"controller"`
	Domains        []string          `json:"domains"`
	Status         string            `json:"status"`
	Active         bool              `json:"active"`
	Error          string            `json:"error,omitempty"`
	CleanupPending bool              `json:"cleanupPending"`
}

type IngressForwardCapabilities struct {
	Supported bool   `json:"supported"`
	Reason    string `json:"reason"`
}

type IngressForwardDiscovery struct {
	Warning     string              `json:"warning,omitempty"`
	Controller  *IngressController  `json:"controller,omitempty"`
	Controllers []IngressController `json:"controllers,omitempty"`
	Hostnames   []string            `json:"hostnames"`
	Domains     []string            `json:"domains"`
}

type storedIngressProfile struct {
	ID         string            `json:"id"`
	Label      string            `json:"label"`
	Context    string            `json:"context"`
	Controller IngressController `json:"controller"`
	Domains    []string          `json:"domains"`
}

type ingressProfileStorage struct {
	Profiles []storedIngressProfile `json:"profiles"`
}

type ingressProfileNetwork interface {
	Apply([]ingressproxy.Route) error
	Close() error
}

type ingressProfileTunnels interface {
	AddConfig(PortForwardConfig) (*PortForwardConfig, error)
	Start(string) error
	DeleteConfig(string) error
	GetAvailablePort(int) int
	Status(string) (status, message string, exists bool)
}

type ingressProfileDiscoveryClient interface {
	ListServicesForContext(string, string) ([]corev1.Service, error)
	ListIngressesForContext(string, string) ([]networkingv1.Ingress, error)
}

type profileTunnelAdapter struct{ manager *PortForwardManager }

func (a profileTunnelAdapter) AddConfig(c PortForwardConfig) (*PortForwardConfig, error) {
	return a.manager.AddConfig(c)
}
func (a profileTunnelAdapter) Start(id string) error { return a.manager.Start(id) }
func (a profileTunnelAdapter) DeleteConfig(id string) error {
	return a.manager.DeleteConfig(id)
}
func (a profileTunnelAdapter) GetAvailablePort(port int) int {
	return a.manager.GetAvailablePort(port)
}
func (a profileTunnelAdapter) Status(id string) (string, string, bool) {
	a.manager.mutex.RLock()
	defer a.manager.mutex.RUnlock()
	active, ok := a.manager.active[id]
	if !ok {
		return "", "", false
	}
	return active.Status, active.Error, true
}

// BackendAvailable is checked immediately before proxy requests/dials. A route
// can outlive a reconnecting tunnel's listener, so cached profile status is not
// enough to authorize sending traffic to its previously allocated local port.
func (a profileTunnelAdapter) BackendAvailable(profileID, address string) bool {
	if a.manager == nil || profileID == "" {
		return false
	}
	host, portString, err := net.SplitHostPort(address)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	// Owned child listeners bind this exact IPv4 address, not every address in
	// the loopback range or IPv6 localhost.
	if ip == nil || !ip.Equal(net.IPv4(127, 0, 0, 1)) {
		return false
	}
	for _, digit := range portString {
		if digit < '0' || digit > '9' {
			return false
		}
	}
	port, err := strconv.Atoi(portString)
	if err != nil || port < 1 || port > 65535 {
		return false
	}
	a.manager.mutex.RLock()
	defer a.manager.mutex.RUnlock()
	for _, active := range a.manager.active {
		if active != nil && active.Config.IngressProfileID == profileID &&
			active.Config.LocalPort == port && active.Status == "running" {
			return true
		}
	}
	return false
}

type ingressProfileSession struct {
	profile      IngressForwardProfile
	cancel       context.CancelFunc
	tunnelIDs    []string
	route        ingressproxy.Route
	published    bool // Includes an uncertain publication awaiting successful cleanup.
	deleting     bool
	stopRequests int
	run          uint64
}

// IngressProfileManager owns all native forwarding sessions and their aggregate
// network configuration. opMu serializes publication and removal; cancellation
// is protected separately so Stop can interrupt a Start waiting for tunnels.
type IngressProfileManager struct {
	mu             sync.Mutex
	opMu           sync.Mutex
	profiles       map[string]*ingressProfileSession
	tunnels        ingressProfileTunnels
	network        ingressProfileNetwork
	discovery      ingressProfileDiscoveryClient
	configPath     string
	loadErr        error
	supported      func() (bool, string)
	startAvailable func() error
	legacyActive   func() bool
	changed        func()
	startTimeout   time.Duration
	pollInterval   time.Duration
	ctx            context.Context
	cancel         context.CancelFunc
	closed         bool
}

func NewIngressProfileManager(app *App) *IngressProfileManager {
	configDir, err := os.UserConfigDir()
	if err != nil {
		configDir = os.TempDir()
	}
	var discovery ingressProfileDiscoveryClient
	if app.k8sClient != nil {
		discovery = app.k8sClient
	}
	adapter := profileTunnelAdapter{app.portForwardManager}
	m := newIngressProfileManager(
		filepath.Join(configDir, "kubikles", "ingress_forwards.json"),
		adapter, ingressnet.NewManager(adapter.BackendAvailable), discovery,
	)
	m.supported = func() (bool, string) { return nativeIngressProfileSupport(app) }
	m.startAvailable = func() error { return nativeIngressProfileClientAvailable(app) }
	m.legacyActive = func() bool {
		return app.ingressForwardManager != nil && app.ingressForwardManager.GetState().Active
	}
	m.changed = func() { app.emitEvent("ingress-forward-profiles-changed") }
	if m.loadErr != nil {
		app.logDebug("Ingress profiles: %v", m.loadErr)
	}
	return m
}

func nativeIngressProfileSupport(app *App) (bool, string) {
	if _, desktop := app.emitter.(*events.WailsEmitter); !desktop {
		return false, "Native ingress profiles require the desktop app on this computer"
	}
	return ingressnet.Supported()
}

func nativeIngressProfileClientAvailable(app *App) error {
	if app.k8sClient == nil {
		return errors.New("Kubernetes client is unavailable; fix the kubeconfig and restart the app")
	}
	return nil
}

func newIngressProfileManager(path string, tunnels ingressProfileTunnels, network ingressProfileNetwork, discovery ingressProfileDiscoveryClient) *IngressProfileManager {
	ctx, cancel := context.WithCancel(context.Background())
	m := &IngressProfileManager{
		profiles: make(map[string]*ingressProfileSession), tunnels: tunnels, network: network,
		discovery: discovery, configPath: path, supported: ingressnet.Supported,
		startTimeout: 20 * time.Second, pollInterval: 100 * time.Millisecond,
		ctx: ctx, cancel: cancel,
	}
	m.loadErr = m.load()
	return m
}

func (m *IngressProfileManager) Capabilities() IngressForwardCapabilities {
	supported, reason := m.supported()
	if !supported {
		return IngressForwardCapabilities{Reason: reason}
	}
	// Configuration/client failures prevent startup, but must not hide the
	// local DNS repair action, which does not require Kubernetes access.
	if m.loadErr != nil {
		return IngressForwardCapabilities{Supported: true, Reason: m.loadErr.Error()}
	}
	if m.startAvailable != nil {
		if err := m.startAvailable(); err != nil {
			return IngressForwardCapabilities{Supported: true, Reason: err.Error()}
		}
	}
	return IngressForwardCapabilities{Supported: supported, Reason: reason}
}

func cloneIngressProfile(p IngressForwardProfile) IngressForwardProfile {
	p.Domains = append([]string{}, p.Domains...)
	return p
}

func (m *IngressProfileManager) List() []IngressForwardProfile {
	m.mu.Lock()
	defer m.mu.Unlock()
	profiles := make([]IngressForwardProfile, 0, len(m.profiles))
	for _, s := range m.profiles {
		profiles = append(profiles, cloneIngressProfile(s.profile))
	}
	sort.Slice(profiles, func(i, j int) bool {
		if profiles[i].Label == profiles[j].Label {
			return profiles[i].ID < profiles[j].ID
		}
		return profiles[i].Label < profiles[j].Label
	})
	return profiles
}

func (m *IngressProfileManager) HasActive() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.hasActiveLocked()
}

func (m *IngressProfileManager) hasActiveLocked() bool {
	for _, s := range m.profiles {
		if s.profile.Active || s.profile.CleanupPending {
			return true
		}
	}
	return false
}

func normalizeIngressProfile(p IngressForwardProfile) (IngressForwardProfile, error) {
	p.Label = strings.TrimSpace(p.Label)
	p.Context = strings.TrimSpace(p.Context)
	p.Controller.Namespace = strings.TrimSpace(p.Controller.Namespace)
	p.Controller.Name = strings.TrimSpace(p.Controller.Name)
	if p.Context == "" {
		return p, errors.New("a Kubernetes context is required")
	}
	if p.Label == "" {
		p.Label = p.Context
	}
	if len(validation.IsDNS1123Label(p.Controller.Namespace)) != 0 {
		return p, errors.New("a valid controller namespace is required")
	}
	if len(validation.IsDNS1035Label(p.Controller.Name)) != 0 {
		return p, errors.New("a valid controller service name is required")
	}
	if p.Controller.HTTPPort < 0 || p.Controller.HTTPPort > 65535 ||
		p.Controller.HTTPSPort < 0 || p.Controller.HTTPSPort > 65535 ||
		(p.Controller.HTTPPort == 0 && p.Controller.HTTPSPort == 0) {
		return p, errors.New("set at least one controller HTTP or HTTPS service port between 1 and 65535")
	}
	var err error
	p.Domains, err = ingressproxy.NormalizeDomains(p.Domains)
	if err != nil {
		return p, err
	}
	if len(p.Domains) == 0 {
		return p, errors.New("at least one domain is required")
	}
	p.Status, p.Active, p.Error, p.CleanupPending = "stopped", false, "", false
	return p, nil
}

func (m *IngressProfileManager) Save(profile IngressForwardProfile) (IngressForwardProfile, error) {
	profile, err := normalizeIngressProfile(profile)
	if err != nil {
		return IngressForwardProfile{}, err
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	if m.closed || m.loadErr != nil {
		m.mu.Unlock()
		return IngressForwardProfile{}, m.unavailableError()
	}
	var previous *ingressProfileSession
	if profile.ID == "" {
		profile.ID = uuid.NewString()
	} else {
		previous = m.profiles[profile.ID]
		if previous == nil {
			m.mu.Unlock()
			return IngressForwardProfile{}, fmt.Errorf("ingress profile not found: %s", profile.ID)
		}
		if previous.profile.Active || previous.profile.CleanupPending || previous.deleting || previous.stopRequests > 0 {
			m.mu.Unlock()
			return IngressForwardProfile{}, errors.New("stop the profile and finish cleanup before editing it")
		}
	}
	m.profiles[profile.ID] = &ingressProfileSession{profile: cloneIngressProfile(profile)}
	if err := m.persistLocked(); err != nil {
		if previous == nil {
			delete(m.profiles, profile.ID)
		} else {
			m.profiles[profile.ID] = previous
		}
		m.mu.Unlock()
		return IngressForwardProfile{}, err
	}
	m.mu.Unlock()
	m.emitChanged()
	return cloneIngressProfile(profile), nil
}

func (m *IngressProfileManager) unavailableError() error {
	if m.loadErr != nil {
		return m.loadErr
	}
	return errors.New("ingress profile manager is closed")
}

func (m *IngressProfileManager) Start(id string) error {
	capabilities := m.Capabilities()
	if !capabilities.Supported {
		return errors.New(capabilities.Reason)
	}
	if m.loadErr != nil {
		return m.loadErr
	}
	if m.startAvailable != nil {
		if err := m.startAvailable(); err != nil {
			return err
		}
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return m.unavailableError()
	}
	s, ok := m.profiles[id]
	if !ok {
		m.mu.Unlock()
		return fmt.Errorf("ingress profile not found: %s", id)
	}
	if s.profile.Active || s.profile.CleanupPending || s.deleting || s.stopRequests > 0 {
		m.mu.Unlock()
		return errors.New("profile is already active or awaiting cleanup")
	}
	for otherID, other := range m.profiles {
		if otherID == id || (!other.profile.Active && !other.profile.CleanupPending) {
			continue
		}
		for _, a := range s.profile.Domains {
			for _, b := range other.profile.Domains {
				if ingressproxy.DomainsOverlap(a, b) {
					m.mu.Unlock()
					return fmt.Errorf("domain %s overlaps active profile %q (%s)", a, other.profile.Label, b)
				}
			}
		}
	}
	ctx, cancel := context.WithCancel(m.ctx)
	s.cancel = cancel
	s.run++
	run := s.run
	s.profile.Active, s.profile.Status, s.profile.Error = true, "starting", ""
	m.mu.Unlock()
	m.emitChanged()

	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	current := m.profiles[id] == s && s.run == run
	m.mu.Unlock()
	if !current {
		return context.Canceled
	}
	if err := ctx.Err(); err != nil {
		return m.failStart(s, err, false)
	}
	if m.legacyActive != nil && m.legacyActive() {
		return m.failStart(s, errors.New("stop legacy ingress forwarding before starting a profile"), false)
	}

	route := ingressproxy.Route{ID: id, Domains: append([]string{}, s.profile.Domains...)}
	ports := []struct {
		remote int32
		https  bool
	}{{s.profile.Controller.HTTPPort, false}, {s.profile.Controller.HTTPSPort, true}}
	for _, port := range ports {
		if port.remote == 0 {
			continue
		}
		if err := ctx.Err(); err != nil {
			return m.failStart(s, err, false)
		}
		localPort := m.tunnels.GetAvailablePort(18080)
		if localPort < 1024 || localPort > 65535 {
			return m.failStart(s, errors.New("no available local port for ingress forwarding"), false)
		}
		cfg, err := m.tunnels.AddConfig(PortForwardConfig{
			ID: uuid.NewString(), Context: s.profile.Context, Namespace: s.profile.Controller.Namespace,
			ResourceType: "service", ResourceName: s.profile.Controller.Name,
			LocalPort: localPort, RemotePort: int(port.remote), KeepAlive: true, HTTPS: port.https,
			Label: "Ingress profile " + s.profile.Label, IngressProfileID: id,
		})
		if err != nil {
			return m.failStart(s, fmt.Errorf("create ingress tunnel: %w", err), false)
		}
		s.tunnelIDs = append(s.tunnelIDs, cfg.ID)
		backend := net.JoinHostPort("127.0.0.1", fmt.Sprint(cfg.LocalPort))
		if port.https {
			route.HTTPSBackend = backend
		} else {
			route.HTTPBackend = backend
		}
		if err := m.tunnels.Start(cfg.ID); err != nil {
			return m.failStart(s, fmt.Errorf("start ingress tunnel: %w", err), false)
		}
	}
	// Tunnel establishment can wait on an unavailable cluster. Other profiles
	// must remain independently stoppable while that work is pending.
	tunnelIDs := append([]string{}, s.tunnelIDs...)
	m.opMu.Unlock()
	waitErr := m.waitForTunnels(ctx, tunnelIDs)
	m.opMu.Lock()
	m.mu.Lock()
	current = m.profiles[id] == s && s.run == run
	m.mu.Unlock()
	if !current {
		return context.Canceled
	}
	if err := ctx.Err(); err != nil {
		return m.failStart(s, err, false)
	}
	if waitErr != nil {
		return m.failStart(s, waitErr, false)
	}
	// A remote disconnect may occur between readiness and reacquiring opMu.
	// Never publish a route whose tunnels are already known to be unavailable.
	if ready, err := m.tunnelsReady(tunnelIDs); !ready || err != nil {
		if err == nil {
			err = errors.New("ingress tunnel lost its connection before domains could be published")
		}
		return m.failStart(s, err, false)
	}
	s.route = route
	m.mu.Lock()
	routes := m.routesLocked("")
	m.mu.Unlock()
	routes = append(routes, route)
	if err := m.network.Apply(routes); err != nil {
		var preflight *ingressnet.PreflightError
		return m.failStart(s, fmt.Errorf("publish ingress domains: %w", err), !errors.As(err, &preflight))
	}
	s.published = true
	if err := ctx.Err(); err != nil {
		return m.failStart(s, err, true)
	}
	m.mu.Lock()
	if err := ctx.Err(); err != nil {
		m.mu.Unlock()
		return m.failStart(s, err, true)
	}
	s.profile.Status = "running"
	m.mu.Unlock()
	m.emitChanged()
	return nil
}

func (m *IngressProfileManager) waitForTunnels(ctx context.Context, ids []string) error {
	timer := time.NewTimer(m.startTimeout)
	defer timer.Stop()
	ticker := time.NewTicker(m.pollInterval)
	defer ticker.Stop()
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		ready, err := m.tunnelsReady(ids)
		if err != nil {
			return err
		}
		if ready {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
			return errors.New("timed out waiting for ingress tunnels to become ready")
		case <-ticker.C:
		}
	}
}

func (m *IngressProfileManager) tunnelsReady(ids []string) (bool, error) {
	ready := true
	for _, id := range ids {
		status, message, exists := m.tunnels.Status(id)
		if !exists || status == "error" || status == "stopped" {
			if message == "" {
				message = "tunnel stopped before becoming ready"
			}
			return false, errors.New(message)
		}
		ready = ready && status == "running"
	}
	return ready, nil
}

// failStart is called with opMu held. If publication may have partially failed,
// retain the tunnels until network cleanup succeeds, so an outstanding route
// cannot be redirected to a subsequently reused port.
func (m *IngressProfileManager) failStart(s *ingressProfileSession, startErr error, publicationAttempted bool) error {
	if s.cancel != nil {
		s.cancel()
	}
	if publicationAttempted {
		m.mu.Lock()
		routes := m.routesLocked(s.profile.ID)
		m.mu.Unlock()
		if err := m.network.Apply(routes); err != nil {
			m.mu.Lock()
			s.published = true
			s.profile.Active, s.profile.CleanupPending, s.profile.Status = true, true, "error"
			failure := errors.Join(startErr, fmt.Errorf("local DNS cleanup required: %w", err))
			s.profile.Error = failure.Error()
			m.mu.Unlock()
			m.emitChanged()
			return failure
		}
	}
	s.published = false
	cleanupErr := m.deleteTunnels(s)
	m.mu.Lock()
	s.profile.Active = cleanupErr != nil
	s.profile.CleanupPending = cleanupErr != nil
	s.profile.Status = "error"
	if errors.Is(startErr, context.Canceled) && cleanupErr == nil {
		s.profile.Status = "stopped"
		s.profile.Error = ""
	} else {
		s.profile.Error = errors.Join(startErr, cleanupErr).Error()
	}
	m.mu.Unlock()
	m.emitChanged()
	return errors.Join(startErr, cleanupErr)
}

// routesLocked requires both opMu and mu. Starting sessions are not published.
func (m *IngressProfileManager) routesLocked(exclude string) []ingressproxy.Route {
	routes := make([]ingressproxy.Route, 0, len(m.profiles))
	for id, s := range m.profiles {
		if id != exclude && s.published {
			routes = append(routes, s.route)
		}
	}
	sort.Slice(routes, func(i, j int) bool { return routes[i].ID < routes[j].ID })
	return routes
}

func (m *IngressProfileManager) deleteTunnels(s *ingressProfileSession) error {
	var remaining []string
	var failures []error
	for _, id := range s.tunnelIDs {
		if err := m.tunnels.DeleteConfig(id); err != nil {
			remaining = append(remaining, id)
			failures = append(failures, fmt.Errorf("remove ingress tunnel: %w", err))
		}
	}
	s.tunnelIDs = remaining
	return errors.Join(failures...)
}

func (m *IngressProfileManager) Stop(id string) error {
	m.mu.Lock()
	s, exists := m.profiles[id]
	if exists {
		s.stopRequests++
		if s.cancel != nil {
			s.cancel()
		}
	}
	m.mu.Unlock()
	if !exists {
		return fmt.Errorf("ingress profile not found: %s", id)
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	defer func() {
		m.mu.Lock()
		s.stopRequests--
		m.mu.Unlock()
	}()
	return m.stopLocked(s)
}

// CleanupDNS is an explicit repair action for artifacts left by a crashed
// process. Active sessions must be stopped first.
func (m *IngressProfileManager) CleanupDNS() error {
	if supported, reason := m.supported(); !supported {
		return errors.New(reason)
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	for _, s := range m.profiles {
		if s.profile.Active || s.published {
			m.mu.Unlock()
			return errors.New("stop active ingress profiles before repairing local DNS")
		}
	}
	m.mu.Unlock()
	if err := m.network.Apply(nil); err != nil {
		return fmt.Errorf("repair local DNS: %w", err)
	}
	m.mu.Lock()
	for _, s := range m.profiles {
		if len(s.tunnelIDs) == 0 && s.profile.CleanupPending {
			s.profile.CleanupPending, s.profile.Error, s.profile.Status = false, "", "stopped"
		}
	}
	m.mu.Unlock()
	m.emitChanged()
	return nil
}

// stopLocked always reconciles the network, including for an inactive saved
// profile, so Stop/Remove also provide cleanup after a previous process crashed.
func (m *IngressProfileManager) stopLocked(s *ingressProfileSession) error {
	m.mu.Lock()
	s.profile.Status = "stopping"
	routes := m.routesLocked(s.profile.ID)
	m.mu.Unlock()
	m.emitChanged()
	if supported, _ := m.supported(); supported || s.published || s.profile.CleanupPending {
		if err := m.network.Apply(routes); err != nil {
			m.mu.Lock()
			s.profile.Status, s.profile.CleanupPending = "error", true
			s.profile.Error = fmt.Sprintf("local DNS cleanup required: %v", err)
			m.mu.Unlock()
			m.emitChanged()
			return err
		}
	}
	s.published = false
	err := m.deleteTunnels(s)
	m.mu.Lock()
	s.profile.Active, s.profile.CleanupPending = err != nil, err != nil
	s.profile.Status, s.profile.Error = "stopped", ""
	if err != nil {
		s.profile.Status, s.profile.Error = "error", err.Error()
	}
	m.mu.Unlock()
	m.emitChanged()
	return err
}

func (m *IngressProfileManager) Remove(id string) error {
	m.mu.Lock()
	s, exists := m.profiles[id]
	if !exists {
		m.mu.Unlock()
		return fmt.Errorf("ingress profile not found: %s", id)
	}
	if s.deleting {
		m.mu.Unlock()
		return errors.New("profile is already being removed")
	}
	s.deleting = true
	if s.cancel != nil {
		s.cancel()
	}
	m.mu.Unlock()
	m.opMu.Lock()
	defer m.opMu.Unlock()
	defer func() {
		m.mu.Lock()
		s.deleting = false
		m.mu.Unlock()
	}()
	if err := m.stopLocked(s); err != nil {
		return err
	}
	m.mu.Lock()
	delete(m.profiles, id)
	if err := m.persistLocked(); err != nil {
		m.profiles[id] = s
		m.mu.Unlock()
		return err
	}
	m.mu.Unlock()
	m.emitChanged()
	return nil
}

func (m *IngressProfileManager) Close() error {
	m.mu.Lock()
	m.closed = true
	m.cancel()
	for _, s := range m.profiles {
		if s.cancel != nil {
			s.cancel()
		}
	}
	m.mu.Unlock()
	m.opMu.Lock()
	defer m.opMu.Unlock()
	var networkErr error
	if supported, _ := m.supported(); supported || m.HasActive() {
		networkErr = m.network.Close()
	}
	if networkErr != nil {
		m.mu.Lock()
		for _, s := range m.profiles {
			if s.published {
				s.profile.CleanupPending, s.profile.Status, s.profile.Error = true, "error", networkErr.Error()
			}
		}
		m.mu.Unlock()
		return networkErr
	}
	var failures []error
	for _, s := range m.profiles {
		s.published = false
		err := m.deleteTunnels(s)
		failures = append(failures, err)
		m.mu.Lock()
		s.profile.Active, s.profile.CleanupPending = err != nil, err != nil
		s.profile.Status, s.profile.Error = "stopped", ""
		if err != nil {
			s.profile.Status, s.profile.Error = "error", err.Error()
		}
		m.mu.Unlock()
	}
	return errors.Join(failures...)
}

func (m *IngressProfileManager) monitor(ctx context.Context) {
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			m.refreshStatuses()
		}
	}
}

func (m *IngressProfileManager) refreshStatuses() {
	// Avoid waiting behind privilege prompts and Start's readiness wait.
	if !m.opMu.TryLock() {
		return
	}
	defer m.opMu.Unlock()
	changed := false
	m.mu.Lock()
	for _, s := range m.profiles {
		if !s.published || !s.profile.Active || s.profile.CleanupPending {
			continue
		}
		status, message := "running", ""
		for _, id := range s.tunnelIDs {
			tunnelStatus, tunnelError, exists := m.tunnels.Status(id)
			if !exists || tunnelStatus == "error" || tunnelStatus == "stopped" {
				status, message = "error", tunnelError
				if message == "" {
					message = "an ingress tunnel is no longer running"
				}
				break
			}
			if tunnelStatus != "running" {
				status, message = "reconnecting", tunnelError
			}
		}
		if s.profile.Status != status || s.profile.Error != message {
			s.profile.Status, s.profile.Error = status, message
			changed = true
		}
	}
	m.mu.Unlock()
	if changed {
		m.emitChanged()
	}
}

func (m *IngressProfileManager) emitChanged() {
	if m.changed != nil {
		m.changed()
	}
}

func (m *IngressProfileManager) load() error {
	data, err := os.ReadFile(m.configPath)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read ingress profiles: %w", err)
	}
	var storage ingressProfileStorage
	if err := json.Unmarshal(data, &storage); err != nil {
		return fmt.Errorf("read ingress profiles: %w", err)
	}
	loaded := make(map[string]*ingressProfileSession)
	for _, stored := range storage.Profiles {
		if _, err := uuid.Parse(stored.ID); err != nil {
			return fmt.Errorf("invalid saved ingress profile ID: %w", err)
		}
		if _, duplicate := loaded[stored.ID]; duplicate {
			return fmt.Errorf("duplicate saved ingress profile ID: %s", stored.ID)
		}
		profile, err := normalizeIngressProfile(IngressForwardProfile{
			ID: stored.ID, Label: stored.Label, Context: stored.Context, Controller: stored.Controller, Domains: stored.Domains,
		})
		if err != nil {
			return fmt.Errorf("invalid saved ingress profile %q: %w", stored.Label, err)
		}
		loaded[stored.ID] = &ingressProfileSession{profile: profile}
	}
	m.profiles = loaded
	return nil
}

func (m *IngressProfileManager) persistLocked() error {
	storage := ingressProfileStorage{Profiles: make([]storedIngressProfile, 0, len(m.profiles))}
	for _, s := range m.profiles {
		p := s.profile
		storage.Profiles = append(storage.Profiles, storedIngressProfile{
			ID: p.ID, Label: p.Label, Context: p.Context, Controller: p.Controller, Domains: p.Domains,
		})
	}
	sort.Slice(storage.Profiles, func(i, j int) bool { return storage.Profiles[i].ID < storage.Profiles[j].ID })
	data, err := json.MarshalIndent(storage, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(m.configPath)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return fmt.Errorf("save ingress profiles: %w", err)
	}
	temp, err := os.CreateTemp(dir, ".ingress-forwards-*")
	if err != nil {
		return fmt.Errorf("save ingress profiles: %w", err)
	}
	defer os.Remove(temp.Name())
	if err = temp.Chmod(0600); err == nil {
		_, err = temp.Write(data)
	}
	if err == nil {
		err = temp.Sync()
	}
	closeErr := temp.Close()
	if err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(temp.Name(), m.configPath)
	}
	if err != nil {
		return fmt.Errorf("save ingress profiles: %w", err)
	}
	return nil
}

func (m *IngressProfileManager) Discover(contextName string) (IngressForwardDiscovery, error) {
	result := IngressForwardDiscovery{Hostnames: []string{}, Domains: []string{}}
	contextName = strings.TrimSpace(contextName)
	if contextName == "" {
		return result, errors.New("a Kubernetes context is required")
	}
	if m.discovery == nil {
		return result, errors.New("Kubernetes client is unavailable")
	}
	services, serviceErr := m.discovery.ListServicesForContext(contextName, "")
	if serviceErr == nil {
		result.Controllers = discoverProfileControllers(services)
		// Keep the existing default for clients that only understand one
		// controller. The editor can also present every candidate for review.
		if len(result.Controllers) > 0 {
			result.Controller = &result.Controllers[0]
		}
	} else {
		result.Warning = fmt.Sprintf("Could not discover the controller in %s: %v", contextName, serviceErr)
	}
	ingresses, err := m.discovery.ListIngressesForContext(contextName, "")
	if err != nil {
		domainErr := fmt.Errorf("discover ingress domains in %s: %w", contextName, err)
		if result.Controller == nil {
			return result, errors.Join(serviceErr, domainErr)
		}
		result.Warning = domainErr.Error()
		return result, nil
	}
	hostnames := make(map[string]bool)
	addHost := func(host string) {
		host = strings.ToLower(strings.TrimSpace(host))
		normalized, err := ingressproxy.NormalizeDomains([]string{host})
		if err != nil {
			return
		}
		canonical := normalized[0]
		if strings.HasPrefix(host, "*.") {
			canonical = "*." + canonical
		}
		hostnames[canonical] = true
	}
	for _, ingress := range ingresses {
		for _, rule := range ingress.Spec.Rules {
			addHost(rule.Host)
		}
		for _, tls := range ingress.Spec.TLS {
			for _, host := range tls.Hosts {
				addHost(host)
			}
		}
	}
	for host := range hostnames {
		result.Hostnames = append(result.Hostnames, host)
	}
	sort.Strings(result.Hostnames)
	result.Domains = suggestIngressProfileDomains(result.Hostnames)
	return result, nil
}

// Hostnames are normalized and deduplicated before choosing editable defaults.
// Group only immediate siblings within a subdomain of a registrable domain:
// discovering multiple environments must not infer their organizational root.
func suggestIngressProfileDomains(hostnames []string) []string {
	candidates := make(map[string]bool)
	parentCounts := make(map[string]int)
	for _, hostname := range hostnames {
		if strings.HasPrefix(hostname, "*.") {
			candidates[strings.TrimPrefix(hostname, "*.")] = true
			continue
		}
		candidates[hostname] = true
		if _, parent, ok := strings.Cut(hostname, "."); ok {
			parentCounts[parent]++
		}
	}
	for parent, count := range parentCounts {
		if count < 2 {
			continue
		}
		registrable, err := publicsuffix.EffectiveTLDPlusOne(parent)
		if err == nil && parent != registrable {
			candidates[parent] = true
		}
	}
	domains := make([]string, 0, len(candidates))
	for domain := range candidates {
		covered := false
		for ancestor := domain; ; {
			_, parent, ok := strings.Cut(ancestor, ".")
			if !ok {
				break
			}
			if candidates[parent] {
				covered = true
				break
			}
			ancestor = parent
		}
		if !covered {
			domains = append(domains, domain)
		}
	}
	sort.Strings(domains)
	return domains
}

func discoverProfileControllers(services []corev1.Service) []IngressController {
	sort.Slice(services, func(i, j int) bool {
		return services[i].Namespace+"/"+services[i].Name < services[j].Namespace+"/"+services[j].Name
	})
	var controllers []IngressController
	for _, service := range services {
		identity := strings.ToLower(service.Name + " " + service.Labels["app"] + " " + service.Labels["app.kubernetes.io/name"])
		controllerType := ""
		switch {
		case strings.Contains(identity, "traefik"):
			controllerType = "traefik"
		case strings.Contains(identity, "ingress") && strings.Contains(identity, "nginx"):
			controllerType = "nginx"
		case strings.Contains(identity, "haproxy") && strings.Contains(identity, "ingress"):
			controllerType = "haproxy"
		case service.Namespace == "projectcontour" && service.Name == "envoy":
			controllerType = "contour"
		}
		if controllerType == "" || strings.Contains(service.Name, "admission") {
			continue
		}
		controller := &IngressController{Namespace: service.Namespace, Name: service.Name, Type: controllerType}
		for _, port := range service.Spec.Ports {
			if port.Protocol != "" && port.Protocol != corev1.ProtocolTCP {
				continue
			}
			switch strings.ToLower(port.Name) {
			case "http", "web":
				controller.HTTPPort = port.Port
			case "https", "websecure":
				controller.HTTPSPort = port.Port
			default:
				if port.Port == 80 {
					controller.HTTPPort = port.Port
				} else if port.Port == 443 {
					controller.HTTPSPort = port.Port
				}
			}
		}
		if controller.HTTPPort > 0 || controller.HTTPSPort > 0 {
			controllers = append(controllers, *controller)
		}
	}
	return controllers
}
