package ingressproxy

import (
	"bytes"
	"crypto/tls"
	"encoding/binary"
	"io"
	"net"
	"testing"
	"time"
)

type helloCapture struct{ bytes.Buffer }

func (c *helloCapture) Read([]byte) (int, error)        { return 0, io.EOF }
func (c *helloCapture) Close() error                    { return nil }
func (c *helloCapture) LocalAddr() net.Addr             { return nil }
func (c *helloCapture) RemoteAddr() net.Addr            { return nil }
func (c *helloCapture) SetDeadline(time.Time) error     { return nil }
func (c *helloCapture) SetReadDeadline(time.Time) error { return nil }
func (c *helloCapture) SetWriteDeadline(time.Time) error {
	return nil
}

func captureHello(t *testing.T, hostname string) []byte {
	t.Helper()
	conn := &helloCapture{}
	if hostname == "" {
		hostname = "127.0.0.1" // IP literals omit SNI.
	}
	client := tls.Client(conn, &tls.Config{ServerName: hostname, MinVersion: tls.VersionTLS12})
	_ = client.Handshake()
	if conn.Len() < 5 {
		t.Fatal("TLS client produced no ClientHello")
	}
	return append([]byte(nil), conn.Bytes()...)
}

func TestClientHelloFragmentsAndExactReplay(t *testing.T) {
	original := captureHello(t, "deep.a.example.test")
	host, replay, err := readClientHello(bytes.NewReader(original))
	if err != nil || host != "deep.a.example.test" || !bytes.Equal(original, replay) {
		t.Fatalf("original hello: host=%q err=%v exact=%v", host, err, bytes.Equal(original, replay))
	}
	var handshake []byte
	for wire := original; len(wire) >= 5; {
		length := int(binary.BigEndian.Uint16(wire[3:5]))
		handshake = append(handshake, wire[5:5+length]...)
		wire = wire[5+length:]
	}
	var fragmented []byte
	for len(handshake) > 0 {
		length := 17
		if len(handshake) < length {
			length = len(handshake)
		}
		header := []byte{22, 3, 1, 0, byte(length)}
		fragmented = append(fragmented, header...)
		fragmented = append(fragmented, handshake[:length]...)
		handshake = handshake[length:]
	}
	host, replay, err = readClientHello(bytes.NewReader(fragmented))
	if err != nil || host != "deep.a.example.test" || !bytes.Equal(fragmented, replay) {
		t.Fatalf("fragmented hello: host=%q err=%v exact=%v", host, err, bytes.Equal(fragmented, replay))
	}
	for _, malformed := range [][]byte{
		nil, {22}, []byte("GET / HTTP/1.1\r\n"), {22, 3, 1, 0xff, 0xff},
		{22, 3, 1, 0, 4, 1, 0xff, 0xff, 0xff}, captureHello(t, ""),
	} {
		if _, _, err := readClientHello(bytes.NewReader(malformed)); err == nil {
			t.Fatalf("accepted malformed/missing-SNI hello %x", malformed)
		}
	}
}
