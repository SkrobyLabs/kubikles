package ingressproxy

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

func startEngine(t *testing.T, routes []Route) *Engine {
	t.Helper()
	engine := New(Options{
		DNSAddress: "127.0.0.1:0", HTTPAddress: "127.0.0.1:0", HTTPSAddress: "127.0.0.1:0",
	})
	if err := engine.SetRoutes(routes); err != nil {
		t.Fatal(err)
	}
	if err := engine.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := engine.Close(); err != nil {
			t.Errorf("close: %v", err)
		}
	})
	return engine
}

func testRoutes(a, b string) []Route {
	return []Route{
		{ID: "a", Domains: []string{"a.example.test"}, HTTPBackend: a, HTTPSBackend: a},
		{ID: "b", Domains: []string{"b.example.test"}, HTTPBackend: b, HTTPSBackend: b},
	}
}

func TestNormalizeDomainsAndConflicts(t *testing.T) {
	got, err := NormalizeDomains([]string{"*.Dev.Example.com.", "dev.example.com", "b.example.com"})
	if err != nil || strings.Join(got, ",") != "b.example.com,dev.example.com" {
		t.Fatalf("normalized domains: %v, %v", got, err)
	}
	for _, bad := range []string{"", ".", "com", "co.uk", "*.github.io", "localhost", "127.0.0.1", "foo..example.com", "-a.example.com", "a-.example.com", "a/b.example.com", "a;bad.example.com", "a_1.example.com", "*.*.example.com"} {
		if _, err := NormalizeDomains([]string{bad}); err == nil {
			t.Errorf("accepted invalid domain %q", bad)
		}
	}
	if !DomainsOverlap("*.example.com", "a.example.com.") || DomainsOverlap("a.example.com", "ba.example.com") {
		t.Fatal("suffix overlap ignores DNS label boundaries")
	}
	engine := New(Options{})
	t.Cleanup(func() { _ = engine.Close() })
	original := []Route{{ID: "original", Domains: []string{"example.com"}, HTTPBackend: "127.0.0.1:1234"}}
	if err := engine.SetRoutes(original); err != nil {
		t.Fatal(err)
	}
	err = engine.SetRoutes([]Route{
		{ID: "z", Domains: []string{"dev.example.com"}, HTTPBackend: "127.0.0.1:1234"},
		{ID: "a", Domains: []string{"example.com"}, HTTPBackend: "127.0.0.1:1234"},
	})
	if err == nil || !strings.Contains(err.Error(), `route "a"`) {
		t.Fatalf("overlap was not rejected deterministically: %v", err)
	}
	if route := engine.table.Load().lookup("app.example.com"); route == nil || route.route.ID != "original" {
		t.Fatal("rejected replacement changed live routes")
	}
	for _, backend := range []string{"localhost:1234", "192.0.2.1:1234", "127.0.0.1:0", "127.0.0.1:70000", "127.0.0.1:http", "127.0.0.1:999999999999999999999"} {
		if err := engine.SetRoutes([]Route{{ID: "bad", Domains: []string{"example.com"}, HTTPBackend: backend}}); err == nil {
			t.Errorf("accepted unsafe backend %q", backend)
		}
	}
	if err := engine.SetRoutes([]Route{
		{ID: "one", Domains: []string{"example.com", "nested.example.com"}, HTTPBackend: "[::1]:1234"},
	}); err != nil {
		t.Fatalf("overlapping suffixes with one owner should be valid: %v", err)
	}
}

func dnsQuery(t *testing.T, address, network, host string, qtype dnsmessage.Type) dnsmessage.Message {
	t.Helper()
	name, err := dnsmessage.NewName(host)
	if err != nil {
		t.Fatal(err)
	}
	query := dnsmessage.Message{
		Header:    dnsmessage.Header{ID: 42, RecursionDesired: true},
		Questions: []dnsmessage.Question{{Name: name, Type: qtype, Class: dnsmessage.ClassINET}},
	}
	data, err := query.Pack()
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.DialTimeout(network, address, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
	if network == "tcp" {
		header := make([]byte, 2)
		size := len(data)
		if size > math.MaxUint16 {
			t.Fatal("oversized DNS query")
		}
		binary.BigEndian.PutUint16(header, uint16(size))
		if err := writeAll(conn, append(header, data...)); err != nil {
			t.Fatal(err)
		}
		if _, err := io.ReadFull(conn, header); err != nil {
			t.Fatal(err)
		}
		data = make([]byte, binary.BigEndian.Uint16(header))
		if _, err := io.ReadFull(conn, data); err != nil {
			t.Fatal(err)
		}
	} else {
		if _, err := conn.Write(data); err != nil {
			t.Fatal(err)
		}
		buffer := make([]byte, 2048)
		n, err := conn.Read(buffer)
		if err != nil {
			t.Fatal(err)
		}
		data = buffer[:n]
	}
	var reply dnsmessage.Message
	if err := reply.Unpack(data); err != nil {
		t.Fatal(err)
	}
	if reply.ID != 42 || !reply.Response || !reply.Authoritative || reply.RecursionAvailable {
		t.Fatalf("unexpected DNS response header: %+v", reply.Header)
	}
	return reply
}

func TestDNSUDPAndTCPAndRouteRemoval(t *testing.T) {
	routes := testRoutes("127.0.0.1:1234", "127.0.0.1:1235")
	engine := startEngine(t, routes)
	for _, network := range []string{"udp", "tcp"} {
		t.Run(network, func(t *testing.T) {
			for _, host := range []string{"a.example.test.", "new.app.a.example.test.", "NEW.b.example.test."} {
				reply := dnsQuery(t, engine.DNSAddress(), network, host, dnsmessage.TypeA)
				if reply.RCode != dnsmessage.RCodeSuccess || len(reply.Answers) != 1 {
					t.Fatalf("%s: %v", host, reply)
				}
				if answer, ok := reply.Answers[0].Body.(*dnsmessage.AResource); !ok || answer.A != [4]byte{127, 0, 0, 1} || reply.Answers[0].Header.TTL > 30 {
					t.Fatalf("bad loopback answer: %+v", reply.Answers[0])
				}
			}
			for _, qtype := range []dnsmessage.Type{dnsmessage.TypeAAAA, dnsmessage.TypeTXT, dnsmessage.TypeMX} {
				reply := dnsQuery(t, engine.DNSAddress(), network, "a.example.test.", qtype)
				if reply.RCode != dnsmessage.RCodeSuccess || len(reply.Answers) != 0 {
					t.Fatalf("expected NODATA for %v, got %+v", qtype, reply)
				}
			}
			reply := dnsQuery(t, engine.DNSAddress(), network, "unrelated.example.test.", dnsmessage.TypeA)
			if reply.RCode != dnsmessage.RCodeRefused || len(reply.Answers) != 0 {
				t.Fatalf("unknown suffix: %+v", reply)
			}
		})
	}
	if err := engine.SetRoutes(routes[1:]); err != nil {
		t.Fatal(err)
	}
	if reply := dnsQuery(t, engine.DNSAddress(), "udp", "a.example.test.", dnsmessage.TypeA); reply.RCode != dnsmessage.RCodeRefused {
		t.Fatal("removed route still resolves")
	}
	if reply := dnsQuery(t, engine.DNSAddress(), "tcp", "b.example.test.", dnsmessage.TypeA); len(reply.Answers) != 1 {
		t.Fatal("other route was interrupted")
	}
}

func httpGet(t *testing.T, address, host string) (int, string) {
	t.Helper()
	transport := &http.Transport{}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 2 * time.Second}
	request, err := http.NewRequest(http.MethodGet, "http://"+address+"/path?q=1", nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Host = host
	response, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return response.StatusCode, string(body)
}

func TestHTTPHostRoutingAndPreservation(t *testing.T) {
	backend := func(id string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = fmt.Fprintf(w, "%s %s %s", id, r.Host, r.URL.RequestURI())
		}))
	}
	a, b := backend("a"), backend("b")
	defer a.Close()
	defer b.Close()
	routes := testRoutes(a.Listener.Addr().String(), b.Listener.Addr().String())
	engine := startEngine(t, routes)
	address := engine.httpTCP.Addr().String()
	for _, tc := range []struct{ host, want string }{
		{"New.a.example.test:8080", "a New.a.example.test:8080 /path?q=1"},
		{"deep.new.b.example.test", "b deep.new.b.example.test /path?q=1"},
	} {
		code, body := httpGet(t, address, tc.host)
		if code != http.StatusOK || body != tc.want {
			t.Fatalf("%s -> %d %q", tc.host, code, body)
		}
	}
	if code, _ := httpGet(t, address, "unknown.example.test"); code != http.StatusNotFound {
		t.Fatalf("unknown host status: %d", code)
	}
	if err := engine.SetRoutes(routes[1:]); err != nil {
		t.Fatal(err)
	}
	if code, _ := httpGet(t, address, "a.example.test"); code != http.StatusNotFound {
		t.Fatal("removed HTTP route still answers")
	}
	if code, body := httpGet(t, address, "b.example.test"); code != http.StatusOK || !strings.HasPrefix(body, "b ") {
		t.Fatal("other HTTP route was interrupted")
	}
}

func backendCertificate(t *testing.T, hostname string) tls.Certificate {
	t.Helper()
	// Different certificates identify the selected backend and prove that the
	// proxy leaves its TLS handshake unchanged.
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		DNSNames:     []string{hostname},
		IPAddresses:  []net.IP{net.IPv4(127, 0, 0, 1)},
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, publicKey, privateKey)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: privateKey, Leaf: leaf}
}

func startTLSEcho(t *testing.T, hostname string) (string, tls.Certificate) {
	t.Helper()
	certificate := backendCertificate(t, hostname)
	listener, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS12})
	if err != nil {
		t.Fatal(err)
	}
	var conns connectionSet
	t.Cleanup(func() {
		_ = listener.Close()
		conns.close()
	})
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			if !conns.add(conn) {
				_ = conn.Close()
				return
			}
			go func() {
				defer conns.remove(conn)
				defer conn.Close()
				_, _ = io.Copy(conn, conn)
			}()
		}
	}()
	return listener.Addr().String(), certificate
}

func clientTLS(hostname string, cert tls.Certificate) *tls.Config {
	roots := x509.NewCertPool()
	roots.AddCert(cert.Leaf)
	return &tls.Config{ServerName: hostname, RootCAs: roots, MinVersion: tls.VersionTLS12}
}

func tlsConnect(t *testing.T, address, hostname string, cert tls.Certificate) *tls.Conn {
	t.Helper()
	conn, err := tls.DialWithDialer(&net.Dialer{Timeout: 2 * time.Second}, "tcp", address, clientTLS(hostname, cert))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func assertEcho(t *testing.T, conn net.Conn, message string) {
	t.Helper()
	_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
	if err := writeAll(conn, []byte(message)); err != nil {
		t.Fatal(err)
	}
	got := make([]byte, len(message))
	if _, err := io.ReadFull(conn, got); err != nil {
		t.Fatal(err)
	}
	if string(got) != message {
		t.Fatalf("echo %q, want %q", got, message)
	}
	_ = conn.SetDeadline(time.Time{})
}

func TestTLSPassthroughAndRemovingOneActiveRoute(t *testing.T) {
	a, cert := startTLSEcho(t, "new.deep.a.example.test")
	b, certB := startTLSEcho(t, "new.b.example.test")
	routes := testRoutes(a, b)
	engine := startEngine(t, routes)
	address := engine.httpsTCP.Addr().String()
	clientA := tlsConnect(t, address, "new.deep.a.example.test", cert)
	clientB := tlsConnect(t, address, "new.b.example.test", certB)
	if !bytes.Equal(clientA.ConnectionState().PeerCertificates[0].Raw, cert.Certificate[0]) {
		t.Fatal("proxy replaced the backend TLS certificate")
	}
	if !bytes.Equal(clientB.ConnectionState().PeerCertificates[0].Raw, certB.Certificate[0]) {
		t.Fatal("cluster B was routed to the wrong TLS backend")
	}
	assertEcho(t, clientA, "cluster-a")
	assertEcho(t, clientB, "cluster-b")
	if err := engine.SetRoutes(routes[1:]); err != nil {
		t.Fatal(err)
	}
	_ = clientA.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := clientA.Read(make([]byte, 1)); err == nil {
		t.Fatal("removed route kept TLS connection open")
	} else if timeout, ok := err.(net.Error); ok && timeout.Timeout() {
		t.Fatal("removed route did not actively close TLS connection")
	}
	assertEcho(t, clientB, "still-running")
	if err := engine.Close(); err != nil {
		t.Fatal(err)
	}
	_ = clientB.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := clientB.Read(make([]byte, 1)); err == nil {
		t.Fatal("engine shutdown left TLS connection open")
	} else if timeout, ok := err.(net.Error); ok && timeout.Timeout() {
		t.Fatal("engine shutdown did not actively close connection")
	}
}

func TestTLSRefusesUnknownNoSNIAndMalformed(t *testing.T) {
	// Trust both the unknown name and loopback IP so certificate errors
	// cannot disguise a proxy that accidentally accepts either connection.
	backend, cert := startTLSEcho(t, "unknown.example.test")
	engine := startEngine(t, []Route{{ID: "a", Domains: []string{"a.example.test"}, HTTPSBackend: backend}})
	address := engine.httpsTCP.Addr().String()
	for _, hostname := range []string{"unknown.example.test", ""} {
		conn, err := tls.DialWithDialer(&net.Dialer{Timeout: time.Second}, "tcp", address, clientTLS(hostname, cert))
		if err == nil {
			_ = conn.Close()
			t.Fatalf("TLS accepted %q", hostname)
		}
	}
	conn, err := net.DialTimeout("tcp", address, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(time.Second))
	_, _ = conn.Write([]byte("GET / HTTP/1.1\r\nHost: a.example.test\r\n\r\n"))
	if _, err := conn.Read(make([]byte, 1)); err == nil {
		t.Fatal("non-TLS bytes were accepted")
	} else if timeout, ok := err.(net.Error); ok && timeout.Timeout() {
		t.Fatal("malformed connection was not promptly closed")
	}
}

func TestHTTPWebSocketUpgradeAndRemoval(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, buffer, err := w.(http.Hijacker).Hijack()
		if err != nil {
			return
		}
		defer conn.Close()
		_, _ = buffer.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
		_ = buffer.Flush()
		_, _ = io.Copy(conn, buffer)
	}))
	defer backend.Close()
	engine := startEngine(t, []Route{{ID: "a", Domains: []string{"a.example.test"}, HTTPBackend: backend.Listener.Addr().String()}})
	conn, err := net.DialTimeout("tcp", engine.httpTCP.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
	_, _ = io.WriteString(conn, "GET /socket HTTP/1.1\r\nHost: ws.a.example.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
	buffer := bufio.NewReader(conn)
	request, _ := http.NewRequest(http.MethodGet, "http://ws.a.example.test/socket", nil)
	response, err := http.ReadResponse(buffer, request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("upgrade failed: %v, %v", response, err)
	}
	// A WebSocket text frame with a masking key; opaque upgraded traffic must
	// be preserved byte-for-byte, including arbitrary non-HTTP bytes.
	frame := []byte{0x81, 0x82, 1, 2, 3, 4, 'h' ^ 1, 'i' ^ 2}
	if err := writeAll(conn, frame); err != nil {
		t.Fatal(err)
	}
	got := make([]byte, len(frame))
	if _, err := io.ReadFull(buffer, got); err != nil || !bytes.Equal(got, frame) {
		t.Fatalf("upgraded stream was changed: %x, %v", got, err)
	}
	if err := engine.SetRoutes(nil); err != nil {
		t.Fatal(err)
	}
	if _, err := buffer.ReadByte(); err == nil {
		t.Fatal("removed route kept upgraded connection open")
	} else if timeout, ok := err.(net.Error); ok && timeout.Timeout() {
		t.Fatal("upgraded connection was not actively closed")
	}
}

type scriptedListener struct {
	mu    sync.Mutex
	conns []net.Conn
}

func (l *scriptedListener) Accept() (net.Conn, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.conns) == 0 {
		return nil, net.ErrClosed
	}
	conn := l.conns[0]
	l.conns = l.conns[1:]
	return conn, nil
}
func (l *scriptedListener) Close() error   { return nil }
func (l *scriptedListener) Addr() net.Addr { return &net.TCPAddr{IP: net.IPv4zero} }

type addressedConn struct {
	net.Conn
	peer   net.Addr
	reads  int
	closed bool
}

func (c *addressedConn) RemoteAddr() net.Addr { return c.peer }
func (c *addressedConn) Read(p []byte) (int, error) {
	c.reads++
	return c.Conn.Read(p)
}
func (c *addressedConn) Close() error {
	c.closed = true
	return c.Conn.Close()
}

func TestLoopbackFilterRejectsBeforeReading(t *testing.T) {
	remote, peer := net.Pipe()
	defer peer.Close()
	local, localPeer := net.Pipe()
	defer localPeer.Close()
	bad := &addressedConn{Conn: remote, peer: &net.TCPAddr{IP: net.ParseIP("192.0.2.1"), Port: 1234}}
	good := &addressedConn{Conn: local, peer: &net.TCPAddr{IP: net.ParseIP("127.0.0.1"), Port: 1234}}
	listener := &localListener{
		Listener:    &scriptedListener{conns: []net.Conn{bad, good}},
		connections: &connectionSet{},
	}
	accepted, err := listener.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer accepted.Close()
	if !bad.closed || bad.reads != 0 || accepted.RemoteAddr() != good.peer {
		t.Fatalf("untrusted peer was parsed or accepted: closed=%v reads=%d", bad.closed, bad.reads)
	}
	for _, tc := range []struct {
		ip   string
		want bool
	}{{"127.0.0.1", true}, {"127.0.0.2", true}, {"::1", true}, {"::ffff:127.0.0.1", true}, {"192.0.2.1", false}, {"2001:db8::1", false}} {
		if got := isLoopbackPeer(&net.TCPAddr{IP: net.ParseIP(tc.ip)}); got != tc.want {
			t.Errorf("loopback(%s) = %v", tc.ip, got)
		}
	}
}

func TestConcurrentRouteUpdatesAndShutdown(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("ok"))
	}))
	defer backend.Close()
	routes := testRoutes(backend.Listener.Addr().String(), backend.Listener.Addr().String())
	engine := startEngine(t, routes)
	address := engine.httpTCP.Addr().String()
	var wg sync.WaitGroup
	for i := 0; i < 3; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			transport := &http.Transport{}
			defer transport.CloseIdleConnections()
			client := &http.Client{Transport: transport, Timeout: 2 * time.Second}
			for j := 0; j < 12; j++ {
				request, _ := http.NewRequest(http.MethodGet, "http://"+address, nil)
				request.Host = "new.b.example.test"
				response, err := client.Do(request)
				if err != nil {
					t.Error(err)
					return
				}
				_, _ = io.Copy(io.Discard, response.Body)
				_ = response.Body.Close()
				if response.StatusCode != http.StatusOK {
					t.Errorf("unmodified route returned %d", response.StatusCode)
				}
			}
		}()
	}
	for i := 0; i < 12; i++ {
		if err := engine.SetRoutes(routes[1:]); err != nil {
			t.Fatal(err)
		}
		if err := engine.SetRoutes(routes); err != nil {
			t.Fatal(err)
		}
	}
	wg.Wait()
	if err := engine.Close(); err != nil {
		t.Fatal(err)
	}
	if err := engine.SetRoutes(routes); !errors.Is(err, net.ErrClosed) {
		t.Fatalf("SetRoutes after Close: %v", err)
	}
	if err := engine.Start(); !errors.Is(err, net.ErrClosed) {
		t.Fatalf("Start after Close: %v", err)
	}
}

func TestStartRejectsNonlocalDNSAndRollsBack(t *testing.T) {
	bad := New(Options{DNSAddress: "0.0.0.0:0"})
	if err := bad.Start(); err == nil {
		_ = bad.Close()
		t.Fatal("accepted nonlocal DNS listener")
	}
	occupied, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer occupied.Close()
	engine := New(Options{DNSAddress: "127.0.0.1:0", HTTPAddress: occupied.Addr().String()})
	if err := engine.Start(); err == nil {
		_ = engine.Close()
		t.Fatal("expected occupied HTTP bind error")
	}
	if engine.DNSAddress() != "" || engine.started {
		t.Fatal("failed Start published partial listeners")
	}
	engine.options.HTTPAddress = ""
	if err := engine.Start(); err != nil {
		t.Fatalf("retry after failed start: %v", err)
	}
	if err := engine.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestHTTPRouteCancellationInterruptsWaitingBackend(t *testing.T) {
	started := make(chan struct{})
	cancelled := make(chan struct{})
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		close(started)
		<-request.Context().Done()
		close(cancelled)
	}))
	defer backend.Close()
	engine := startEngine(t, []Route{{ID: "a", Domains: []string{"a.example.test"}, HTTPBackend: backend.Listener.Addr().String()}})
	request, _ := http.NewRequest(http.MethodGet, "http://"+engine.httpTCP.Addr().String(), nil)
	request.Host = "a.example.test"
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		response, err := http.DefaultClient.Do(request.WithContext(ctx))
		if err == nil {
			_ = response.Body.Close()
		}
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("backend did not receive request")
	}
	if err := engine.SetRoutes(nil); err != nil {
		t.Fatal(err)
	}
	select {
	case <-cancelled:
	case <-ctx.Done():
		t.Fatal("route removal did not cancel backend request")
	}
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("route removal left HTTP request hanging")
	}
}
