//go:build !e2e || headless

package e2ehook

import "context"

// The desktop test hook (hook.go) is compiled only with the "e2e" tag.

// Bindings returns no structs: the hook is not in this build.
func Bindings() []interface{} { return nil }

// Start does nothing: the hook is not in this build.
func Start(context.Context) {}
