package ingressnet

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"kubikles/pkg/ingressproxy"
)

type fakeResolver struct {
	domains  []string
	fail     bool
	released bool
	applies  int
}

func (*fakeResolver) Acquire() error   { return nil }
func (r *fakeResolver) Release() error { r.released = true; return nil }
func (r *fakeResolver) Apply(domains []string, _ int) error {
	r.applies++
	if r.fail {
		return errors.New("authorization cancelled")
	}
	r.domains = append([]string(nil), domains...)
	return nil
}

type fakeRouter struct {
	routes     []ingressproxy.Route
	closed     bool
	checkErr   error
	checkCalls int
}

func (*fakeRouter) Start() error       { return nil }
func (*fakeRouter) DNSAddress() string { return "127.0.0.1:53535" }
func (r *fakeRouter) CheckLocalListeners(context.Context) error {
	r.checkCalls++
	return r.checkErr
}
func (r *fakeRouter) SetRoutes(routes []ingressproxy.Route) error {
	r.routes = cloneRoutes(routes)
	return nil
}
func (r *fakeRouter) Close() error { r.closed = true; return nil }

func TestFailedDNSUpdatePreservesOtherSessionsAndAllowsRetry(t *testing.T) {
	dns := &fakeResolver{}
	proxy := &fakeRouter{}
	manager := &Manager{resolver: dns, newRouter: func() router { return proxy }}
	a := ingressproxy.Route{ID: "a", Domains: []string{"dev.example.com"}, HTTPSBackend: "127.0.0.1:10001"}
	b := ingressproxy.Route{ID: "b", Domains: []string{"stage.example.com"}, HTTPSBackend: "127.0.0.1:10002"}
	if err := manager.Apply([]ingressproxy.Route{a}); err != nil {
		t.Fatal(err)
	}
	dns.fail = true
	if err := manager.Apply([]ingressproxy.Route{a, b}); err == nil {
		t.Fatal("expected DNS failure")
	}
	if !reflect.DeepEqual(proxy.routes, []ingressproxy.Route{a}) || proxy.closed {
		t.Fatal("existing session lost on failed add")
	}
	if err := manager.Close(); err == nil {
		t.Fatal("expected cleanup failure")
	}
	if proxy.closed || dns.released {
		t.Fatal("lost ownership before successful cleanup")
	}
	dns.fail = false
	if err := manager.Close(); err != nil {
		t.Fatal(err)
	}
	if !proxy.closed || !dns.released || len(dns.domains) != 0 {
		t.Fatal("cleanup did not finish")
	}
}

func TestCleanupWithoutRuntimeReconcilesStaleResolverFiles(t *testing.T) {
	dns := &fakeResolver{domains: []string{"stale.example.com"}}
	manager := &Manager{resolver: dns}
	if err := manager.Close(); err != nil {
		t.Fatal(err)
	}
	if len(dns.domains) != 0 || !dns.released {
		t.Fatal("stale DNS not removed")
	}
}

func TestUnreachableListenersRollbackBeforePublishingDNS(t *testing.T) {
	dns := &fakeResolver{}
	proxy := &fakeRouter{checkErr: errors.New("local connection did not reach this engine")}
	manager := &Manager{resolver: dns, newRouter: func() router { return proxy }}
	route := ingressproxy.Route{ID: "a", Domains: []string{"dev.example.com"}, HTTPSBackend: "127.0.0.1:10001"}
	if err := manager.Apply([]ingressproxy.Route{route}); !errors.Is(err, proxy.checkErr) {
		t.Fatalf("expected listener validation failure, got %v", err)
	}
	if dns.applies != 0 || len(proxy.routes) != 0 || len(manager.routes) != 0 {
		t.Fatal("failed listener validation published routes or DNS")
	}
	if !proxy.closed || !dns.released || manager.engine != nil || manager.acquired {
		t.Fatal("failed listener validation retained new listeners or ownership")
	}
}

func TestUnreachableListenersPreserveExistingProfilesAndAllowRemoval(t *testing.T) {
	dns := &fakeResolver{}
	proxy := &fakeRouter{}
	manager := &Manager{resolver: dns, newRouter: func() router { return proxy }}
	a := ingressproxy.Route{ID: "a", Domains: []string{"dev.example.com"}, HTTPSBackend: "127.0.0.1:10001"}
	b := ingressproxy.Route{ID: "b", Domains: []string{"stage.example.com"}, HTTPSBackend: "127.0.0.1:10002"}
	c := ingressproxy.Route{ID: "c", Domains: []string{"other.example.com"}, HTTPSBackend: "127.0.0.1:10003"}
	if err := manager.Apply([]ingressproxy.Route{a, b}); err != nil {
		t.Fatal(err)
	}
	proxy.checkErr = errors.New("local connection was diverted")
	if err := manager.Apply([]ingressproxy.Route{a, b, c}); !errors.Is(err, proxy.checkErr) {
		t.Fatalf("expected validation failure when adding a profile, got %v", err)
	}
	if !reflect.DeepEqual(proxy.routes, []ingressproxy.Route{a, b}) ||
		!reflect.DeepEqual(manager.routes, []ingressproxy.Route{a, b}) ||
		!reflect.DeepEqual(dns.domains, []string{"dev.example.com", "stage.example.com"}) ||
		proxy.closed || dns.released || dns.applies != 1 {
		t.Fatal("failed additional profile changed existing routes, DNS, or ownership")
	}
	if err := manager.Apply([]ingressproxy.Route{a}); err != nil {
		t.Fatalf("broken local routing must not prevent profile removal: %v", err)
	}
	if proxy.checkCalls != 2 || !reflect.DeepEqual(proxy.routes, []ingressproxy.Route{a}) ||
		!reflect.DeepEqual(dns.domains, []string{"dev.example.com"}) {
		t.Fatal("profile removal checked reachability or lost the remaining profile")
	}
	if err := manager.Close(); err != nil {
		t.Fatal(err)
	}
	if proxy.checkCalls != 2 || !proxy.closed || !dns.released || len(dns.domains) != 0 {
		t.Fatal("final cleanup did not finish independently of listener reachability")
	}
}
