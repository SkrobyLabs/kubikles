package k8s

import (
	"context"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// ClusterIdentity names the cluster behind a kubeconfig context with values
// that other machines can compare. It holds no credentials.
type ClusterIdentity struct {
	Context string `json:"context"`
	// Cluster is the kubeconfig cluster entry name (an EKS ARN, a GKE id).
	Cluster string `json:"cluster"`
	// Server is the API server URL without user info, query or fragment.
	Server string `json:"server"`
	// UID is the uid of the kube-system namespace. It is empty when the
	// namespace cannot be read.
	UID string `json:"uid"`
}

const (
	clusterIdentityTimeout = 5 * time.Second
	// A cluster search probes at most this many contexts, this many at once,
	// for at most this long in total.
	clusterSearchLimit       = 32
	clusterSearchConcurrency = 8
	clusterSearchTimeout     = 12 * time.Second
)

// clusterUIDCache keeps kube-system uids per context and server. A cluster
// keeps its uid for its whole life, so only a changed server invalidates it.
var clusterUIDCache sync.Map

// SanitizeServerURL removes user info, query and fragment from an API server
// URL. Some proxies carry tokens there.
func SanitizeServerURL(server string) string {
	u, err := url.Parse(strings.TrimSpace(server))
	if err != nil || u.Host == "" {
		return ""
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return ""
	}
	u.User = nil
	u.RawQuery = ""
	u.ForceQuery = false
	u.Fragment = ""
	u.RawFragment = ""
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawPath = ""
	return u.String()
}

// identityFromConfig reads the cluster name and server of a context.
func identityFromConfig(raw clientcmdapi.Config, contextName string) (ClusterIdentity, bool) {
	id := ClusterIdentity{Context: contextName}
	kctx, ok := raw.Contexts[contextName]
	if !ok || kctx == nil {
		return id, false
	}
	id.Cluster = kctx.Cluster
	if cluster, ok := raw.Clusters[kctx.Cluster]; ok && cluster != nil {
		id.Server = SanitizeServerURL(cluster.Server)
	}
	return id, true
}

// kubeSystemUID returns the uid of the kube-system namespace, or "" when it
// cannot be read (no permission, no such namespace, timeout).
func kubeSystemUID(ctx context.Context, cs kubernetes.Interface) string {
	ns, err := cs.CoreV1().Namespaces().Get(ctx, "kube-system", metav1.GetOptions{})
	if err != nil || ns == nil {
		return ""
	}
	return string(ns.UID)
}

// ClusterIdentity returns the identity of the cluster behind a context. An
// empty name means the current context. A uid that cannot be read is not an
// error: the identity then has an empty UID.
func (c *Client) ClusterIdentity(ctx context.Context, contextName string) (ClusterIdentity, error) {
	if contextName == "" {
		contextName = c.GetCurrentContext()
	}
	id := ClusterIdentity{Context: contextName}
	if !IsDebugClusterContext(contextName) {
		loader := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(c.getLoadingRules(), &clientcmd.ConfigOverrides{})
		raw, err := loader.RawConfig()
		if err != nil {
			return id, err
		}
		found, ok := identityFromConfig(raw, contextName)
		if !ok {
			return id, fmt.Errorf("context %q not found", contextName)
		}
		id = found
	}

	cacheKey := contextName + "\x00" + id.Server
	if uid, ok := clusterUIDCache.Load(cacheKey); ok {
		id.UID = uid.(string)
		return id, nil
	}
	cs, err := c.getClientsetForContext(contextName)
	if err != nil {
		return id, nil
	}
	ctx, cancel := context.WithTimeout(ctx, clusterIdentityTimeout)
	defer cancel()
	id.UID = kubeSystemUID(ctx, cs)
	if id.UID != "" {
		clusterUIDCache.Store(cacheKey, id.UID)
	}
	return id, nil
}

// silentAuth reports whether a context authenticates without a helper
// program. Exec and auth-provider plugins can open a browser or prompt for a
// login, so a cluster search does not start them.
func silentAuth(raw clientcmdapi.Config, contextName string) bool {
	kctx, ok := raw.Contexts[contextName]
	if !ok || kctx == nil {
		return false
	}
	auth, ok := raw.AuthInfos[kctx.AuthInfo]
	if !ok || auth == nil {
		return true
	}
	return auth.Exec == nil && auth.AuthProvider == nil
}

// searchContexts probes the contexts in parallel and returns the first one
// whose kube-system uid equals uid, or "". Probing stops at the first match.
func searchContexts(ctx context.Context, names []string, uid string, probe func(context.Context, string) string) string {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	sem := make(chan struct{}, clusterSearchConcurrency)
	found := make(chan string, len(names))
	var wg sync.WaitGroup
	for _, name := range names {
		wg.Add(1)
		go func(name string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()
			if ctx.Err() != nil {
				return
			}
			if got := probe(ctx, name); got != "" && strings.EqualFold(got, uid) {
				found <- name
			}
		}(name)
	}
	go func() {
		wg.Wait()
		close(found)
	}()
	for name := range found {
		return name
	}
	return ""
}

// FindContextByClusterUID looks for a context of the cluster whose
// kube-system namespace has the given uid. It probes only contexts that
// authenticate without a helper program, and not the contexts in skip. It
// returns "" when no context matches.
func (c *Client) FindContextByClusterUID(ctx context.Context, uid string, skip []string) (string, error) {
	uid = strings.TrimSpace(uid)
	if uid == "" {
		return "", nil
	}
	loader := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(c.getLoadingRules(), &clientcmd.ConfigOverrides{})
	raw, err := loader.RawConfig()
	if err != nil {
		return "", err
	}
	skipped := make(map[string]bool, len(skip))
	for _, name := range skip {
		skipped[name] = true
	}
	names := make([]string, 0, len(raw.Contexts))
	for name := range raw.Contexts {
		if !skipped[name] && silentAuth(raw, name) {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	if len(names) > clusterSearchLimit {
		names = names[:clusterSearchLimit]
	}
	ctx, cancel := context.WithTimeout(ctx, clusterSearchTimeout)
	defer cancel()
	return searchContexts(ctx, names, uid, func(ctx context.Context, name string) string {
		id, err := c.ClusterIdentity(ctx, name)
		if err != nil {
			return ""
		}
		return id.UID
	}), nil
}
