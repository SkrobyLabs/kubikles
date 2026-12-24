//go:build !darwin && !windows

package ingressnet

import "fmt"

func Supported() (bool, string) {
	return false, "Wildcard ingress forwarding requires the macOS or Windows desktop app. You can still use ordinary port and ingress forwards."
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
