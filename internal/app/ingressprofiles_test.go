package app

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"kubikles/pkg/ingressnet"
	"kubikles/pkg/ingressproxy"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

type fakeProfileTunnels struct {
	mu        sync.Mutex
	configs   map[string]PortForwardConfig
	status    map[string]string
	nextPort  int
	wait      bool
	startErr  error
	deleteErr error
	started   chan string
}

func newFakeProfileTunnels() *fakeProfileTunnels {
	return &fakeProfileTunnels{
		configs: make(map[string]PortForwardConfig), status: make(map[string]string),
		nextPort: 20000, started: make(chan string, 20),
	}
}

func (f *fakeProfileTunnels) AddConfig(c PortForwardConfig) (*PortForwardConfig, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.configs[c.ID] = c
	return &c, nil
}

func (f *fakeProfileTunnels) Start(id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.startErr != nil {
		return f.startErr
	}
	f.status[id] = "running"
	if f.wait {
		f.status[id] = "starting"
	}
	f.started <- id
	return nil
}

func (f *fakeProfileTunnels) DeleteConfig(id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.deleteErr != nil {
		return f.deleteErr
	}
	delete(f.configs, id)
	delete(f.status, id)
	return nil
}

func (f *fakeProfileTunnels) GetAvailablePort(int) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.nextPort++
	return f.nextPort
}

func (f *fakeProfileTunnels) Status(id string) (string, string, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	status, exists := f.status[id]
	return status, "", exists
}

func (f *fakeProfileTunnels) snapshot() []PortForwardConfig {
	f.mu.Lock()
	defer f.mu.Unlock()
	var result []PortForwardConfig
	for _, c := range f.configs {
		result = append(result, c)
	}
	return result
}

type fakeProfileNetwork struct {
	mu       sync.Mutex
	routes   []ingressproxy.Route
	calls    [][]ingressproxy.Route
	failures []error
}

func (n *fakeProfileNetwork) Apply(routes []ingressproxy.Route) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	copy := append([]ingressproxy.Route{}, routes...)
	n.calls = append(n.calls, copy)
	if len(n.failures) > 0 {
		err := n.failures[0]
		n.failures = n.failures[1:]
		if err != nil {
			return err
		}
	}
	n.routes = copy
	return nil
}

func (n *fakeProfileNetwork) Close() error { return n.Apply(nil) }

func (n *fakeProfileNetwork) snapshot() []ingressproxy.Route {
	n.mu.Lock()
	defer n.mu.Unlock()
	return append([]ingressproxy.Route{}, n.routes...)
}

func newTestIngressProfiles(t *testing.T) (*IngressProfileManager, *fakeProfileTunnels, *fakeProfileNetwork) {
	t.Helper()
	tunnels, network := newFakeProfileTunnels(), &fakeProfileNetwork{}
	manager := newIngressProfileManager(filepath.Join(t.TempDir(), "ingress_forwards.json"), tunnels, network, nil)
	manager.supported = func() (bool, string) { return true, "" }
	manager.startTimeout, manager.pollInterval = 150*time.Millisecond, time.Millisecond
	t.Cleanup(manager.cancel)
	return manager, tunnels, network
}

func saveTestIngressProfile(t *testing.T, m *IngressProfileManager, name, domain string) IngressForwardProfile {
	t.Helper()
	profile, err := m.Save(IngressForwardProfile{
		Label: name, Context: name + "-context", Domains: []string{domain},
		Controller: IngressController{Namespace: "ingress-system", Name: "controller", HTTPPort: 80, HTTPSPort: 443},
	})
	if err != nil {
		t.Fatal(err)
	}
	return profile
}

func profileByID(t *testing.T, m *IngressProfileManager, id string) IngressForwardProfile {
	t.Helper()
	for _, profile := range m.List() {
		if profile.ID == id {
			return profile
		}
	}
	t.Fatalf("missing profile %s", id)
	return IngressForwardProfile{}
}

func TestIngressProfilesCoexistAndStopIndependently(t *testing.T) {
	m, tunnels, network := newTestIngressProfiles(t)
	a := saveTestIngressProfile(t, m, "dev", "dev.example.com")
	b := saveTestIngressProfile(t, m, "stage", "stage.example.com")
	if err := m.Start(a.ID); err != nil {
		t.Fatal(err)
	}
	if err := m.Start(b.ID); err != nil {
		t.Fatal(err)
	}
	if routes := network.snapshot(); len(routes) != 2 {
		t.Fatalf("expected two routes, got %#v", routes)
	}
	for _, child := range tunnels.snapshot() {
		wantContext := a.Context
		if child.IngressProfileID == b.ID {
			wantContext = b.Context
		}
		if child.Context != wantContext || !child.KeepAlive || child.AutoStart || child.Favorite {
			t.Fatalf("incorrect child ownership/context: %#v", child)
		}
	}
	if err := m.Stop(b.ID); err != nil {
		t.Fatal(err)
	}
	if routes := network.snapshot(); len(routes) != 1 || routes[0].ID != a.ID {
		t.Fatalf("stopping B altered A: %#v", routes)
	}
	if children := tunnels.snapshot(); len(children) != 2 || children[0].IngressProfileID != a.ID || children[1].IngressProfileID != a.ID {
		t.Fatalf("unexpected remaining children: %#v", children)
	}
	if !profileByID(t, m, a.ID).Active || profileByID(t, m, b.ID).Active {
		t.Fatal("incorrect profile activity after stopping B")
	}
}

func TestIngressProfilesRejectOverlapAndActiveEdits(t *testing.T) {
	m, _, _ := newTestIngressProfiles(t)
	a := saveTestIngressProfile(t, m, "a", "dev.example.com")
	b := saveTestIngressProfile(t, m, "b", "api.dev.example.com")
	if err := m.Start(a.ID); err != nil {
		t.Fatal(err)
	}
	if err := m.Start(b.ID); err == nil || !strings.Contains(err.Error(), "overlap") {
		t.Fatalf("expected overlap error, got %v", err)
	}
	a.Domains = []string{"other.example.com"}
	if _, err := m.Save(a); err == nil {
		t.Fatal("editing active profile should fail")
	}
	if err := m.Stop(a.ID); err != nil {
		t.Fatal(err)
	}
	if err := m.Start(b.ID); err != nil {
		t.Fatalf("inactive alternatives should not conflict: %v", err)
	}
}

func TestIngressProfileFailedStartRollsBackOnlyItsResources(t *testing.T) {
	m, tunnels, network := newTestIngressProfiles(t)
	a := saveTestIngressProfile(t, m, "a", "a.example.com")
	b := saveTestIngressProfile(t, m, "b", "b.example.com")
	if err := m.Start(a.ID); err != nil {
		t.Fatal(err)
	}
	network.failures = []error{errors.New("privilege canceled"), nil}
	if err := m.Start(b.ID); err == nil {
		t.Fatal("expected failed publication")
	}
	if routes := network.snapshot(); len(routes) != 1 || routes[0].ID != a.ID {
		t.Fatalf("rollback lost A: %#v", routes)
	}
	if children := tunnels.snapshot(); len(children) != 2 {
		t.Fatalf("failed start leaked children: %#v", children)
	}
	state := profileByID(t, m, b.ID)
	if state.Active || state.CleanupPending || state.Status != "error" {
		t.Fatalf("unexpected failed-start state: %#v", state)
	}
}

func TestIngressProfileCleanupFailureRetainsOwnershipAndCanRetryWithoutContext(t *testing.T) {
	m, tunnels, network := newTestIngressProfiles(t)
	profile := saveTestIngressProfile(t, m, "a", "a.example.com")
	if err := m.Start(profile.ID); err != nil {
		t.Fatal(err)
	}
	// Discovery is deliberately absent: Stop/Remove must not contact the cluster.
	m.discovery = nil
	network.failures = []error{errors.New("permission denied")}
	if err := m.Remove(profile.ID); err == nil {
		t.Fatal("expected cleanup failure")
	}
	state := profileByID(t, m, profile.ID)
	if !state.Active || !state.CleanupPending || state.Status != "error" {
		t.Fatalf("cleanup failure was lost: %#v", state)
	}
	if len(tunnels.snapshot()) != 2 {
		t.Fatal("tunnels must remain allocated while network routes may remain")
	}
	if err := m.Remove(profile.ID); err != nil {
		t.Fatalf("retry without context failed: %v", err)
	}
	if len(m.List()) != 0 || len(tunnels.snapshot()) != 0 || len(network.snapshot()) != 0 {
		t.Fatal("retry did not finish cleanup")
	}
}

func TestIngressProfilePreflightFailureDoesNotPromptAgainForCleanup(t *testing.T) {
	m, tunnels, network := newTestIngressProfiles(t)
	profile := saveTestIngressProfile(t, m, "a", "a.example.com")
	network.failures = []error{&ingressnet.PreflightError{Err: errors.New("administrator approval cancelled")}}
	if err := m.Start(profile.ID); err == nil || !strings.Contains(err.Error(), "approval cancelled") {
		t.Fatalf("unexpected start result: %v", err)
	}
	if len(network.calls) != 1 || len(tunnels.snapshot()) != 0 || profileByID(t, m, profile.ID).CleanupPending {
		t.Fatal("a failed preflight requested another DNS update or retained its tunnels")
	}
}

func TestIngressProfileFailedStartAndRollbackRetainsCleanupState(t *testing.T) {
	m, tunnels, network := newTestIngressProfiles(t)
	profile := saveTestIngressProfile(t, m, "a", "a.example.com")
	network.failures = []error{errors.New("publish failed"), errors.New("rollback failed")}
	if err := m.Start(profile.ID); err == nil {
		t.Fatal("expected failed start")
	}
	state := profileByID(t, m, profile.ID)
	if !state.CleanupPending || len(tunnels.snapshot()) != 2 {
		t.Fatalf("failed rollback lost resource ownership: %#v", state)
	}
	if err := m.Stop(profile.ID); err != nil {
		t.Fatal(err)
	}
	if profileByID(t, m, profile.ID).CleanupPending || len(tunnels.snapshot()) != 0 {
		t.Fatal("stop retry did not finish rollback")
	}
}

func TestIngressProfileStopCancelsPendingStartBeforePublication(t *testing.T) {
	m, tunnels, network := newTestIngressProfiles(t)
	tunnels.wait = true
	profile := saveTestIngressProfile(t, m, "a", "a.example.com")
	startDone := make(chan error, 1)
	go func() { startDone <- m.Start(profile.ID) }()
	select {
	case <-tunnels.started:
	case <-time.After(time.Second):
		t.Fatal("start never created a tunnel")
	}
	if err := m.Stop(profile.ID); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-startDone:
		if err == nil {
			t.Fatal("canceled start succeeded")
		}
	case <-time.After(time.Second):
		t.Fatal("start did not cancel")
	}
	for _, routes := range network.calls {
		if len(routes) != 0 {
			t.Fatalf("published routes before all tunnels were ready: %#v", routes)
		}
	}
	if state := profileByID(t, m, profile.ID); state.Active || state.Status != "stopped" {
		t.Fatalf("canceled start resurrected: %#v", state)
	}
	if len(tunnels.snapshot()) != 0 {
		t.Fatal("canceled start leaked children")
	}
}

func TestIngressProfileStopOtherClusterWhileStartWaits(t *testing.T) {
	m, tunnels, network := newTestIngressProfiles(t)
	m.startTimeout = 5 * time.Second
	a := saveTestIngressProfile(t, m, "a", "a.example.com")
	b := saveTestIngressProfile(t, m, "b", "b.example.com")
	if err := m.Start(b.ID); err != nil {
		t.Fatal(err)
	}
	for len(tunnels.started) > 0 {
		<-tunnels.started
	}
	tunnels.mu.Lock()
	tunnels.wait = true
	tunnels.mu.Unlock()
	startDone := make(chan error, 1)
	go func() { startDone <- m.Start(a.ID) }()
	select {
	case <-tunnels.started:
	case <-time.After(time.Second):
		t.Fatal("A never started its tunnels")
	}
	stopDone := make(chan error, 1)
	go func() { stopDone <- m.Stop(b.ID) }()
	select {
	case err := <-stopDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("stopping B waited for A's cluster connection")
	}
	if state := profileByID(t, m, a.ID); !state.Active || state.Status != "starting" {
		t.Fatalf("A was disturbed by stopping B: %#v", state)
	}
	if len(network.snapshot()) != 0 {
		t.Fatal("B's route remained or A was published before readiness")
	}
	tunnels.mu.Lock()
	for id := range tunnels.status {
		tunnels.status[id] = "running"
	}
	tunnels.mu.Unlock()
	select {
	case err := <-startDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("A did not finish after its tunnels became ready")
	}
	if routes := network.snapshot(); len(routes) != 1 || routes[0].ID != a.ID {
		t.Fatalf("wrong routes after independent stop and start: %#v", routes)
	}
}

func TestIngressProfileAPIAndLegacyStartShareOwnership(t *testing.T) {
	m, tunnels, _ := newTestIngressProfiles(t)
	m.startTimeout = 5 * time.Second
	tunnels.wait = true
	profile := saveTestIngressProfile(t, m, "a", "a.example.com")
	app := ingressPluginApp(t, m)
	nativeDone := make(chan error, 1)
	go func() { nativeDone <- app.StartIngressForwardProfile(profile.ID) }()
	select {
	case <-tunnels.started:
	case <-time.After(time.Second):
		t.Fatal("native profile did not begin startup")
	}
	if _, err := app.SetPluginEnabled(ingressForwardingID, false); err == nil || !strings.Contains(err.Error(), "busy") {
		t.Fatalf("disable during startup: %v", err)
	}
	legacyDone := make(chan error, 1)
	go func() { legacyDone <- app.StartIngressForward(IngressController{}, nil) }()
	select {
	case err := <-legacyDone:
		t.Fatalf("legacy ownership check ran during native startup: %v", err)
	case <-time.After(20 * time.Millisecond):
	}
	tunnels.mu.Lock()
	for id := range tunnels.status {
		tunnels.status[id] = "running"
	}
	tunnels.mu.Unlock()
	select {
	case err := <-nativeDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("native startup did not finish")
	}
	select {
	case err := <-legacyDone:
		if err == nil || !strings.Contains(err.Error(), "profiles") {
			t.Fatalf("legacy startup did not respect native ownership: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("legacy startup did not finish its ownership check")
	}
}

func TestIngressProfileAPIConcurrentStartRemainsCancelable(t *testing.T) {
	m, tunnels, network := newTestIngressProfiles(t)
	m.startTimeout = 5 * time.Second
	tunnels.wait = true
	a := saveTestIngressProfile(t, m, "a", "a.example.com")
	b := saveTestIngressProfile(t, m, "b", "b.example.com")
	app := ingressPluginApp(t, m)
	aDone, bDone := make(chan error, 1), make(chan error, 1)
	awaitTunnels := func() {
		t.Helper()
		for i := 0; i < 2; i++ {
			select {
			case <-tunnels.started:
			case <-time.After(time.Second):
				t.Fatal("profile startup queued before registering its tunnels")
			}
		}
	}
	go func() { aDone <- app.StartIngressForwardProfile(a.ID) }()
	awaitTunnels()
	go func() { bDone <- app.StartIngressForwardProfile(b.ID) }()
	awaitTunnels()
	if err := app.StopIngressForwardProfile(b.ID); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-bDone:
		if err == nil {
			t.Fatal("B startup ignored cancellation")
		}
	case <-time.After(time.Second):
		t.Fatal("B startup did not cancel while A was waiting")
	}
	tunnels.mu.Lock()
	for id := range tunnels.status {
		tunnels.status[id] = "running"
	}
	tunnels.mu.Unlock()
	select {
	case err := <-aDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("A startup did not finish")
	}
	if state := profileByID(t, m, b.ID); state.Active || state.Status != "stopped" {
		t.Fatalf("B resurrected after A finished: %#v", state)
	}
	if routes := network.snapshot(); len(routes) != 1 || routes[0].ID != a.ID {
		t.Fatalf("unexpected routes after concurrent startup/cancellation: %#v", routes)
	}
}

func TestIngressProfileAPIDoesNotQueueUnregisteredStartBehindLegacy(t *testing.T) {
	m, tunnels, _ := newTestIngressProfiles(t)
	profile := saveTestIngressProfile(t, m, "a", "a.example.com")
	app := ingressPluginApp(t, m)
	app.ingressStartMu.Lock()
	err := app.StartIngressForwardProfile(profile.ID)
	app.ingressStartMu.Unlock()
	if err == nil || !strings.Contains(err.Error(), "legacy ingress startup") {
		t.Fatalf("expected immediate ownership conflict, got %v", err)
	}
	if state := profileByID(t, m, profile.ID); state.Active || len(tunnels.snapshot()) != 0 {
		t.Fatal("rejected startup left a pending session")
	}
}

func TestIngressProfileMissingClientPreventsStartButAllowsCleanup(t *testing.T) {
	m, tunnels, network := newTestIngressProfiles(t)
	profile := saveTestIngressProfile(t, m, "a", "a.example.com")
	m.startAvailable = func() error { return nativeIngressProfileClientAvailable(&App{}) }
	if capability := m.Capabilities(); !capability.Supported || !strings.Contains(capability.Reason, "Kubernetes client") {
		t.Fatalf("missing client was not reported: %#v", capability)
	}
	if err := m.Start(profile.ID); err == nil || len(tunnels.snapshot()) != 0 {
		t.Fatal("missing client should prevent any tunnel creation")
	}
	m.startAvailable = nil
	if err := m.Start(profile.ID); err != nil {
		t.Fatal(err)
	}
	m.startAvailable = func() error { return nativeIngressProfileClientAvailable(&App{}) }
	if err := m.Stop(profile.ID); err != nil {
		t.Fatalf("client loss prevented cleanup: %v", err)
	}
	if len(network.snapshot()) != 0 || len(tunnels.snapshot()) != 0 {
		t.Fatal("client loss skipped local cleanup")
	}
}

func TestLosingResolverSupportDoesNotForgetPublishedRoutes(t *testing.T) {
	m, tunnels, network := newTestIngressProfiles(t)
	p := saveTestIngressProfile(t, m, "a", "a.example.com")
	if err := m.Start(p.ID); err != nil {
		t.Fatal(err)
	}
	m.supported = func() (bool, string) { return false, "PowerShell unavailable" }
	network.failures = []error{errors.New("resolver unavailable")}
	if err := m.Stop(p.ID); err == nil || !profileByID(t, m, p.ID).CleanupPending {
		t.Fatalf("lost pending DNS cleanup: %v", err)
	}
	if len(tunnels.snapshot()) == 0 {
		t.Fatal("released the published tunnels early")
	}
	if err := m.Close(); err != nil || len(network.snapshot()) > 0 || len(tunnels.snapshot()) > 0 {
		t.Fatalf("shutdown skipped DNS recovery: %v", err)
	}
}

func TestIngressProfileMalformedConfigurationStillAllowsLocalDNSRepair(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ingress_forwards.json")
	corrupt := []byte("{corrupted")
	if err := os.WriteFile(path, corrupt, 0600); err != nil {
		t.Fatal(err)
	}
	network := &fakeProfileNetwork{}
	m := newIngressProfileManager(path, newFakeProfileTunnels(), network, nil)
	defer m.cancel()
	m.supported = func() (bool, string) { return true, "" }
	if capability := m.Capabilities(); !capability.Supported || capability.Reason == "" {
		t.Fatalf("corrupt configuration hid repair or its error: %#v", capability)
	}
	if err := m.Start("anything"); err == nil || !strings.Contains(err.Error(), "read ingress profiles") {
		t.Fatalf("corrupt configuration did not prevent startup: %v", err)
	}
	if err := m.CleanupDNS(); err != nil {
		t.Fatalf("corrupt configuration prevented local repair: %v", err)
	}
	if len(network.calls) != 1 || len(network.calls[0]) != 0 {
		t.Fatal("repair did not remove stale DNS routes")
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != string(corrupt) {
		t.Fatalf("repair overwrote unreadable configuration: %q, %v", data, err)
	}
}

func TestIngressProfilesPersistOnlyConfigurationAndDoNotAutostart(t *testing.T) {
	m, tunnels, _ := newTestIngressProfiles(t)
	profile := saveTestIngressProfile(t, m, "a", "a.example.com")
	if err := m.Start(profile.ID); err != nil {
		t.Fatal(err)
	}
	profile.Label = "renamed"
	if err := m.Stop(profile.ID); err != nil {
		t.Fatal(err)
	}
	profile, err := m.Save(profile)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(m.configPath)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("configuration permissions: %v, %v", info, err)
	}
	data, err := os.ReadFile(m.configPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), `"active"`) || strings.Contains(string(data), `"status"`) {
		t.Fatalf("runtime state was persisted: %s", data)
	}
	loaded := newIngressProfileManager(m.configPath, tunnels, &fakeProfileNetwork{}, nil)
	defer loaded.cancel()
	if loaded.loadErr != nil {
		t.Fatal(loaded.loadErr)
	}
	state := profileByID(t, loaded, profile.ID)
	if state.Label != "renamed" || state.Active || state.Status != "stopped" {
		t.Fatalf("wrong reloaded state: %#v", state)
	}
	if len(tunnels.snapshot()) != 0 {
		t.Fatal("loading profiles started tunnels")
	}
}

func TestIngressProfileSaveFailurePreservesPreviousConfiguration(t *testing.T) {
	m, _, _ := newTestIngressProfiles(t)
	profile := saveTestIngressProfile(t, m, "a", "a.example.com")
	// A file in place of a parent directory reliably fails without depending
	// on filesystem permissions or whether the tests run as root.
	blocker := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(blocker, []byte("block"), 0600); err != nil {
		t.Fatal(err)
	}
	m.configPath = filepath.Join(blocker, "ingress_forwards.json")
	profile.Label = "unsaved"
	if _, err := m.Save(profile); err == nil {
		t.Fatal("expected persistence failure")
	}
	if state := profileByID(t, m, profile.ID); state.Label != "a" {
		t.Fatalf("failed save replaced valid state: %#v", state)
	}
}

func TestIngressProfileInactiveStopAndRepairReconcileStaleDNS(t *testing.T) {
	m, _, network := newTestIngressProfiles(t)
	profile := saveTestIngressProfile(t, m, "a", "a.example.com")
	network.failures = []error{errors.New("cleanup canceled")}
	if err := m.Stop(profile.ID); err == nil {
		t.Fatal("expected failed stale DNS cleanup")
	}
	if !profileByID(t, m, profile.ID).CleanupPending {
		t.Fatal("inactive cleanup failure must remain visible")
	}
	if err := m.CleanupDNS(); err != nil {
		t.Fatal(err)
	}
	if profileByID(t, m, profile.ID).CleanupPending {
		t.Fatal("repair did not clear inactive cleanup state")
	}
	if err := m.Start(profile.ID); err != nil {
		t.Fatal(err)
	}
	if err := m.CleanupDNS(); err == nil {
		t.Fatal("repair must not disrupt active sessions")
	}
}

func TestIngressProfileMonitorReflectsReconnectAndRecovery(t *testing.T) {
	m, tunnels, _ := newTestIngressProfiles(t)
	profile := saveTestIngressProfile(t, m, "a", "a.example.com")
	if err := m.Start(profile.ID); err != nil {
		t.Fatal(err)
	}
	id := tunnels.snapshot()[0].ID
	tunnels.mu.Lock()
	tunnels.status[id] = "reconnecting"
	tunnels.mu.Unlock()
	m.refreshStatuses()
	if got := profileByID(t, m, profile.ID).Status; got != "reconnecting" {
		t.Fatalf("want reconnecting, got %s", got)
	}
	tunnels.mu.Lock()
	tunnels.status[id] = "running"
	tunnels.mu.Unlock()
	m.refreshStatuses()
	if got := profileByID(t, m, profile.ID).Status; got != "running" {
		t.Fatalf("want running, got %s", got)
	}
}

type fakeIngressProfileDiscovery struct {
	serviceErr, ingressErr error
	contexts               []string
	services               []corev1.Service
	ingresses              []networkingv1.Ingress
}

func (f *fakeIngressProfileDiscovery) ListServicesForContext(name, _ string) ([]corev1.Service, error) {
	f.contexts = append(f.contexts, name)
	return f.services, f.serviceErr
}
func (f *fakeIngressProfileDiscovery) ListIngressesForContext(name, _ string) ([]networkingv1.Ingress, error) {
	f.contexts = append(f.contexts, name)
	return f.ingresses, f.ingressErr
}

func TestIngressProfileDiscoveryUsesExplicitContextAndConservativeDomains(t *testing.T) {
	m, _, _ := newTestIngressProfiles(t)
	client := &fakeIngressProfileDiscovery{
		services: []corev1.Service{{
			ObjectMeta: metav1.ObjectMeta{Name: "traefik", Namespace: "kube-system"},
			Spec:       corev1.ServiceSpec{Ports: []corev1.ServicePort{{Name: "web", Port: 8000}, {Name: "websecure", Port: 8443}}},
		}},
		ingresses: []networkingv1.Ingress{{Spec: networkingv1.IngressSpec{
			Rules: []networkingv1.IngressRule{{Host: "app.example.com"}, {Host: "*.dev.example.com"}},
		}}},
	}
	m.discovery = client
	discovery, err := m.Discover("explicit-other-context")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(client.contexts, []string{"explicit-other-context", "explicit-other-context"}) {
		t.Fatalf("discovery used implicit context: %#v", client.contexts)
	}
	if discovery.Controller == nil || discovery.Controller.HTTPPort != 8000 || discovery.Controller.HTTPSPort != 8443 {
		t.Fatalf("wrong detected service ports: %#v", discovery.Controller)
	}
	if !reflect.DeepEqual(discovery.Domains, []string{"app.example.com", "dev.example.com"}) {
		t.Fatalf("discovery inferred a broad parent domain: %#v", discovery.Domains)
	}
	client.ingressErr = errors.New("cannot list ingresses")
	discovery, err = m.Discover("restricted")
	if err != nil || discovery.Controller == nil || !strings.Contains(discovery.Warning, "cannot list ingresses") {
		t.Fatalf("lost controller: %#v, %v", discovery, err)
	}
	client.ingressErr = nil
	client.serviceErr = errors.New("cannot list services")
	client.ingresses[0].Spec.Rules = []networkingv1.IngressRule{
		{Host: "catalog-team-blue.cluster-2.dev.example.com"},
		{Host: "orders-team-blue.cluster-2.dev.example.com"},
	}
	discovery, err = m.Discover("restricted")
	if err != nil || !reflect.DeepEqual(discovery.Domains, []string{"cluster-2.dev.example.com"}) || !strings.Contains(discovery.Warning, "cannot list services") {
		t.Fatalf("lost ingress suffix: %#v, %v", discovery, err)
	}
	client.serviceErr = nil
	client.ingresses = nil
	discovery, err = m.Discover("empty-cluster")
	if err != nil || len(discovery.Hostnames) != 0 {
		t.Fatalf("empty cluster should permit manual configuration: %#v, %v", discovery, err)
	}
}

func TestIngressProfileDiscoveryOffersAllControllerServices(t *testing.T) {
	m, _, _ := newTestIngressProfiles(t)
	svc := func(ns, name string, protocol corev1.Protocol, port int32) corev1.Service {
		return corev1.Service{
			ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: name},
			Spec:       corev1.ServiceSpec{Ports: []corev1.ServicePort{{Protocol: protocol, Port: port}}},
		}
	}
	m.discovery = &fakeIngressProfileDiscovery{services: []corev1.Service{
		svc("public", "traefik", corev1.ProtocolTCP, 443),
		svc("internal", "nginx-ingress-admission", corev1.ProtocolTCP, 443),
		svc("internal", "nginx-ingress", corev1.ProtocolTCP, 80),
		svc("edge", "traefik-udp", corev1.ProtocolUDP, 443),
		svc("apps", "api", corev1.ProtocolTCP, 80),
	}}
	got, err := m.Discover("multiple")
	want := []IngressController{
		{Namespace: "internal", Name: "nginx-ingress", Type: "nginx", HTTPPort: 80},
		{Namespace: "public", Name: "traefik", Type: "traefik", HTTPSPort: 443},
	}
	if err != nil || !reflect.DeepEqual(got.Controllers, want) || !reflect.DeepEqual(got.Controller, &want[0]) {
		t.Fatalf("unexpected discovery: %+v, %v", got, err)
	}
}

func TestIngressProfileDiscoverySuggestsEditableDomains(t *testing.T) {
	for _, test := range []struct {
		name          string
		rules         []string
		tls           []string
		wantDomains   []string
		wantHostnames []string
	}{
		{
			name:        "cluster siblings",
			rules:       []string{"a.tenant.example.net", "b.tenant.example.net"},
			wantDomains: []string{"tenant.example.net"},
		},
		{
			name:        "separate environments",
			rules:       []string{"a.dev.example.com", "b.dev.example.com", "a.stage.example.com", "b.stage.example.com"},
			wantDomains: []string{"dev.example.com", "stage.example.com"},
		},
		{
			name:        "organizational siblings stay exact",
			rules:       []string{"app.example.com", "api.example.com", "tenant.example.net", "other.example.net"},
			wantDomains: []string{"api.example.com", "app.example.com", "other.example.net", "tenant.example.net"},
		},
		{
			name:        "explicit organizational wildcard",
			rules:       []string{"app.example.com", "api.example.com"},
			tls:         []string{"*.example.com"},
			wantDomains: []string{"example.com"},
		},
		{
			name:        "wildcard exact and unrelated zone",
			rules:       []string{"*.dev.example.com", "app.dev.example.com", "a.team.dev.example.com", "b.team.dev.example.com", "solo.stage.example.com", "a.test.other.org", "b.test.other.org"},
			tls:         []string{"*.team.dev.example.com"},
			wantDomains: []string{"dev.example.com", "solo.stage.example.com", "test.other.org"},
		},
		{
			name:          "duplicate rule and TLS hosts do not imply siblings",
			rules:         []string{"APP.Dev.Example.COM", "app.dev.example.com"},
			tls:           []string{"app.dev.example.com.", "app.dev.example.com"},
			wantDomains:   []string{"app.dev.example.com"},
			wantHostnames: []string{"app.dev.example.com"},
		},
		{
			name:        "TLS-only siblings",
			tls:         []string{"app.dev.example.com", "api.dev.example.com"},
			wantDomains: []string{"dev.example.com"},
		},
		{
			name:          "malformed and public suffix hosts ignored",
			rules:         []string{"", "localhost", "127.0.0.1", "https://app.example.com", "app.example.com:443", "-bad.example.com", "bad..example.com", "*.*.example.com", "co.uk", "*.co.uk", "good.dev.example.com"},
			tls:           []string{" *.OTHER.example.com. ", "bad_name.example.com"},
			wantDomains:   []string{"good.dev.example.com", "other.example.com"},
			wantHostnames: []string{"*.other.example.com", "good.dev.example.com"},
		},
		{
			name:        "multi-label public suffix boundary",
			rules:       []string{"app.example.co.uk", "api.example.co.uk", "a.dev.example.co.uk", "b.dev.example.co.uk"},
			wantDomains: []string{"api.example.co.uk", "app.example.co.uk", "dev.example.co.uk"},
		},
		{
			name:        "private public suffix boundary",
			rules:       []string{"app.tenant.github.io", "api.tenant.github.io", "a.dev.tenant.github.io", "b.dev.tenant.github.io"},
			wantDomains: []string{"api.tenant.github.io", "app.tenant.github.io", "dev.tenant.github.io"},
		},
		{
			name:        "observed apex covers descendants",
			rules:       []string{"example.com", "app.example.com", "a.dev.example.com", "b.dev.example.com"},
			wantDomains: []string{"example.com"},
		},
		{
			name:        "wildcard and apex deduplicated",
			rules:       []string{"dev.example.com", "app.dev.example.com"},
			tls:         []string{"*.dev.example.com", "*.dev.example.com"},
			wantDomains: []string{"dev.example.com"},
		},
		{
			name:        "nested inferred suffixes remove redundant children",
			rules:       []string{"a.team.dev.example.com", "b.team.dev.example.com", "one.dev.example.com", "two.dev.example.com"},
			wantDomains: []string{"dev.example.com"},
		},
		{
			name:        "only immediate siblings group",
			rules:       []string{"app.one.dev.example.com", "api.two.dev.example.com"},
			wantDomains: []string{"api.two.dev.example.com", "app.one.dev.example.com"},
		},
		{
			name:        "no valid hosts",
			rules:       []string{"*.com", "co.uk", ""},
			wantDomains: []string{},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			m, _, _ := newTestIngressProfiles(t)
			ingress := networkingv1.Ingress{}
			for _, host := range test.rules {
				ingress.Spec.Rules = append(ingress.Spec.Rules, networkingv1.IngressRule{Host: host})
			}
			ingress.Spec.TLS = []networkingv1.IngressTLS{{Hosts: test.tls}}
			m.discovery = &fakeIngressProfileDiscovery{ingresses: []networkingv1.Ingress{ingress}}
			discovery, err := m.Discover("discovery-test")
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(discovery.Domains, test.wantDomains) {
				t.Fatalf("domains = %#v; want %#v", discovery.Domains, test.wantDomains)
			}
			if test.wantHostnames != nil && !reflect.DeepEqual(discovery.Hostnames, test.wantHostnames) {
				t.Fatalf("hostnames = %#v; want %#v", discovery.Hostnames, test.wantHostnames)
			}
		})
	}
}

func TestIngressProfileRejectsUnsupportedAndLegacyForwarding(t *testing.T) {
	m, tunnels, _ := newTestIngressProfiles(t)
	profile := saveTestIngressProfile(t, m, "a", "a.example.com")
	m.supported = func() (bool, string) { return false, "unsupported test platform" }
	if err := m.Start(profile.ID); err == nil || len(tunnels.snapshot()) != 0 {
		t.Fatal("unsupported platforms must not create tunnels")
	}
	m.supported = func() (bool, string) { return true, "" }
	m.legacyActive = func() bool { return true }
	if err := m.Start(profile.ID); err == nil || len(tunnels.snapshot()) != 0 {
		t.Fatal("legacy active forwarding must prevent native startup")
	}
}

func TestIngressProfileBackendAvailabilityRequiresRunningOwnedTunnel(t *testing.T) {
	manager := &PortForwardManager{active: map[string]*ActivePortForward{
		"child": {
			Config: PortForwardConfig{IngressProfileID: "profile-a", LocalPort: 20001},
			Status: "running",
		},
		"ordinary": {
			Config: PortForwardConfig{LocalPort: 20002},
			Status: "running",
		},
	}}
	adapter := profileTunnelAdapter{manager}
	for _, test := range []struct {
		name, owner, address string
		want                 bool
	}{
		{"owned running tunnel", "profile-a", "127.0.0.1:20001", true},
		{"different profile", "profile-b", "127.0.0.1:20001", false},
		{"different port", "profile-a", "127.0.0.1:20002", false},
		{"ordinary forward", "", "127.0.0.1:20002", false},
		{"hostname backend", "profile-a", "localhost:20001", false},
		{"different loopback address", "profile-a", "127.0.0.2:20001", false},
		{"IPv6 loopback", "profile-a", "[::1]:20001", false},
		{"non-loopback", "profile-a", "192.0.2.1:20001", false},
		{"service name port", "profile-a", "127.0.0.1:https", false},
		{"signed port", "profile-a", "127.0.0.1:+20001", false},
		{"missing port", "profile-a", "127.0.0.1", false},
		{"zero port", "profile-a", "127.0.0.1:0", false},
		{"oversized port", "profile-a", "127.0.0.1:65536", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := adapter.BackendAvailable(test.owner, test.address); got != test.want {
				t.Fatalf("BackendAvailable(%q, %q) = %v; want %v", test.owner, test.address, got, test.want)
			}
		})
	}
	for _, status := range []string{"starting", "reconnecting", "error", "stopped"} {
		manager.mutex.Lock()
		manager.active["child"].Status = status
		manager.mutex.Unlock()
		if adapter.BackendAvailable("profile-a", "127.0.0.1:20001") {
			t.Fatalf("backend accepted while tunnel was %s", status)
		}
	}
	manager.mutex.Lock()
	manager.active["child"].Status = "running"
	manager.mutex.Unlock()
	if !adapter.BackendAvailable("profile-a", "127.0.0.1:20001") {
		t.Fatal("recovered tunnel remained unavailable")
	}
	manager.mutex.Lock()
	delete(manager.active, "child")
	manager.mutex.Unlock()
	if adapter.BackendAvailable("profile-a", "127.0.0.1:20001") {
		t.Fatal("removed tunnel remained available")
	}
	if (profileTunnelAdapter{}).BackendAvailable("profile-a", "127.0.0.1:20001") {
		t.Fatal("missing tunnel manager was considered available")
	}
}
