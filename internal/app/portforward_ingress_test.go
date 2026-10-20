package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"kubikles/pkg/events"
)

type ingressChildEventRecorder struct {
	mu     sync.Mutex
	events []PortForwardEvent
}

func (r *ingressChildEventRecorder) emit(name string, data ...interface{}) {
	if name != "port-forward-event" || len(data) != 1 {
		return
	}
	event, ok := data[0].(PortForwardEvent)
	if !ok {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, event)
}

func (r *ingressChildEventRecorder) snapshot() []PortForwardEvent {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]PortForwardEvent(nil), r.events...)
}

func ingressChildTestManager(t *testing.T) (*App, *PortForwardManager, *ingressChildEventRecorder) {
	t.Helper()
	recorder := &ingressChildEventRecorder{}
	app := &App{emitter: events.EmitterFunc(recorder.emit)}
	manager := &PortForwardManager{
		app:        app,
		configs:    make(map[string]*PortForwardConfig),
		active:     make(map[string]*ActivePortForward),
		usedPorts:  make(map[int]string),
		configPath: filepath.Join(t.TempDir(), "port_forwards.json"),
	}
	app.portForwardManager = manager
	return app, manager, recorder
}

func ingressChildTestConfig(owned bool) PortForwardConfig {
	config := PortForwardConfig{
		ID: "ordinary", Context: "cluster-a", Namespace: "ingress-system",
		ResourceType: "service", ResourceName: "controller",
		LocalPort: 18080, RemotePort: 80, Label: "User forward",
	}
	if owned {
		config.ID = "profile-child"
		config.LocalPort = 18081
		config.Label = "Ingress profile Cluster A"
		config.IngressProfileID = "profile-a"
		config.KeepAlive = true
	}
	return config
}

func addIngressChildTestConfig(t *testing.T, manager *PortForwardManager, owned bool) PortForwardConfig {
	t.Helper()
	config, err := manager.AddConfig(ingressChildTestConfig(owned))
	if err != nil {
		t.Fatal(err)
	}
	return *config
}

func markIngressChildTestActive(manager *PortForwardManager, config PortForwardConfig) *ActivePortForward {
	forward := &ActivePortForward{
		Config: config, Status: "running",
		stopChan: make(chan struct{}), doneChan: make(chan struct{}),
	}
	// Simulate a worker that has finished; Stop remains the real implementation,
	// including its ownership-visible channel, active map, and event behavior.
	close(forward.doneChan)
	manager.active[config.ID] = forward
	return forward
}

func TestPortForwardIngressChildrenHiddenAndNotPersisted(t *testing.T) {
	app, manager, _ := ingressChildTestManager(t)
	ordinary := addIngressChildTestConfig(t, manager, false)
	child := addIngressChildTestConfig(t, manager, true)
	markIngressChildTestActive(manager, ordinary)
	markIngressChildTestActive(manager, child)

	for _, contextName := range []string{"", ordinary.Context} {
		configs := app.GetPortForwardConfigs(contextName)
		if len(configs) != 1 || configs[0].ID != ordinary.ID {
			t.Fatalf("public configs for %q expose an owned child: %+v", contextName, configs)
		}
	}
	active := app.GetActivePortForwards()
	if len(active) != 1 || active[0].Config.ID != ordinary.ID {
		t.Fatalf("public active forwards expose an owned child: %+v", active)
	}
	if manager.configs[child.ID] == nil || manager.active[child.ID] == nil || manager.usedPorts[child.LocalPort] != child.ID {
		t.Fatal("hiding a child removed its internal ownership or port reservation")
	}

	data, err := os.ReadFile(manager.configPath)
	if err != nil {
		t.Fatal(err)
	}
	var storage PortForwardStorage
	if err := json.Unmarshal(data, &storage); err != nil {
		t.Fatal(err)
	}
	if len(storage.Configs) != 1 || storage.Configs[0].ID != ordinary.ID {
		t.Fatalf("persisted runtime child or lost ordinary forward: %s", data)
	}
	if strings.Contains(string(data), child.IngressProfileID) || strings.Contains(string(data), child.ID) {
		t.Fatalf("persisted child ownership metadata: %s", data)
	}
}

func TestPortForwardIngressStaleChildrenIgnoredOnReload(t *testing.T) {
	_, manager, _ := ingressChildTestManager(t)
	ordinary, child := ingressChildTestConfig(false), ingressChildTestConfig(true)
	child.AutoStart = true // Even an old file requesting autostart cannot restore it.
	data, err := json.Marshal(PortForwardStorage{Configs: []PortForwardConfig{ordinary, child}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(manager.configPath, data, 0600); err != nil {
		t.Fatal(err)
	}
	manager.loadConfigs()
	if len(manager.configs) != 1 || manager.configs[ordinary.ID] == nil {
		t.Fatalf("reload did not retain only the ordinary config: %+v", manager.configs)
	}
	if _, exists := manager.configs[child.ID]; exists {
		t.Fatal("stale owned child was restored")
	}
	if _, reserved := manager.usedPorts[child.LocalPort]; reserved {
		t.Fatal("stale child kept its runtime port reserved after reload")
	}
	if manager.usedPorts[ordinary.LocalPort] != ordinary.ID {
		t.Fatal("ordinary config lost its port reservation on reload")
	}
}

func TestPortForwardIngressPublicMutationsRejectOwnedIDs(t *testing.T) {
	operations := []struct {
		name string
		call func(*App, PortForwardConfig) error
	}{
		{"add", func(app *App, config PortForwardConfig) error {
			config.IngressProfileID = "" // Existing ownership cannot be erased by input.
			_, err := app.AddPortForwardConfig(config)
			return err
		}},
		{"update", func(app *App, config PortForwardConfig) error {
			config.IngressProfileID = ""
			config.Label = "Unauthorized edit"
			return app.UpdatePortForwardConfig(config)
		}},
		{"delete", func(app *App, config PortForwardConfig) error {
			return app.DeletePortForwardConfig(config.ID)
		}},
		{"start", func(app *App, config PortForwardConfig) error {
			return app.StartPortForward(config.ID)
		}},
		{"stop", func(app *App, config PortForwardConfig) error {
			return app.StopPortForward(config.ID)
		}},
	}
	for _, operation := range operations {
		t.Run(operation.name, func(t *testing.T) {
			app, manager, recorder := ingressChildTestManager(t)
			child := addIngressChildTestConfig(t, manager, true)
			active := markIngressChildTestActive(manager, child)
			err := operation.call(app, child)
			if err == nil || !strings.Contains(err.Error(), "ingress profile") {
				t.Fatalf("expected ownership rejection, got %v", err)
			}
			if current := manager.configs[child.ID]; current == nil || !reflect.DeepEqual(*current, child) {
				t.Fatalf("rejected mutation changed the child: %+v", current)
			}
			if manager.active[child.ID] != active || manager.usedPorts[child.LocalPort] != child.ID {
				t.Fatal("rejected mutation changed active state or port ownership")
			}
			select {
			case <-active.stopChan:
				t.Fatal("rejected mutation stopped the child")
			default:
			}
			if emitted := recorder.snapshot(); len(emitted) != 0 {
				t.Fatalf("rejected child mutation emitted ordinary events: %+v", emitted)
			}
		})
	}
	t.Run("cannot-create-owned-child", func(t *testing.T) {
		app, manager, _ := ingressChildTestManager(t)
		if _, err := app.AddPortForwardConfig(ingressChildTestConfig(true)); err == nil {
			t.Fatal("public API allowed creation of an owned child")
		}
		if len(manager.configs) != 0 || len(manager.usedPorts) != 0 {
			t.Fatal("rejected creation allocated runtime state")
		}
	})
}

func TestPortForwardIngressOrdinaryStopAllPreservesChildren(t *testing.T) {
	app, manager, recorder := ingressChildTestManager(t)
	ordinary := addIngressChildTestConfig(t, manager, false)
	child := addIngressChildTestConfig(t, manager, true)
	ordinaryActive := markIngressChildTestActive(manager, ordinary)
	childActive := markIngressChildTestActive(manager, child)
	app.StopAllPortForwards()
	if _, running := manager.active[ordinary.ID]; running {
		t.Fatal("ordinary Stop All left an ordinary forward active")
	}
	select {
	case <-ordinaryActive.stopChan:
	default:
		t.Fatal("ordinary Stop All did not signal the ordinary worker")
	}
	if manager.active[child.ID] != childActive || manager.configs[child.ID] == nil || manager.usedPorts[child.LocalPort] != child.ID {
		t.Fatal("ordinary Stop All removed child ownership or active state")
	}
	select {
	case <-childActive.stopChan:
		t.Fatal("ordinary Stop All stopped an ingress child")
	default:
	}
	for _, event := range recorder.snapshot() {
		if event.ConfigID == child.ID {
			t.Fatalf("ordinary Stop All emitted a child event: %+v", event)
		}
	}
}

func TestPortForwardIngressChildLifecycleSuppressesOrdinaryEvents(t *testing.T) {
	_, manager, recorder := ingressChildTestManager(t)
	child := addIngressChildTestConfig(t, manager, true)
	markIngressChildTestActive(manager, child)
	for _, status := range []string{"running", "reconnecting", "error"} {
		manager.updateStatus(child.ID, status, "test status")
	}
	if err := manager.Stop(child.ID); err != nil {
		t.Fatal(err)
	}
	if err := manager.DeleteConfig(child.ID); err != nil {
		t.Fatal(err)
	}
	if emitted := recorder.snapshot(); len(emitted) != 0 {
		t.Fatalf("owned child lifecycle emitted ordinary events: %+v", emitted)
	}

	// Prove the same event path still works for normal forwards.
	ordinary := addIngressChildTestConfig(t, manager, false)
	markIngressChildTestActive(manager, ordinary)
	manager.updateStatus(ordinary.ID, "running", "")
	if err := manager.Stop(ordinary.ID); err != nil {
		t.Fatal(err)
	}
	if err := manager.DeleteConfig(ordinary.ID); err != nil {
		t.Fatal(err)
	}
	emitted := recorder.snapshot()
	if len(emitted) != 4 {
		t.Fatalf("ordinary lifecycle should emit add/start/stop/remove events, got %+v", emitted)
	}
	for i, want := range []string{"config_added", "started", "stopped", "config_removed"} {
		if emitted[i].Type != want || emitted[i].ConfigID != ordinary.ID {
			t.Fatalf("ordinary event %d = %+v, want %s", i, emitted[i], want)
		}
	}
}
