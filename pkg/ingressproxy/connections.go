package ingressproxy

import (
	"context"
	"net"
	"sync"
)

type connectionSet struct {
	mu     sync.Mutex
	closed bool
	conns  map[net.Conn]struct{}
}

func (s *connectionSet) add(conn net.Conn) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false
	}
	if s.conns == nil {
		s.conns = make(map[net.Conn]struct{})
	}
	s.conns[conn] = struct{}{}
	return true
}

func (s *connectionSet) remove(conn net.Conn) {
	s.mu.Lock()
	delete(s.conns, conn)
	s.mu.Unlock()
}

func (s *connectionSet) close() {
	s.mu.Lock()
	s.closed = true
	conns := make([]net.Conn, 0, len(s.conns))
	for conn := range s.conns {
		conns = append(conns, conn)
	}
	s.mu.Unlock()
	for _, conn := range conns {
		_ = conn.Close()
	}
}

type trackedConn struct {
	net.Conn
	once    sync.Once
	onClose func()
}

func (c *trackedConn) Close() error {
	err := c.Conn.Close()
	c.once.Do(c.onClose)
	return err
}

func (c *trackedConn) CloseWrite() error {
	if conn, ok := c.Conn.(interface{ CloseWrite() error }); ok {
		return conn.CloseWrite()
	}
	return nil
}

func trackConnection(set *connectionSet, conn net.Conn) (net.Conn, bool) {
	tracked := &trackedConn{Conn: conn}
	tracked.onClose = func() { set.remove(tracked) }
	if !set.add(tracked) {
		_ = conn.Close()
		return nil, false
	}
	return tracked, true
}

func isLoopbackPeer(address net.Addr) bool {
	peer, ok := address.(*net.TCPAddr)
	return ok && peer.IP.IsLoopback()
}

// Filtering happens in Accept, before net/http or the TLS parser sees bytes.
type localListener struct {
	net.Listener
	connections *connectionSet
}

func (l *localListener) Accept() (net.Conn, error) {
	for {
		conn, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		if !isLoopbackPeer(conn.RemoteAddr()) {
			_ = conn.Close()
			continue
		}
		tracked, ok := trackConnection(l.connections, conn)
		if !ok {
			return nil, net.ErrClosed
		}
		return tracked, nil
	}
}

type clientConnectionKey struct{}

func clientConnectionContext(ctx context.Context, conn net.Conn) context.Context {
	return context.WithValue(ctx, clientConnectionKey{}, conn)
}
