package companion

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

// AddressCandidate is an address the desktop can advertise. It deliberately
// does not select a default: a VPN interface may be reachable only from a
// subset of the user's devices.
type AddressCandidate struct {
	Interface string `json:"interface"`
	Address   string `json:"address"`
	Label     string `json:"label"`
}

// DiscoverAddresses reports plausible LAN addresses without probing a network.
func DiscoverAddresses() ([]AddressCandidate, error) {
	interfaces, err := net.Interfaces()
	if err != nil {
		return nil, fmt.Errorf("list network interfaces: %w", err)
	}
	return discoverAddresses(interfaces, func(iface net.Interface) ([]net.Addr, error) { return iface.Addrs() }), nil
}

func discoverAddresses(interfaces []net.Interface, addressesFor func(net.Interface) ([]net.Addr, error)) []AddressCandidate {
	result := make([]AddressCandidate, 0)
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addresses, err := addressesFor(iface)
		if err != nil {
			continue
		}
		for _, address := range addresses {
			prefix, err := netip.ParsePrefix(address.String())
			if err != nil {
				continue
			}
			ip := prefix.Addr().Unmap()
			if !usableIP(ip) {
				continue
			}
			value := ip.String()
			result = append(result, AddressCandidate{Interface: iface.Name, Address: value, Label: iface.Name + " — " + value})
		}
	}
	// Keep VPN choices available, but put common LAN addresses ahead of
	// virtual switches, WSL, and container bridges. Never select one for the user.
	slices.SortStableFunc(result, func(a, b AddressCandidate) int {
		return addressRank(a) - addressRank(b)
	})
	seen := make(map[string]bool)
	unique := result[:0]
	for _, item := range result {
		if !seen[item.Address] {
			seen[item.Address] = true
			unique = append(unique, item)
		}
	}
	return unique
}

func addressRank(item AddressCandidate) int {
	ip, _ := netip.ParseAddr(item.Address)
	rank := 0
	if !ip.IsPrivate() {
		rank += 2
	}
	if ip.Is6() {
		rank++
	}
	name := strings.ToLower(item.Interface)
	for _, hint := range []string{"vethernet", "virtualbox", "vmware", "docker", "vboxnet", "bridge", "wsl", "hyper-v", "vpn", "tailscale", "utun", "wireguard"} {
		if strings.Contains(name, hint) {
			return rank + 4
		}
	}
	return rank
}

// ManagedHost describes the exact certificate name and listener/origin values
// derived from user input. It accepts an IP literal or a DNS name, not a URL.
type ManagedHost struct {
	Host          string `json:"host"`
	BindAddress   string `json:"bindAddress"`
	AdvertisedURL string `json:"advertisedOrigin"`
}

func NormalizeManagedHost(raw string) (ManagedHost, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ManagedHost{}, errors.New("enter a LAN IP address or DNS name")
	}
	if strings.ContainsAny(raw, "/?#@") || strings.Contains(raw, "://") {
		return ManagedHost{}, errors.New("enter a host name or IP address, not a URL")
	}
	if strings.ContainsAny(raw, "[]") {
		if !strings.HasPrefix(raw, "[") || !strings.HasSuffix(raw, "]") || !strings.Contains(raw, ":") {
			return ManagedHost{}, errors.New("use brackets only around an IPv6 address")
		}
		raw = raw[1 : len(raw)-1]
	}
	if ip, err := netip.ParseAddr(raw); err == nil {
		ip = ip.Unmap()
		if !usableIP(ip) {
			return ManagedHost{}, errors.New("the selected IP address is not usable for phone HTTPS")
		}
		return ManagedHost{Host: ip.String(), BindAddress: net.JoinHostPort(ip.String(), "8443"), AdvertisedURL: "https://" + net.JoinHostPort(ip.String(), "8443")}, nil
	}
	// A mistyped numeric IP must not fall through as a DNS hostname and
	// unexpectedly bind the listener on all interfaces.
	if strings.Trim(raw, "0123456789.") == "" || strings.EqualFold(raw, "localhost") || strings.HasSuffix(strings.ToLower(raw), ".localhost") || strings.Contains(raw, ":") || strings.HasPrefix(raw, ".") || strings.HasSuffix(raw, ".") || len(raw) > 253 {
		return ManagedHost{}, errors.New("enter a valid DNS name without a port")
	}
	for _, label := range strings.Split(raw, ".") {
		if label == "" || len(label) > 63 || strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
			return ManagedHost{}, errors.New("enter a valid DNS name without a port")
		}
		for _, r := range label {
			if !(r == '-' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9') {
				return ManagedHost{}, errors.New("enter a valid DNS name without a port")
			}
		}
	}
	host := strings.ToLower(raw)
	return ManagedHost{Host: host, BindAddress: net.JoinHostPort("0.0.0.0", "8443"), AdvertisedURL: (&url.URL{Scheme: "https", Host: net.JoinHostPort(host, strconv.Itoa(8443))}).String()}, nil
}

func usableIP(ip netip.Addr) bool {
	return ip.IsGlobalUnicast() && ip.Zone() == "" && !(ip.Is4() && ip.As4()[0] == 0)
}
