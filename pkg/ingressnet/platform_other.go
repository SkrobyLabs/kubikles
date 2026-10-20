//go:build !darwin

package ingressnet

import "fmt"

func Supported() (bool, string) {
	return false, "Wildcard ingress forwarding is currently available on macOS. Windows and Linux resolver integration is planned; existing port and ingress forwarding remains available."
}

type unsupportedResolver struct{}

func newPlatformResolver() resolver        { return unsupportedResolver{} }
func (unsupportedResolver) Acquire() error { return nil }
func (unsupportedResolver) Apply(domains []string, _ int) error {
	if len(domains) != 0 {
		_, reason := Supported()
		return fmt.Errorf("%s", reason)
	}
	return nil
}
func (unsupportedResolver) Release() error { return nil }
