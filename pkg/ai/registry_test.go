package ai

import (
	"fmt"
	"reflect"
	"testing"
)

func registerMock(r *Registry, name string, available bool) {
	r.Register(name, func() Provider {
		p := NewMockProvider()
		p.SetName(name)
		p.SetAvailable(available, "")
		return p
	}, nil)
}

func TestRegistry_GetFirstAvailable_RegistrationOrder(t *testing.T) {
	r := NewRegistry()
	registerMock(r, "unavailable-1", false)
	// Enough available providers that map iteration would almost surely
	// return a different one on some run.
	for i := 0; i < 16; i++ {
		registerMock(r, fmt.Sprintf("prov-%02d", i), true)
	}
	registerMock(r, "unavailable-2", false)

	for run := 0; run < 200; run++ {
		p, id, err := r.GetFirstAvailableWithID()
		if err != nil {
			t.Fatalf("run %d: unexpected error: %v", run, err)
		}
		if id != "prov-00" || p.Name() != "prov-00" {
			t.Fatalf("run %d: GetFirstAvailableWithID = %q (%q), want prov-00", run, id, p.Name())
		}
		p, err = r.GetFirstAvailable()
		if err != nil {
			t.Fatalf("run %d: unexpected error: %v", run, err)
		}
		if p.Name() != "prov-00" {
			t.Fatalf("run %d: GetFirstAvailable = %q, want prov-00", run, p.Name())
		}
	}
}

func TestRegistry_GetFirstAvailable_NoneAvailable(t *testing.T) {
	r := NewRegistry()
	registerMock(r, "a", false)
	if _, err := r.GetFirstAvailable(); err == nil {
		t.Fatal("expected an error when no provider is available")
	}
	if _, _, err := r.GetFirstAvailableWithID(); err == nil {
		t.Fatal("expected an error when no provider is available")
	}
}

func TestRegistry_ReRegisterKeepsPosition(t *testing.T) {
	r := NewRegistry()
	registerMock(r, "a", false)
	registerMock(r, "b", true)
	registerMock(r, "c", true)
	// Re-register "a" as available: it keeps its first position.
	registerMock(r, "a", true)

	if got, want := r.List(), []string{"a", "b", "c"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("List() = %v, want %v", got, want)
	}
	_, id, err := r.GetFirstAvailableWithID()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if id != "a" {
		t.Fatalf("GetFirstAvailableWithID = %q, want a", id)
	}
}
