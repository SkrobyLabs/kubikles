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
	"runtime"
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

// PreflightError means a new forward failed before DNS could change. The
// caller can release its tunnels without asking for another DNS transaction.
type PreflightError struct{ Err error }

func (e *PreflightError) Error() string { return e.Err.Error() }
func (e *PreflightError) Unwrap() error { return e.Err }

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
	options := listenerOptions(runtime.GOOS)
	options.BackendAvailable = backendAvailable
	return &Manager{
		resolver:  newPlatformResolver(),
		newRouter: func() router { return ingressproxy.New(options) },
	}
}

func listenerOptions(platform string) ingressproxy.Options {
	if platform == "windows" {
		// NRPT accepts DNS server addresses, without a custom port.
		return ingressproxy.Options{
			DNSAddress: "127.0.0.1:53", HTTPAddress: "127.0.0.1:80", HTTPSAddress: "127.0.0.1:443",
		}
	}
	// macOS permits unprivileged low-port binds on wildcard addresses.
	// The engine rejects non-loopback peers before parsing HTTP or TLS.
	return ingressproxy.Options{DNSAddress: "127.0.0.1:0", HTTPAddress: ":80", HTTPSAddress: ":443"}
}

func (m *Manager) Apply(routes []ingressproxy.Route) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.applyLocked(routes)
}

func (m *Manager) applyLocked(routes []ingressproxy.Route) error {
	newReservation := !m.acquired
	if newReservation {
		if err := m.resolver.Acquire(); err != nil {
			return &PreflightError{err}
		}
		m.acquired = true
	}
	if len(routes) == 0 {
		// Include stale owned resolver files from an earlier crashed process.
		if err := m.resolver.Apply(nil, 0); err != nil {
			// Cancelling an idle Reset must not reserve DNS until exit or prompt
			// again on quit. Keep the reservation for any live or partial setup.
			var preflight *PreflightError
			if newReservation && errors.As(err, &preflight) {
				err = errors.Join(err, m.resolver.Release())
				m.acquired = false
			}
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
			return &PreflightError{fmt.Errorf("start local ingress listeners: %w", err)}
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
			return fail(&PreflightError{fmt.Errorf("verify local ingress listeners: %w", err)})
		}
	}
	if err := m.engine.SetRoutes(routes); err != nil {
		return fail(&PreflightError{err})
	}
	_, portString, err := net.SplitHostPort(m.engine.DNSAddress())
	if err != nil {
		_ = m.engine.SetRoutes(m.routes)
		return fail(&PreflightError{err})
	}
	port, err := strconv.Atoi(portString)
	if err != nil {
		_ = m.engine.SetRoutes(m.routes)
		return fail(&PreflightError{err})
	}
	var domains []string
	for _, route := range routes {
		domains = append(domains, route.Domains...)
	}
	if err := m.resolver.Apply(domains, port); err != nil {
		_ = m.engine.SetRoutes(m.routes)
		// A partial transaction may already point Windows DNS at port 53.
		// Keep the loopback sockets and process reservation until cleanup.
		if errors.Is(err, errNRPTRollback) {
			return err
		}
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

func (m *Manager) Close() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	// Don't launch PowerShell or ask for administrator approval just because
	// someone quit the desktop app. Start and Reset still reconcile stale rules.
	if runtime.GOOS == "windows" && !m.acquired && m.engine == nil {
		return nil
	}
	return m.applyLocked(nil)
}
