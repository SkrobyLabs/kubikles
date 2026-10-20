package ingressnet

import (
	"errors"
	"reflect"
	"testing"

	"kubikles/pkg/ingressproxy"
)

type fakeResolver struct {
	domains  []string
	fail     bool
	released bool
}

func (*fakeResolver) Acquire() error   { return nil }
func (r *fakeResolver) Release() error { r.released = true; return nil }
func (r *fakeResolver) Apply(domains []string, _ int) error {
	if r.fail {
		return errors.New("authorization cancelled")
	}
	r.domains = append([]string(nil), domains...)
	return nil
}

type fakeRouter struct {
	routes []ingressproxy.Route
	closed bool
}

func (*fakeRouter) Start() error       { return nil }
func (*fakeRouter) DNSAddress() string { return "127.0.0.1:53535" }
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
