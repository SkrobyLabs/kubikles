package companion

import (
	"net"
	"testing"
)

func TestDiscoverAddressesFiltersLoopbackDownAndLinkLocalWithoutChoosingOne(t *testing.T) {
	interfaces := []net.Interface{
		{Index: 1, Name: "lo", Flags: net.FlagUp | net.FlagLoopback},
		{Index: 2, Name: "down", Flags: 0},
		{Index: 3, Name: "vpn0", Flags: net.FlagUp},
		{Index: 4, Name: "lan0", Flags: net.FlagUp},
	}
	byIndex := map[int][]net.Addr{
		1: {mustCIDR(t, "127.0.0.1/8")}, 2: {mustCIDR(t, "192.168.1.2/24")},
		3: {mustCIDR(t, "10.8.0.2/24")}, 4: {mustCIDR(t, "169.254.1.2/16"), mustCIDR(t, "192.168.1.20/24"), mustCIDR(t, "fd12::2/64")},
	}
	got := discoverAddresses(interfaces, func(iface net.Interface) ([]net.Addr, error) { return byIndex[iface.Index], nil })
	if len(got) != 3 {
		t.Fatalf("candidates = %#v", got)
	}
	if got[0].Interface != "lan0" || got[0].Address != "192.168.1.20" || got[1].Address != "fd12::2" || got[2].Address != "10.8.0.2" {
		t.Fatalf("unexpected candidates: %#v", got)
	}
	for _, candidate := range got {
		if candidate.Label == "" {
			t.Fatal("candidate lacks visible interface label")
		}
	}
}

func mustCIDR(t *testing.T, value string) net.Addr { t.Helper(); return cidrAddr(value) }

type cidrAddr string

func (a cidrAddr) Network() string { return "ip" }
func (a cidrAddr) String() string  { return string(a) }

func TestNormalizeManagedHostProducesMatchingOriginAndSANHost(t *testing.T) {
	cases := []struct{ raw, host, bind, origin string }{
		{"192.168.20.5", "192.168.20.5", "192.168.20.5:8443", "https://192.168.20.5:8443"},
		{"[fd12::5]", "fd12::5", "[fd12::5]:8443", "https://[fd12::5]:8443"},
		{"Phone.Example", "phone.example", "0.0.0.0:8443", "https://phone.example:8443"},
	}
	for _, test := range cases {
		got, err := NormalizeManagedHost(test.raw)
		if err != nil {
			t.Fatalf("NormalizeManagedHost(%q): %v", test.raw, err)
		}
		if got.Host != test.host || got.BindAddress != test.bind || got.AdvertisedURL != test.origin {
			t.Errorf("NormalizeManagedHost(%q) = %+v", test.raw, got)
		}
	}
	for _, raw := range []string{"", "localhost", "127.0.0.1", "0.0.0.0", "224.0.0.1", "169.254.1.1", "fe80::1", "https://phone.example", "phone.example:8443", "phone.example/path", "127.1", "0.0.0.7", "255.255.255.255", "192.168.1.300", "[phone.example]", "[fd12::2", "::ffff:127.0.0.1", "example.localhost"} {
		if _, err := NormalizeManagedHost(raw); err == nil {
			t.Errorf("NormalizeManagedHost(%q) unexpectedly succeeded", raw)
		}
	}
}

func TestDiscoverWindowsAdaptersPrefersLANAndDeduplicates(t *testing.T) {
	interfaces := []net.Interface{
		{Index: 1, Name: "vEthernet (WSL)", Flags: net.FlagUp},
		{Index: 2, Name: "Ethernet", Flags: net.FlagUp},
		{Index: 3, Name: "Wi-Fi", Flags: net.FlagUp},
	}
	addrs := map[int][]net.Addr{
		1: {cidrAddr("172.28.20.1/24"), cidrAddr("192.168.1.22/24")},
		2: {cidrAddr("169.254.2.7/16"), cidrAddr("fe80::1/64")},
		3: {cidrAddr("192.168.1.22/24"), cidrAddr("::ffff:192.168.1.22/120")},
	}
	got := discoverAddresses(interfaces, func(iface net.Interface) ([]net.Addr, error) { return addrs[iface.Index], nil })
	if len(got) != 2 || got[0].Interface != "Wi-Fi" || got[1].Address != "172.28.20.1" {
		t.Fatalf("unexpected LAN options: %+v", got)
	}
}
