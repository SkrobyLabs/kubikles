package ingressproxy

import (
	"errors"
	"net"
	"os"
	"syscall"
	"testing"
	"time"
)

type dnsBindPacketConn struct {
	address *net.UDPAddr
	closed  bool
}

func (c *dnsBindPacketConn) ReadFrom([]byte) (int, net.Addr, error) {
	return 0, nil, net.ErrClosed
}
func (c *dnsBindPacketConn) WriteTo([]byte, net.Addr) (int, error) {
	return 0, net.ErrClosed
}
func (c *dnsBindPacketConn) Close() error {
	c.closed = true
	return nil
}
func (c *dnsBindPacketConn) LocalAddr() net.Addr         { return c.address }
func (c *dnsBindPacketConn) SetDeadline(time.Time) error { return nil }
func (c *dnsBindPacketConn) SetReadDeadline(time.Time) error {
	return nil
}
func (c *dnsBindPacketConn) SetWriteDeadline(time.Time) error {
	return nil
}

func TestDNSPairRetriesEphemeralTCPCollision(t *testing.T) {
	var packets []*dnsBindPacketConn
	var attemptedAddresses []string
	stream := &scriptedListener{}
	udp, tcp, err := listenDNSPair("127.0.0.1:0",
		func(network, address string) (net.PacketConn, error) {
			if network != "udp" || address != "127.0.0.1:0" {
				t.Fatalf("retry changed requested UDP address: %s %s", network, address)
			}
			packet := &dnsBindPacketConn{address: &net.UDPAddr{
				IP: net.IPv4(127, 0, 0, 1), Port: 21000 + len(packets),
			}}
			packets = append(packets, packet)
			return packet, nil
		},
		func(network, address string) (net.Listener, error) {
			if network != "tcp" {
				t.Fatalf("unexpected stream protocol %s", network)
			}
			attemptedAddresses = append(attemptedAddresses, address)
			if len(attemptedAddresses) == 1 {
				// Match net.Listen's nested error shape rather than only a
				// bare errno, so the production error matching is exercised.
				return nil, &net.OpError{Op: "listen", Net: "tcp", Err: &os.SyscallError{
					Syscall: "bind", Err: syscall.EADDRINUSE,
				}}
			}
			return stream, nil
		})
	if err != nil {
		t.Fatal(err)
	}
	defer udp.Close()
	defer tcp.Close()
	if len(packets) != 2 || !packets[0].closed || packets[1].closed {
		t.Fatalf("failed UDP reservation was leaked or successful one closed: %+v", packets)
	}
	if udp != packets[1] || tcp != stream ||
		len(attemptedAddresses) != 2 ||
		attemptedAddresses[0] != "127.0.0.1:21000" ||
		attemptedAddresses[1] != "127.0.0.1:21001" {
		t.Fatalf("did not retry a fresh matching pair: addresses=%v udp=%v tcp=%v", attemptedAddresses, udp, tcp)
	}
}

func TestDNSPairRetryConditionsAndBound(t *testing.T) {
	for _, tc := range []struct {
		name         string
		address      string
		bindError    error
		wantAttempts int
	}{
		{"explicit-port-collision", "127.0.0.1:21000", syscall.EADDRINUSE, 1},
		{"ephemeral-other-error", "127.0.0.1:0", syscall.EACCES, 1},
		{"ephemeral-collisions-bounded", "127.0.0.1:0", syscall.EADDRINUSE, 16},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var packets []*dnsBindPacketConn
			udp, tcp, err := listenDNSPair(tc.address,
				func(string, string) (net.PacketConn, error) {
					packet := &dnsBindPacketConn{address: &net.UDPAddr{
						IP: net.IPv4(127, 0, 0, 1), Port: 21000 + len(packets),
					}}
					packets = append(packets, packet)
					return packet, nil
				},
				func(string, string) (net.Listener, error) {
					return nil, tc.bindError
				})
			if udp != nil || tcp != nil || !errors.Is(err, tc.bindError) {
				t.Fatalf("failed bind returned listeners or lost error: udp=%v tcp=%v err=%v", udp, tcp, err)
			}
			if len(packets) != tc.wantAttempts {
				t.Fatalf("attempts=%d, want %d", len(packets), tc.wantAttempts)
			}
			for i, packet := range packets {
				if !packet.closed {
					t.Errorf("UDP reservation %d leaked", i)
				}
			}
		})
	}
}
