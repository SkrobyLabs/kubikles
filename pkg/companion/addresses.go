package companion

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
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
	var result []AddressCandidate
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
			ip := prefix.Addr()
			if !usableIP(ip) {
				continue
			}
			value := ip.String()
			result = append(result, AddressCandidate{Interface: iface.Name, Address: value, Label: iface.Name + " — " + value})
		}
	}
	return result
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
	if strings.HasPrefix(raw, "[") || strings.HasSuffix(raw, "]") {
		raw = strings.TrimSuffix(strings.TrimPrefix(raw, "["), "]")
	}
	if ip, err := netip.ParseAddr(raw); err == nil {
		if !usableIP(ip) {
			return ManagedHost{}, errors.New("the selected IP address is not usable for phone HTTPS")
		}
		return ManagedHost{Host: ip.String(), BindAddress: net.JoinHostPort(ip.String(), "8443"), AdvertisedURL: "https://" + net.JoinHostPort(ip.String(), "8443")}, nil
	}
	if strings.EqualFold(raw, "localhost") || strings.Contains(raw, ":") || strings.HasPrefix(raw, ".") || strings.HasSuffix(raw, ".") || len(raw) > 253 {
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
	return ip.IsValid() && !ip.IsLoopback() && !ip.IsUnspecified() && !ip.IsMulticast() && !ip.IsLinkLocalUnicast() && !ip.IsLinkLocalMulticast() && !ip.Is6() ||
		ip.IsValid() && ip.Is6() && !ip.IsLoopback() && !ip.IsUnspecified() && !ip.IsMulticast() && !ip.IsLinkLocalUnicast() && !ip.IsLinkLocalMulticast() && ip.Zone() == ""
}
