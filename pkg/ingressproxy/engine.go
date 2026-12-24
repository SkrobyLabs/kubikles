package ingressproxy

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"reflect"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

const (
	handshakeTimeout = 5 * time.Second
	dialTimeout      = 5 * time.Second
)

// Options defines local listeners. DNSAddress must use a numeric loopback IP.
// HTTPAddress and HTTPSAddress may be empty to disable that protocol. A zero
// port asks the OS to allocate one; DNS UDP and TCP share the allocated port.
type Options struct {
	DNSAddress   string
	HTTPAddress  string
	HTTPSAddress string
	// BackendAvailable is an optional concurrency-safe readiness check. A false
	// result refuses new forwarding traffic while preserving DNS ownership.
	// The callback must not block on network operations or privilege prompts.
	// This is not a port-ownership guarantee: a listener can close between the
	// check and the dial, or before its owner reports a readiness transition.
	BackendAvailable func(routeID, backend string) bool
}

type routeState struct {
	route       Route
	ctx         context.Context
	cancel      context.CancelFunc
	connections connectionSet
	transport   *http.Transport
	available   func(routeID, backend string) bool
}

var errBackendUnavailable = errors.New("ingress backend is not ready")

func newRouteState(route Route, available func(routeID, backend string) bool) *routeState {
	ctx, cancel := context.WithCancel(context.Background())
	state := &routeState{route: route, ctx: ctx, cancel: cancel, available: available}
	dialer := &net.Dialer{Timeout: dialTimeout, KeepAlive: 30 * time.Second}
	state.transport = &http.Transport{
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			if !state.backendAvailable(address) {
				return nil, errBackendUnavailable
			}
			conn, err := dialer.DialContext(ctx, network, address)
			if err != nil {
				return nil, err
			}
			tracked, ok := trackConnection(&state.connections, conn)
			if !ok {
				return nil, net.ErrClosed
			}
			return tracked, nil
		},
		MaxIdleConns:          32,
		MaxIdleConnsPerHost:   8,
		IdleConnTimeout:       60 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
	}
	return state
}

func (s *routeState) backendAvailable(backend string) bool {
	return s.available == nil || s.available(s.route.ID, backend)
}

func (s *routeState) close() {
	s.cancel()
	s.connections.close()
	s.transport.CloseIdleConnections()
}

type routeTable struct {
	states []*routeState
}

func (t *routeTable) lookup(host string) *routeState {
	for _, state := range t.states {
		for _, domain := range state.route.Domains {
			if matchesDomain(host, domain) {
				return state
			}
		}
	}
	return nil
}

// Engine owns listeners and an atomically replaced routing table. SetRoutes can
// be called before Start and while running. Close is final and idempotent.
type Engine struct {
	options     Options
	mu          sync.Mutex
	started     bool
	closed      bool
	table       atomic.Pointer[routeTable]
	dnsUDP      net.PacketConn
	dnsTCP      net.Listener
	httpTCP     net.Listener
	httpsTCP    net.Listener
	httpServer  *http.Server
	connections connectionSet
}

func New(options Options) *Engine {
	engine := &Engine{options: options}
	engine.table.Store(&routeTable{})
	return engine
}

// SetRoutes validates the complete replacement before changing live routing.
// Overlapping suffixes owned by different IDs are rejected deterministically.
// Removing or changing a route closes its active requests and TLS connections.
func (e *Engine) SetRoutes(routes []Route) error {
	normalized := make([]Route, len(routes))
	ids := make(map[string]bool, len(routes))
	for i, route := range routes {
		if route.ID == "" || ids[route.ID] {
			return fmt.Errorf("route ID %q is empty or duplicated", route.ID)
		}
		ids[route.ID] = true
		domains, err := NormalizeDomains(route.Domains)
		if err != nil {
			return fmt.Errorf("route %q: %w", route.ID, err)
		}
		if len(domains) == 0 {
			return fmt.Errorf("route %q has no DNS suffixes", route.ID)
		}
		if route.HTTPBackend == "" && route.HTTPSBackend == "" {
			return fmt.Errorf("route %q has no backend", route.ID)
		}
		if err := validateBackend(route.HTTPBackend); err != nil {
			return fmt.Errorf("route %q HTTP: %w", route.ID, err)
		}
		if err := validateBackend(route.HTTPSBackend); err != nil {
			return fmt.Errorf("route %q HTTPS: %w", route.ID, err)
		}
		route.Domains = domains
		normalized[i] = route
	}
	sort.Slice(normalized, func(i, j int) bool { return normalized[i].ID < normalized[j].ID })
	for i, a := range normalized {
		for _, b := range normalized[i+1:] {
			for _, da := range a.Domains {
				for _, db := range b.Domains {
					if DomainsOverlap(da, db) {
						return fmt.Errorf("route %q suffix %q overlaps route %q suffix %q", a.ID, da, b.ID, db)
					}
				}
			}
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return net.ErrClosed
	}
	old := make(map[string]*routeState)
	for _, state := range e.table.Load().states {
		old[state.route.ID] = state
	}
	next := &routeTable{states: make([]*routeState, 0, len(normalized))}
	for _, route := range normalized {
		state := old[route.ID]
		if state != nil && reflect.DeepEqual(state.route, route) {
			delete(old, route.ID)
		} else {
			state = newRouteState(route, e.options.BackendAvailable)
		}
		next.states = append(next.states, state)
	}
	e.table.Store(next)
	for _, state := range old {
		state.close()
	}
	return nil
}

func (e *Engine) Start() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return net.ErrClosed
	}
	if e.started {
		return nil
	}
	host, _, err := net.SplitHostPort(e.options.DNSAddress)
	if err != nil || net.ParseIP(host) == nil || !net.ParseIP(host).IsLoopback() {
		return fmt.Errorf("DNS address %q must use a numeric loopback IP and port", e.options.DNSAddress)
	}

	udp, tcp, err := listenDNSPair(e.options.DNSAddress, net.ListenPacket, net.Listen)
	if err != nil {
		return err
	}
	opened := []net.Listener{tcp}
	rollback := func() {
		_ = udp.Close()
		for _, listener := range opened {
			_ = listener.Close()
		}
	}
	listen := func(address string) (net.Listener, error) {
		listener, err := net.Listen("tcp", address)
		if err != nil {
			return nil, err
		}
		opened = append(opened, listener)
		return &localListener{Listener: listener, connections: &e.connections}, nil
	}
	var httpListener, httpsListener net.Listener
	if e.options.HTTPAddress != "" {
		httpListener, err = listen(e.options.HTTPAddress)
		if err != nil {
			rollback()
			return fmt.Errorf("listen for HTTP: %w", err)
		}
	}
	if e.options.HTTPSAddress != "" {
		httpsListener, err = listen(e.options.HTTPSAddress)
		if err != nil {
			rollback()
			return fmt.Errorf("listen for HTTPS: %w", err)
		}
	}
	e.dnsUDP = udp
	e.dnsTCP = &localListener{Listener: tcp, connections: &e.connections}
	e.httpTCP, e.httpsTCP = httpListener, httpsListener
	e.started = true
	go e.serveDNSUDP(udp)
	go e.serveDNSTCP(e.dnsTCP)
	if httpListener != nil {
		e.httpServer = &http.Server{
			Handler:           http.HandlerFunc(e.serveHTTP),
			ReadHeaderTimeout: handshakeTimeout,
			IdleTimeout:       60 * time.Second,
			MaxHeaderBytes:    64 << 10,
			ConnContext:       clientConnectionContext,
		}
		go func() { _ = e.httpServer.Serve(httpListener) }()
	}
	if httpsListener != nil {
		go e.serveTLS(httpsListener)
	}
	return nil
}

// DNSAddress returns the actual bound DNS address, or empty before Start.
func (e *Engine) DNSAddress() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.dnsUDP == nil {
		return ""
	}
	return e.dnsUDP.LocalAddr().String()
}

func (e *Engine) Close() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return nil
	}
	e.closed = true
	var errs []error
	closeOne := func(err error) {
		if err != nil && !errors.Is(err, net.ErrClosed) {
			errs = append(errs, err)
		}
	}
	if e.dnsUDP != nil {
		closeOne(e.dnsUDP.Close())
	}
	for _, listener := range []net.Listener{e.dnsTCP, e.httpTCP, e.httpsTCP} {
		if listener != nil {
			closeOne(listener.Close())
		}
	}
	if e.httpServer != nil {
		closeOne(e.httpServer.Close())
	}
	old := e.table.Swap(&routeTable{})
	for _, state := range old.states {
		state.close()
	}
	e.connections.close()
	return errors.Join(errs...)
}
