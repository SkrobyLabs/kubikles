package ingressproxy

import (
	"context"
	"errors"
	"io"
	"net"
	"testing"
	"time"
)

func TestCheckLocalListenersReachOwnLoopback(t *testing.T) {
	for _, test := range []struct {
		name, http, https string
	}{
		{"IPv4 listeners", "127.0.0.1:0", "127.0.0.1:0"},
		{"wildcard listeners", ":0", ":0"},
		{"HTTP only", "127.0.0.1:0", ""},
		{"HTTPS only", "", "127.0.0.1:0"},
	} {
		t.Run(test.name, func(t *testing.T) {
			engine := New(Options{DNSAddress: "127.0.0.1:0", HTTPAddress: test.http, HTTPSAddress: test.https})
			if err := engine.Start(); err != nil {
				t.Fatal(err)
			}
			defer engine.Close()
			if err := engine.CheckLocalListeners(context.Background()); err != nil {
				t.Fatalf("owned listeners were not reachable: %v", err)
			}
		})
	}
}

func TestCheckLocalListenersCancelledAndClosed(t *testing.T) {
	engine := startEngine(t, nil)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := engine.CheckLocalListeners(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled check returned %v", err)
	}
	if err := engine.Close(); err != nil {
		t.Fatal(err)
	}
	if err := engine.CheckLocalListeners(context.Background()); !errors.Is(err, net.ErrClosed) {
		t.Fatalf("closed engine check returned %v", err)
	}
}

func TestCheckLocalListenerRefused(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	target := listener.Addr().(*net.TCPAddr)
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	engine := New(Options{})
	dialer := &net.Dialer{}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := engine.checkLocalListener(ctx, target, dialer.DialContext); err == nil {
		t.Fatal("refused local listener passed validation")
	}
}

// A real redirect retains the original destination in the client's socket
// address. Model that while connecting to a different, live TCP acceptor.
type redirectedProbeConn struct {
	net.Conn
	target net.Addr
}

func (c redirectedProbeConn) RemoteAddr() net.Addr { return c.target }

func TestCheckLocalListenerRejectsUnrelatedOpenPortWithoutSendingData(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	readResult := make(chan error, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			readResult <- err
			return
		}
		defer conn.Close()
		_ = conn.SetReadDeadline(time.Now().Add(time.Second))
		var data [1]byte
		n, err := conn.Read(data[:])
		if n != 0 {
			readResult <- errors.New("probe sent application data")
			return
		}
		readResult <- err
	}()
	engine := New(Options{})
	target := &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 443}
	dialer := &net.Dialer{}
	dial := func(ctx context.Context, network, _ string) (net.Conn, error) {
		conn, err := dialer.DialContext(ctx, network, listener.Addr().String())
		if err != nil {
			return nil, err
		}
		return redirectedProbeConn{Conn: conn, target: target}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := engine.checkLocalListener(ctx, target, dial); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("unrelated accepting listener passed ownership validation: %v", err)
	}
	if err := <-readResult; !errors.Is(err, io.EOF) {
		t.Fatalf("probe did not close without application data: %v", err)
	}
}

func TestCheckLocalListenerRejectsDifferentOwnedListener(t *testing.T) {
	engine := startEngine(t, nil)
	target := &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: engine.httpsTCP.Addr().(*net.TCPAddr).Port}
	dialer := &net.Dialer{}
	dial := func(ctx context.Context, network, _ string) (net.Conn, error) {
		conn, err := dialer.DialContext(ctx, network, engine.httpTCP.Addr().String())
		if err != nil {
			return nil, err
		}
		return redirectedProbeConn{Conn: conn, target: target}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := engine.checkLocalListener(ctx, target, dial); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("connection accepted on the wrong owned port passed validation: %v", err)
	}
}

func TestCheckLocalListenerCloseInterruptsOwnershipWait(t *testing.T) {
	engine := New(Options{})
	client, server := net.Pipe()
	defer server.Close()
	target := &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 443}
	dialled := make(chan struct{})
	dial := func(context.Context, string, string) (net.Conn, error) {
		close(dialled)
		return probeEndpointsConn{
			Conn: client, local: &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 30000}, remote: target,
		}, nil
	}
	done := make(chan error, 1)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	go func() { done <- engine.checkLocalListener(ctx, target, dial) }()
	<-dialled
	if err := engine.Close(); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, net.ErrClosed) {
		t.Fatalf("closing engine did not stop pending ownership check: %v", err)
	}
}

type probeEndpointsConn struct {
	net.Conn
	local, remote net.Addr
}

func (c probeEndpointsConn) LocalAddr() net.Addr  { return c.local }
func (c probeEndpointsConn) RemoteAddr() net.Addr { return c.remote }

func TestAcceptedPeerOwnershipUsesBothNormalizedEndpoints(t *testing.T) {
	set := &connectionSet{}
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	local := &net.TCPAddr{IP: net.ParseIP("127.0.0.1"), Port: 30000}
	remote := &net.TCPAddr{IP: net.ParseIP("127.0.0.1"), Port: 443}
	set.add(probeEndpointsConn{
		Conn:   server,
		local:  &net.TCPAddr{IP: net.ParseIP("::ffff:127.0.0.1"), Port: 443},
		remote: &net.TCPAddr{IP: net.ParseIP("::ffff:127.0.0.1"), Port: 30000},
	})
	if owned, _ := set.ownsPeer(local, remote); !owned {
		t.Fatal("IPv4-mapped accepted endpoint did not match IPv4 probe")
	}
	for _, test := range []struct {
		name          string
		local, remote *net.TCPAddr
	}{
		{"different source port", &net.TCPAddr{IP: local.IP, Port: 30001}, remote},
		{"different source IP", &net.TCPAddr{IP: net.ParseIP("127.0.0.2"), Port: local.Port}, remote},
		{"different listener port", local, &net.TCPAddr{IP: remote.IP, Port: 80}},
		{"different listener IP", local, &net.TCPAddr{IP: net.ParseIP("127.0.0.2"), Port: remote.Port}},
	} {
		t.Run(test.name, func(t *testing.T) {
			if owned, _ := set.ownsPeer(test.local, test.remote); owned {
				t.Fatal("different TCP endpoint passed ownership validation")
			}
		})
	}
}
