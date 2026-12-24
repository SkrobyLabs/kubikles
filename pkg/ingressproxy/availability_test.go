package ingressproxy

import (
	"crypto/tls"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

func startGatedEngine(t *testing.T, routes []Route, available func(string, string) bool) *Engine {
	t.Helper()
	engine := New(Options{
		DNSAddress: "127.0.0.1:0", HTTPAddress: "127.0.0.1:0", HTTPSAddress: "127.0.0.1:0",
		BackendAvailable: available,
	})
	if err := engine.SetRoutes(routes); err != nil {
		t.Fatal(err)
	}
	if err := engine.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := engine.Close(); err != nil {
			t.Error(err)
		}
	})
	return engine
}

func serveHTTPAt(t *testing.T, address string, handler http.Handler) func() {
	t.Helper()
	listener, err := net.Listen("tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: handler, ReadHeaderTimeout: time.Second}
	go func() { _ = server.Serve(listener) }()
	closeServer := func() { _ = server.Close() }
	t.Cleanup(closeServer)
	return closeServer
}

func TestBackendAvailabilityBlocksReusedHTTPPortAndPreservesDNS(t *testing.T) {
	a := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("cluster-a"))
	}))
	defer a.Close()
	b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("cluster-b"))
	}))
	defer b.Close()
	aAddress, bAddress := a.Listener.Addr().String(), b.Listener.Addr().String()
	var ready atomic.Bool
	ready.Store(true)
	engine := startGatedEngine(t, testRoutes(aAddress, bAddress), func(id, backend string) bool {
		switch id {
		case "a":
			return backend == aAddress && ready.Load()
		case "b":
			return backend == bAddress
		default:
			return false
		}
	})
	proxyAddress := engine.httpTCP.Addr().String()
	if status, body := httpGet(t, proxyAddress, "new.a.example.test"); status != http.StatusOK || body != "cluster-a" {
		t.Fatalf("ready backend: %d %q", status, body)
	}

	// The child becomes unavailable, releases its port, and an unrelated local
	// service takes that exact address. Published DNS/routes are left unchanged.
	ready.Store(false)
	a.Close()
	var unexpectedRequests atomic.Int32
	closeImpostor := serveHTTPAt(t, aAddress, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		unexpectedRequests.Add(1)
		_, _ = w.Write([]byte("unrelated-local-service"))
	}))
	if status, _ := httpGet(t, proxyAddress, "new.a.example.test"); status != http.StatusServiceUnavailable {
		t.Fatalf("unready backend returned %d, want 503", status)
	}
	if got := unexpectedRequests.Load(); got != 0 {
		t.Fatalf("unrelated replacement service received %d ingress requests", got)
	}
	reply := dnsQuery(t, engine.DNSAddress(), "udp", "new.a.example.test.", dnsmessage.TypeA)
	if reply.RCode != dnsmessage.RCodeSuccess || len(reply.Answers) != 1 {
		t.Fatalf("readiness changed DNS ownership: %+v", reply)
	}
	if status, body := httpGet(t, proxyAddress, "new.b.example.test"); status != http.StatusOK || body != "cluster-b" {
		t.Fatalf("other route was interrupted: %d %q", status, body)
	}

	closeImpostor()
	serveHTTPAt(t, aAddress, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("cluster-a-reconnected"))
	}))
	ready.Store(true)
	if status, body := httpGet(t, proxyAddress, "new.a.example.test"); status != http.StatusOK || body != "cluster-a-reconnected" {
		t.Fatalf("re-enabled backend: %d %q", status, body)
	}
}

func TestBackendAvailabilityRecheckedImmediatelyBeforeHTTPDial(t *testing.T) {
	var requests atomic.Int32
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer backend.Close()
	var checks atomic.Int32
	engine := startGatedEngine(t, []Route{{
		ID: "a", Domains: []string{"a.example.test"}, HTTPBackend: backend.Listener.Addr().String(),
	}}, func(string, string) bool {
		// Ready when the request enters the proxy, unavailable by the time
		// its transport asks to establish a backend connection.
		return checks.Add(1) == 1
	})
	status, _ := httpGet(t, engine.httpTCP.Addr().String(), "a.example.test")
	if status != http.StatusServiceUnavailable {
		t.Fatalf("backend became unavailable before dial: got %d, want 503", status)
	}
	if checks.Load() < 2 || requests.Load() != 0 {
		t.Fatalf("dial readiness guard was bypassed: checks=%d backend requests=%d", checks.Load(), requests.Load())
	}
}

func TestBackendAvailabilityPreventsTLSBackendContact(t *testing.T) {
	var connections atomic.Int32
	backend := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	backend.Config.ConnState = func(_ net.Conn, state http.ConnState) {
		if state == http.StateNew {
			connections.Add(1)
		}
	}
	cert := backendCertificate(t, "new.a.example.test")
	backend.TLS = &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
	backend.StartTLS()
	defer backend.Close()
	address := backend.Listener.Addr().String()
	var ready atomic.Bool
	ready.Store(true)
	engine := startGatedEngine(t, []Route{{
		ID: "a", Domains: []string{"a.example.test"}, HTTPSBackend: address,
	}}, func(id, target string) bool {
		return id == "a" && target == address && ready.Load()
	})
	proxyAddress := engine.httpsTCP.Addr().String()
	first := tlsConnect(t, proxyAddress, "new.a.example.test", cert)
	_ = first.Close()
	if got := connections.Load(); got != 1 {
		t.Fatalf("ready TLS backend accepted %d connections, want 1", got)
	}

	ready.Store(false)
	blocked, err := tls.DialWithDialer(&net.Dialer{Timeout: time.Second}, "tcp", proxyAddress, clientTLS("new.a.example.test", cert))
	if err == nil {
		_ = blocked.Close()
		t.Fatal("TLS handshake succeeded against an unavailable backend")
	}
	if got := connections.Load(); got != 1 {
		t.Fatalf("unavailable TLS backend was contacted: total connections=%d", got)
	}
	reply := dnsQuery(t, engine.DNSAddress(), "tcp", "new.a.example.test.", dnsmessage.TypeA)
	if len(reply.Answers) != 1 {
		t.Fatal("TLS readiness removed DNS ownership")
	}

	ready.Store(true)
	reconnected := tlsConnect(t, proxyAddress, "new.a.example.test", cert)
	_ = reconnected.Close()
	if got := connections.Load(); got != 2 {
		t.Fatalf("re-enabled TLS backend accepted %d connections, want 2", got)
	}
}
