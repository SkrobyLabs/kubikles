package k8s

import (
	"context"
	"errors"
	"fmt"

	"k8s.io/client-go/discovery"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

// ErrCompanionContext is deliberately non-descriptive: callers turn it into a
// stable API error and must never expose kubeconfig loading details.
var ErrCompanionContext = errors.New("unsupported companion context")

// CompanionClients is a request-local, explicit-context set of clients. It
// intentionally does not expose rest.Config or credentials.
type CompanionClients struct {
	Context   string
	Typed     kubernetes.Interface
	Dynamic   dynamic.Interface
	Discovery discovery.DiscoveryInterface
}

// NewCompanionClients builds a fresh client set for exactly contextName. It
// never reads or changes the desktop client's published current-context state.
func (c *Client) NewCompanionClients(ctx context.Context, contextName string) (*CompanionClients, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if contextName == "" || IsDebugClusterContext(contextName) {
		return nil, ErrCompanionContext
	}

	c.mu.RLock()
	timeout := c.apiTimeout
	forceHTTP1 := c.forceHTTP1
	c.mu.RUnlock()
	if timeout == 0 {
		timeout = DefaultAPITimeout
	}

	loader := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(
		c.getLoadingRules(), &clientcmd.ConfigOverrides{CurrentContext: contextName},
	)
	raw, err := loader.RawConfig()
	if err != nil {
		return nil, fmt.Errorf("load companion contexts: %w", err)
	}
	if _, ok := raw.Contexts[contextName]; !ok {
		return nil, fmt.Errorf("%w: %s", ErrCompanionContext, contextName)
	}
	config, err := loader.ClientConfig()
	if err != nil {
		return nil, fmt.Errorf("load companion context: %w", err)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	config.Timeout = timeout
	applyHTTPProtocolSettings(config, forceHTTP1)

	typed, err := newAuthenticatedClient(config, kubernetes.NewForConfigAndClient)
	if err != nil {
		return nil, fmt.Errorf("create companion typed client: %w", err)
	}
	dyn, err := newAuthenticatedClient(config, dynamic.NewForConfigAndClient)
	if err != nil {
		return nil, fmt.Errorf("create companion dynamic client: %w", err)
	}
	disc, err := newAuthenticatedClient(config, discovery.NewDiscoveryClientForConfigAndClient)
	if err != nil {
		return nil, fmt.Errorf("create companion discovery client: %w", err)
	}
	return &CompanionClients{Context: contextName, Typed: typed, Dynamic: dyn, Discovery: disc}, nil
}

// CompanionRequestContext derives the configured API timeout from a request
// context, preserving session cancellation rather than starting a background
// operation.
func (c *Client) CompanionRequestContext(parent context.Context) (context.Context, context.CancelFunc) {
	c.mu.RLock()
	timeout := c.apiTimeout
	c.mu.RUnlock()
	if timeout == 0 {
		timeout = DefaultAPITimeout
	}
	return context.WithTimeout(parent, timeout)
}

// Keep rest imported by the generic factory signature used by client-go across
// supported versions; this assignment also makes accidental config exposure
// visible in review.
var _ *rest.Config
