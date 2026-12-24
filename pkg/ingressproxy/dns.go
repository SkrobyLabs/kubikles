package ingressproxy

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

// listenDNSPair reserves one port in both protocol namespaces. A UDP ephemeral
// allocation does not reserve the corresponding TCP port, so retry a collision
// using a fresh kernel-selected UDP port. Explicit ports must never change.
func listenDNSPair(
	address string,
	listenPacket func(string, string) (net.PacketConn, error),
	listenStream func(string, string) (net.Listener, error),
) (net.PacketConn, net.Listener, error) {
	_, requestedPort, err := net.SplitHostPort(address)
	if err != nil {
		return nil, nil, err
	}
	port, parseErr := strconv.Atoi(requestedPort)
	ephemeral := parseErr == nil && port == 0
	const maxAttempts = 16
	for attempt := 0; ; attempt++ {
		udp, err := listenPacket("udp", address)
		if err != nil {
			return nil, nil, fmt.Errorf("listen for DNS UDP: %w", err)
		}
		tcp, err := listenStream("tcp", udp.LocalAddr().String())
		if err == nil {
			return udp, tcp, nil
		}
		_ = udp.Close()
		if !ephemeral || !errors.Is(err, syscall.EADDRINUSE) || attempt == maxAttempts-1 {
			return nil, nil, fmt.Errorf("listen for DNS TCP: %w", err)
		}
	}
}

func (e *Engine) dnsResponse(packet []byte) []byte {
	var query dnsmessage.Message
	if err := query.Unpack(packet); err != nil || query.Header.Response {
		return nil
	}
	reply := dnsmessage.Message{
		Header: dnsmessage.Header{
			ID:               query.Header.ID,
			Response:         true,
			Authoritative:    true,
			RecursionDesired: query.Header.RecursionDesired,
		},
		Questions: query.Questions,
	}
	switch {
	case query.Header.OpCode != 0:
		reply.Header.RCode = dnsmessage.RCodeNotImplemented
	case len(query.Questions) != 1:
		reply.Header.RCode = dnsmessage.RCodeFormatError
	default:
		question := query.Questions[0]
		host := strings.ToLower(strings.TrimSuffix(question.Name.String(), "."))
		if question.Class != dnsmessage.ClassINET || e.table.Load().lookup(host) == nil {
			reply.Header.RCode = dnsmessage.RCodeRefused
		} else if question.Type == dnsmessage.TypeA {
			reply.Answers = []dnsmessage.Resource{{
				Header: dnsmessage.ResourceHeader{
					Name: question.Name, Type: dnsmessage.TypeA,
					Class: dnsmessage.ClassINET, TTL: 10,
				},
				Body: &dnsmessage.AResource{A: [4]byte{127, 0, 0, 1}},
			}}
		}
	}
	data, err := reply.Pack()
	if err != nil {
		return nil
	}
	return data
}

func (e *Engine) serveDNSUDP(conn net.PacketConn) {
	buffer := make([]byte, 65535)
	for {
		n, peer, err := conn.ReadFrom(buffer)
		if err != nil {
			return
		}
		address, ok := peer.(*net.UDPAddr)
		if !ok || !address.IP.IsLoopback() {
			continue
		}
		if response := e.dnsResponse(buffer[:n]); response != nil {
			_, _ = conn.WriteTo(response, peer)
		}
	}
}

func (e *Engine) serveDNSTCP(listener net.Listener) {
	for {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		go func() {
			defer conn.Close()
			for {
				_ = conn.SetDeadline(time.Now().Add(handshakeTimeout))
				var header [2]byte
				if _, err := io.ReadFull(conn, header[:]); err != nil {
					return
				}
				length := int(binary.BigEndian.Uint16(header[:]))
				if length == 0 {
					return
				}
				packet := make([]byte, length)
				if _, err := io.ReadFull(conn, packet); err != nil {
					return
				}
				response := e.dnsResponse(packet)
				responseSize := len(response)
				if responseSize == 0 || responseSize > math.MaxUint16 {
					return
				}
				binary.BigEndian.PutUint16(header[:], uint16(responseSize))
				if err := writeAll(conn, header[:]); err != nil {
					return
				}
				if err := writeAll(conn, response); err != nil {
					return
				}
			}
		}()
	}
}
