package app

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func ingressPluginApp(t *testing.T, m *IngressProfileManager) *App {
	t.Helper()
	a := &App{ingressProfiles: m}
	a.plugins = loadPlugins(a, fstest.MapFS{}, filepath.Join(t.TempDir(), "plugins.json"), "", []bundledPlugin{ingressForwardingPlugin})
	t.Cleanup(func() { a.plugins.stopLive(a) })
	return a
}

func TestIngressForwardingPluginDisabled(t *testing.T) {
	a := &App{}
	a.plugins = loadPlugins(a, nil, filepath.Join(t.TempDir(), "plugins.json"), ingressForwardingID, []bundledPlugin{ingressForwardingPlugin})
	if a.ingressProfiles != nil || a.ingressForwardManager != nil || a.ingressMonitorCancel != nil {
		t.Fatal("disabled plugin initialized forwarding services")
	}
	if state := a.GetIngressForwardState(); state.Active || state.Status != "stopped" {
		t.Fatalf("legacy state %+v", state)
	}
	if caps := a.GetIngressForwardCapabilities(); caps.Supported || !strings.Contains(caps.Reason, "disabled") {
		t.Fatalf("capabilities %+v", caps)
	}
	if len(a.ListIngressForwardProfiles()) != 0 {
		t.Fatal("exposed disabled profiles")
	}

	_, detect := a.DetectIngressController()
	_, hostnames := a.CollectIngressHostnames(nil)
	_, managed := a.GetManagedHosts()
	_, save := a.SaveIngressForwardProfile(IngressForwardProfile{})
	_, discovery := a.DiscoverIngressForwardProfile("dev")
	for name, err := range map[string]error{
		"detect": detect, "hostnames": hostnames, "managed": managed, "save": save, "discover": discovery,
		"start": a.StartIngressForward(IngressController{}, nil), "stop": a.StopIngressForward(),
		"refresh": a.RefreshIngressHostnames(nil), "start profile": a.StartIngressForwardProfile("a"),
		"stop profile": a.StopIngressForwardProfile("a"), "remove": a.RemoveIngressForwardProfile("a"),
		"cleanup": a.CleanupIngressForwardDNS(),
	} {
		if err == nil || !strings.Contains(err.Error(), "Ingress Forwarding plugin is disabled") {
			t.Errorf("%s: %v", name, err)
		}
	}
	_, podErr := a.GetPodPorts("ns", "pod")
	_, svcErr := a.GetServicePorts("ns", "svc")
	for _, err := range []error{podErr, svcErr} {
		if err == nil || !strings.Contains(err.Error(), "client not initialized") {
			t.Errorf("core port lookup unavailable: %v", err)
		}
	}
}

func TestIngressForwardingLivePolicyAndRecovery(t *testing.T) {
	m, tunnels, network := newTestIngressProfiles(t)
	profile := saveTestIngressProfile(t, m, "dev", "dev.example.com")
	a := ingressPluginApp(t, m)
	if err := a.StartIngressForwardProfile(profile.ID); err != nil {
		t.Fatal(err)
	}
	refusesDisable := func() {
		t.Helper()
		if _, err := a.SetPluginEnabled(ingressForwardingID, false); err == nil || !strings.Contains(err.Error(), "cleanup") {
			t.Fatalf("expected cleanup guard: %v", err)
		}
		if !a.GetPlugins()[0].Active || !a.GetPlugins()[0].Enabled || a.ingressMonitorCancel == nil {
			t.Fatal("guard deactivated a live session")
		}
	}
	refusesDisable()
	if _, err := os.Stat(a.plugins.path); !os.IsNotExist(err) {
		t.Fatal("refused disable changed preferences")
	}
	if _, err := a.SetPluginPermission(ingressForwardingID, ingressStart, false); err != nil {
		t.Fatal(err)
	}
	for _, err := range []error{a.StartIngressForwardProfile(profile.ID), a.StartIngressForward(IngressController{}, nil), a.RefreshIngressHostnames(nil)} {
		if err == nil || !strings.Contains(err.Error(), ingressStart) {
			t.Errorf("missing start permission check: %v", err)
		}
	}
	network.failures = []error{errors.New("permission denied")}
	if err := a.StopIngressForwardProfile(profile.ID); err == nil || !profileByID(t, m, profile.ID).CleanupPending {
		t.Fatalf("cleanup failure lost: %v", err)
	}
	refusesDisable()
	if err := a.StopIngressForwardProfile(profile.ID); err != nil {
		t.Fatal(err)
	}
	if err := a.CleanupIngressForwardDNS(); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginEnabled(ingressForwardingID, false); err != nil {
		t.Fatal(err)
	}
	if a.ingressMonitorCancel != nil || len(a.ListIngressForwardProfiles()) != 0 {
		t.Fatal("disabled plugin kept monitor or exposed profiles")
	}
	if _, err := a.SetPluginEnabled(ingressForwardingID, true); err != nil {
		t.Fatal(err)
	}
	if saved := a.ListIngressForwardProfiles(); len(saved) != 1 || saved[0].ID != profile.ID || saved[0].Active || a.ingressMonitorCancel == nil || len(tunnels.snapshot()) > 0 || len(network.snapshot()) > 0 {
		t.Fatalf("reactivation should restore idle configuration only: %+v", saved)
	}
	if err := a.StartIngressForwardProfile(profile.ID); err == nil || !strings.Contains(err.Error(), ingressStart) {
		t.Fatalf("reactivation lost permission: %v", err)
	}
}

type failingIngressHosts struct {
	ingressHosts
	failure error
}

func (h *failingIngressHosts) RemoveEntries() error { return h.failure }

func TestIngressForwardingLegacyStopRetainsFailedCleanup(t *testing.T) {
	m, _, _ := newTestIngressProfiles(t)
	a := ingressPluginApp(t, m)
	h := &failingIngressHosts{failure: errors.New("denied")}
	a.ingressForwardManager.hostsManager = h
	a.ingressForwardManager.state = IngressForwardState{Active: true, Status: "running", HostsFileUpdated: true}
	if _, err := a.SetPluginEnabled(ingressForwardingID, false); err == nil {
		t.Fatal("disabled with active legacy forwarding")
	}
	if err := a.StopIngressForward(); err == nil || !strings.Contains(err.Error(), "cleanup") {
		t.Fatalf("lost error: %v", err)
	}
	if state := a.GetIngressForwardState(); !state.Active || state.Status != "error" || !state.HostsFileUpdated {
		t.Fatalf("cannot retry: %+v", state)
	}
	if _, err := a.SetPluginEnabled(ingressForwardingID, false); err == nil {
		t.Fatal("disabled with pending hosts cleanup")
	}
	h.failure = nil
	if err := a.StopIngressForward(); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SetPluginEnabled(ingressForwardingID, false); err != nil {
		t.Fatal(err)
	}
	if a.GetIngressForwardState().Active {
		t.Fatal("legacy forwarding survived cleanup")
	}
}
