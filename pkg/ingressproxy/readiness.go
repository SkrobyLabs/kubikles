package ingressproxy

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"
	"time"
)

const localListenerCheckTimeout = time.Second

// CheckLocalListeners verifies that IPv4 loopback connections reach this engine's
// enabled HTTP and HTTPS listeners. Binding alone cannot detect packet-filter
// redirection to another port. No bytes are sent to any accepted connection.
// The complete check takes at most one second, or the caller's shorter deadline.
func (e *Engine) CheckLocalListeners(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, localListenerCheckTimeout)
	defer cancel()
	e.mu.Lock()
	if e.closed {
		e.mu.Unlock()
		return net.ErrClosed
	}
	if !e.started {
		e.mu.Unlock()
		return errors.New("ingress listeners have not started")
	}
	listeners := []struct {
		protocol string
		listener net.Listener
	}{{"HTTP", e.httpTCP}, {"HTTPS", e.httpsTCP}}
	e.mu.Unlock()

	dialer := &net.Dialer{}
	for _, item := range listeners {
		if item.listener == nil {
			continue
		}
		address, ok := item.listener.Addr().(*net.TCPAddr)
		if !ok {
			return fmt.Errorf("%s listener has no TCP address", item.protocol)
		}
		target := &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: address.Port}
		if err := e.checkLocalListener(ctx, target, dialer.DialContext); err != nil {
			return fmt.Errorf("%s listener is bound, but the local connection to %s did not reach Kubikles; an old port redirect or firewall rule may be interfering: %w", item.protocol, target, err)
		}
	}
	return ctx.Err()
}

func (e *Engine) checkLocalListener(
	ctx context.Context,
	target *net.TCPAddr,
	dial func(context.Context, string, string) (net.Conn, error),
) error {
	conn, err := dial(ctx, "tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(target.Port)))
	if err != nil {
		return err
	}
	defer conn.Close()
	local, localOK := conn.LocalAddr().(*net.TCPAddr)
	remote, remoteOK := conn.RemoteAddr().(*net.TCPAddr)
	if !localOK || !remoteOK || !sameTCPEndpoint(remote, target) {
		return errors.New("local connection reached a different TCP endpoint")
	}

	// Dial can finish just before Accept registers the peer. Keep the socket
	// open without sending an HTTP request or a TLS handshake while waiting.
	ticker := time.NewTicker(5 * time.Millisecond)
	defer ticker.Stop()
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		owned, closed := e.connections.ownsPeer(local, remote)
		if closed {
			return net.ErrClosed
		}
		if owned {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}
