package pluginwasm

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestResourceName(t *testing.T) {
	module, err := os.ReadFile(filepath.Join("..", "..", "examples", "plugins", "resource-name.wasm"))
	if err != nil {
		t.Fatal(err)
	}
	meta, err := Manifest(module)
	if err != nil || !bytes.Contains(meta, []byte(`"id":"resource-name"`)) {
		t.Fatal("could not read tool manifest", err)
	}
	for input, want := range map[string]string{
		"  QUEUE/Worker (eu-west) v2 ": "queue-worker-eu-west-v2",
		"A-É-B":                        "a-b",
		"___":                          "",
		"":                             "",
		strings.Repeat("A", 64):        strings.Repeat("a", 63),
		strings.Repeat("B", 62) + "-1": strings.Repeat("b", 62),
	} {
		got, err := Run(context.Background(), module, input)
		if err != nil || got != want {
			t.Errorf("run(%q) returned %q, want %q (%v)", input, got, want, err)
		}
	}
}

func TestResourceNameWordBoundaries(t *testing.T) {
	module, err := os.ReadFile(filepath.Join("..", "..", "examples", "plugins", "releases", "resource-name-1.1.0.wasm"))
	if err != nil {
		t.Fatal(err)
	}
	for input, want := range map[string]string{
		"paymentGatewayAPI":          "payment-gateway-api",
		"Auth / checkoutWorker v2.3": "auth-checkout-worker-v2-3",
		"___":                        "",
		"":                           "",
		strings.Repeat(" ", MaxTextBytes-5) + "aBcDe": "a-bc-de",
		strings.Repeat("a", 62) + "BC":                strings.Repeat("a", 62),
	} {
		got, err := Run(context.Background(), module, input)
		if err != nil || got != want {
			t.Errorf("returned %q, want %q (%v)", got, want, err)
		}
	}
}

// Small test module with (memory (export "memory") 1 1) and one
// (func (export "run") (param i32) (result i32) ...). Only its body varies.
func tool(body ...byte) []byte {
	mod := []byte{
		0, 'a', 's', 'm', 1, 0, 0, 0,
		1, 6, 1, 0x60, 1, 0x7f, 1, 0x7f,
		3, 2, 1, 0,
		5, 4, 1, 1, 1, 1,
		7, 16, 2, 6, 'm', 'e', 'm', 'o', 'r', 'y', 2, 0, 3, 'r', 'u', 'n', 0, 0,
		10, byte(len(body) + 4), 1, byte(len(body) + 2), 0,
	}
	mod = append(mod, body...)
	return append(mod, 0x0b)
}

func TestToolIsolationAndLimits(t *testing.T) {
	ctx := context.Background()
	echo := tool(0x20, 0) // local.get 0
	result, err := Run(ctx, echo, strings.Repeat("x", MaxTextBytes))
	if err != nil || len(result) != MaxTextBytes {
		t.Fatal(err)
	}
	for _, spec := range []struct {
		code  []byte
		input string
	}{
		{echo, strings.Repeat("a", MaxTextBytes+1)},
		{echo, "\xff"},
		{tool(0x41, 0x7f), ""}, // i32.const -1
		{tool(0), ""},          // unreachable
		{tool(0x41, 0, 0x41, 0x7f, 0x3a, 0, 0, 0x41, 1), ""}, // store a non-UTF-8 byte
	} {
		if value, err := Run(ctx, spec.code, spec.input); err == nil || value != "" {
			t.Fatal("expected an error with no partial output", value)
		}
	}
	// Reading one byte without writing anything shows a new page for each call.
	if value, err := Run(ctx, tool(0x41, 1), ""); err != nil || value != "\x00" {
		t.Fatal("memory was not fresh", value, err)
	}
	if _, err := Manifest(echo); err == nil {
		t.Fatal("missing metadata accepted")
	}
	for _, id := range []byte{2, 4, 8, 9} {
		if err := checkSections(append(echo, id, 1, 0)); err == nil {
			t.Fatal("unsupported section", id)
		}
	}
	for _, bad := range [][]byte{
		echo[:10],
		bytes.Replace(echo, []byte("run"), []byte("bad"), 1),
		bytes.Replace(echo, []byte{5, 4, 1, 1, 1, 1}, []byte{5, 4, 1, 1, 2, 2}, 1),
	} {
		if _, err := Run(ctx, bad, "a"); err == nil {
			t.Fatal("invalid tool accepted")
		}
	}
}

func TestExecutionDeadline(t *testing.T) {
	// (loop (br 0)) (i32.const 0)
	spin := tool(0x03, 0x40, 0x0c, 0, 0x0b, 0x41, 0)
	start := time.Now()
	value, err := Run(context.Background(), spin, "")
	if value != "" || !errors.Is(err, context.DeadlineExceeded) || time.Since(start) > 5*time.Second {
		t.Fatalf("did not stop within the budget: %v, %v", value, err)
	}
	if out, err := Run(context.Background(), tool(0x20, 0), "ok"); out != "ok" || err != nil {
		t.Fatal("a timed out call affected a new one", out, err)
	}
}
