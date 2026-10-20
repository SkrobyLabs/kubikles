// Package ingressnet connects the portable ingress router to the host resolver.
// Each platform owns only its own resolver configuration; it must never replace
// the system's default DNS servers or flush unrelated firewall rules.
package ingressnet

import (
	"context"
	"errors"
	"fmt"
	"net"
	"reflect"
	"strconv"
	"sync"
	"time"

	"kubikles/pkg/ingressproxy"
)

type router interface {
	Start() error
	CheckLocalListeners(context.Context) error
	SetRoutes([]ingressproxy.Route) error
	DNSAddress() string
	Close() error
}

type resolver interface {
	Acquire() error
	Apply(domains []string, port int) error
	Release() error
}

// Manager serializes publication of the aggregate routes from all profiles.
// Resolver updates are transactional. If cleanup fails, the listener and its
// ownership lock remain alive so cleanup can be retried without losing state.
type Manager struct {
	mu        sync.Mutex
	resolver  resolver
	newRouter func() router
	engine    router
	routes    []ingressproxy.Route
	acquired  bool
}

// NewManager accepts a concurrency-safe backend readiness check (or nil).
// It is evaluated for data traffic without changing DNS during reconnects.
func NewManager(backendAvailable func(string, string) bool) *Manager {
	return &Manager{
		resolver: newPlatformResolver(),
		newRouter: func() router {
			// On macOS, wildcard low-port binds are allowed without running the
			// app as root. The engine rejects non-loopback peers before parsing
			// either HTTP or TLS. DNS advertises IPv4 loopback only.
			return ingressproxy.New(ingressproxy.Options{
				DNSAddress: "127.0.0.1:0", HTTPAddress: ":80", HTTPSAddress: ":443",
				BackendAvailable: backendAvailable,
			})
		},
	}
}

func (m *Manager) Apply(routes []ingressproxy.Route) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.acquired {
		if err := m.resolver.Acquire(); err != nil {
			return err
		}
		m.acquired = true
	}
	if len(routes) == 0 {
		// Include stale owned resolver files from an earlier crashed process.
		if err := m.resolver.Apply(nil, 0); err != nil {
			return fmt.Errorf("remove local ingress DNS: %w", err)
		}
		var err error
		if m.engine != nil {
			err = m.engine.Close()
			m.engine = nil
		}
		m.routes = nil
		err = errors.Join(err, m.resolver.Release())
		m.acquired = false
		return err
	}
	fresh := m.engine == nil
	if fresh {
		m.engine = m.newRouter()
		if err := m.engine.Start(); err != nil {
			_ = m.engine.Close()
			m.engine = nil
			_ = m.resolver.Release()
			m.acquired = false
			return fmt.Errorf("start local ingress listeners (ports 80 and 443 must be free): %w", err)
		}
	}
	fail := func(err error) error {
		if fresh {
			_ = m.engine.Close()
			m.engine = nil
			_ = m.resolver.Release()
			m.acquired = false
		}
		return err
	}
	// Validate additions before replacing any live routes or publishing DNS.
	// Pure removals must remain possible even if local routing is broken.
	if fresh || routesAddedOrChanged(m.routes, routes) {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		err := m.engine.CheckLocalListeners(ctx)
		cancel()
		if err != nil {
			return fail(fmt.Errorf("verify local ingress listeners: %w", err))
		}
	}
	if err := m.engine.SetRoutes(routes); err != nil {
		return fail(err)
	}
	_, portString, err := net.SplitHostPort(m.engine.DNSAddress())
	if err != nil {
		_ = m.engine.SetRoutes(m.routes)
		return fail(err)
	}
	port, err := strconv.Atoi(portString)
	if err != nil {
		_ = m.engine.SetRoutes(m.routes)
		return fail(err)
	}
	var domains []string
	for _, route := range routes {
		domains = append(domains, route.Domains...)
	}
	if err := m.resolver.Apply(domains, port); err != nil {
		_ = m.engine.SetRoutes(m.routes)
		return fail(fmt.Errorf("configure local ingress DNS: %w", err))
	}
	m.routes = cloneRoutes(routes)
	return nil
}

func routesAddedOrChanged(previous, next []ingressproxy.Route) bool {
	byID := make(map[string]ingressproxy.Route, len(previous))
	for _, route := range previous {
		byID[route.ID] = route
	}
	for _, route := range next {
		if old, ok := byID[route.ID]; !ok || !reflect.DeepEqual(old, route) {
			return true
		}
	}
	return false
}

func cloneRoutes(routes []ingressproxy.Route) []ingressproxy.Route {
	result := append([]ingressproxy.Route(nil), routes...)
	for i := range result {
		result[i].Domains = append([]string(nil), result[i].Domains...)
	}
	return result
}

func (m *Manager) Close() error { return m.Apply(nil) }
