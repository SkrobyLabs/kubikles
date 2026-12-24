package ingressproxy

import (
	"encoding/binary"
	"errors"
	"io"
	"net"
	"strings"
	"time"
)

const maxClientHello = 64 << 10

var errClientHello = errors.New("invalid TLS ClientHello or missing SNI")

func (e *Engine) serveTLS(listener net.Listener) {
	for {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		go e.proxyTLS(conn)
	}
}

func (e *Engine) proxyTLS(client net.Conn) {
	defer client.Close()
	_ = client.SetReadDeadline(time.Now().Add(handshakeTimeout))
	host, consumed, err := readClientHello(client)
	if err != nil {
		return
	}
	_ = client.SetReadDeadline(time.Time{})
	state := e.table.Load().lookup(host)
	if state == nil || state.route.HTTPSBackend == "" || !state.connections.add(client) {
		return
	}
	defer state.connections.remove(client)
	dialer := &net.Dialer{Timeout: dialTimeout, KeepAlive: 30 * time.Second}
	if !state.backendAvailable(state.route.HTTPSBackend) {
		return
	}
	backend, err := dialer.DialContext(state.ctx, "tcp", state.route.HTTPSBackend)
	if err != nil {
		return
	}
	defer backend.Close()
	if !state.connections.add(backend) {
		return
	}
	defer state.connections.remove(backend)
	_ = backend.SetWriteDeadline(time.Now().Add(handshakeTimeout))
	if err := writeAll(backend, consumed); err != nil {
		return
	}
	_ = backend.SetWriteDeadline(time.Time{})

	finished := make(chan struct{}, 2)
	copyStream := func(dst, src net.Conn) {
		_, err := io.Copy(dst, src)
		if err != nil {
			_ = dst.Close()
			_ = src.Close()
		} else if half, ok := dst.(interface{ CloseWrite() error }); ok {
			_ = half.CloseWrite()
		}
		finished <- struct{}{}
	}
	go copyStream(backend, client)
	go copyStream(client, backend)
	<-finished
	<-finished
}

// readClientHello parses only TLS record framing and ClientHello's server_name
// extension. It supports handshakes fragmented across records and returns every
// consumed record byte unchanged for the real TLS server.
func readClientHello(reader io.Reader) (string, []byte, error) {
	var wire, handshake []byte
	for len(wire) <= maxClientHello+4096 {
		var header [5]byte
		if _, err := io.ReadFull(reader, header[:]); err != nil {
			return "", nil, err
		}
		length := int(binary.BigEndian.Uint16(header[3:5]))
		if header[0] != 22 || header[1] != 3 || length == 0 || length > 16384 {
			return "", nil, errClientHello
		}
		if len(handshake)+length > maxClientHello {
			return "", nil, errClientHello
		}
		record := make([]byte, length)
		if _, err := io.ReadFull(reader, record); err != nil {
			return "", nil, err
		}
		wire = append(wire, header[:]...)
		wire = append(wire, record...)
		handshake = append(handshake, record...)
		if len(handshake) < 4 {
			continue
		}
		size := int(handshake[1])<<16 | int(handshake[2])<<8 | int(handshake[3])
		if handshake[0] != 1 || size > maxClientHello-4 {
			return "", nil, errClientHello
		}
		if len(handshake) < size+4 {
			continue
		}
		host, err := clientHelloServerName(handshake[4 : size+4])
		if err != nil {
			return "", nil, err
		}
		return host, wire, nil
	}
	return "", nil, errClientHello
}

type helloCursor struct{ data []byte }

func (c *helloCursor) take(n int) ([]byte, bool) {
	if n < 0 || n > len(c.data) {
		return nil, false
	}
	value := c.data[:n]
	c.data = c.data[n:]
	return value, true
}

func (c *helloCursor) vector(lengthBytes int) ([]byte, bool) {
	raw, ok := c.take(lengthBytes)
	if !ok {
		return nil, false
	}
	n := int(raw[0])
	if lengthBytes == 2 {
		n = int(binary.BigEndian.Uint16(raw))
	}
	return c.take(n)
}

func clientHelloServerName(hello []byte) (string, error) {
	cursor := helloCursor{data: hello}
	if _, ok := cursor.take(34); !ok { // protocol version and random
		return "", errClientHello
	}
	if session, ok := cursor.vector(1); !ok || len(session) > 32 {
		return "", errClientHello
	}
	if ciphers, ok := cursor.vector(2); !ok || len(ciphers) < 2 || len(ciphers)%2 != 0 {
		return "", errClientHello
	}
	if compression, ok := cursor.vector(1); !ok || len(compression) == 0 {
		return "", errClientHello
	}
	extensions, ok := cursor.vector(2)
	if !ok || len(cursor.data) != 0 {
		return "", errClientHello
	}
	ext := helloCursor{data: extensions}
	var hostname string
	seenSNI := false
	for len(ext.data) > 0 {
		kind, ok := ext.take(2)
		if !ok {
			return "", errClientHello
		}
		value, ok := ext.vector(2)
		if !ok {
			return "", errClientHello
		}
		if binary.BigEndian.Uint16(kind) != 0 {
			continue
		}
		if seenSNI {
			return "", errClientHello
		}
		seenSNI = true
		names := helloCursor{data: value}
		list, ok := names.vector(2)
		if !ok || len(names.data) != 0 {
			return "", errClientHello
		}
		names.data = list
		for len(names.data) > 0 {
			nameType, ok := names.take(1)
			if !ok {
				return "", errClientHello
			}
			name, ok := names.vector(2)
			if !ok {
				return "", errClientHello
			}
			if nameType[0] == 0 {
				if hostname != "" {
					return "", errClientHello
				}
				hostname = strings.ToLower(strings.TrimSuffix(string(name), "."))
				if !validHostname(hostname) || net.ParseIP(hostname) != nil {
					return "", errClientHello
				}
			}
		}
	}
	if hostname == "" {
		return "", errClientHello
	}
	return hostname, nil
}

func writeAll(writer io.Writer, data []byte) error {
	for len(data) > 0 {
		n, err := writer.Write(data)
		if err != nil {
			return err
		}
		if n == 0 {
			return io.ErrShortWrite
		}
		data = data[n:]
	}
	return nil
}
