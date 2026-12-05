package k8s

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"kubikles/pkg/debug"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	utilnet "k8s.io/apimachinery/pkg/util/net"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// Kubikles links name a cluster with digests, not with clear names. The
// sender sends the digests and the kube-system uid. The receiver computes the
// same digests for its own contexts and compares them. No server URL and no
// cluster entry name leaves this package.

// LinkIdentity is what a sender puts into a Kubikles link for one context.
type LinkIdentity struct {
	Context string `json:"context"`
	// ServerKey is the digest of the normalized API server URL (see
	// ServerKey). It is "" when the context has no usable server.
	ServerKey string `json:"serverKey"`
	// ClusterKey is the digest of the kubeconfig cluster entry name (see
	// ClusterKey). It is "" when the context names no cluster entry.
	ClusterKey string `json:"clusterKey"`
	// UID is the lowercase uid of the kube-system namespace, or "".
	UID string `json:"uid"`
	// UIDStatus tells why UID is empty: see the UIDStatus constants.
	UIDStatus string `json:"uidStatus"`
}

// LinkContext describes one local context for the receiver of a link. It
// holds digests and flags, never the server URL or the cluster entry name.
type LinkContext struct {
	Name       string `json:"name"`
	ServerKey  string `json:"serverKey"`
	ClusterKey string `json:"clusterKey"`
	// Loopback is true when the server is a loopback or tunnel address.
	Loopback bool `json:"loopback"`
	// WeakServer is true when the server address can point to different
	// clusters on different machines: Loopback, a private, link-local or
	// ULA IP, 0.0.0.0, a single-label host, a .local, .internal,
	// .localhost, .lan or .home.arpa name, or no usable server.
	WeakServer bool `json:"weakServer"`
	// GenericCluster is true when the cluster entry name is a common
	// default (see isGenericClusterName).
	GenericCluster bool `json:"genericCluster"`
	// UniqueCluster is true when the cluster entry name has a shape that a
	// cloud provider makes unique: an EKS ARN or a GKE name (see
	// isUniqueClusterName). Other names are local labels.
	UniqueCluster bool `json:"uniqueCluster"`
	// SilentAuth is true when the context logs in without an exec or
	// auth-provider plugin.
	SilentAuth bool `json:"silentAuth"`
	Current    bool `json:"current"`
}

// ClusterSearchResult is the result of FindContextByClusterUID.
type ClusterSearchResult struct {
	// Context is the matching context, or "" when no context matched.
	Context string `json:"context"`
	// Matches holds every context that matched in the time budget, sorted
	// by name. The caller can prefer one it used recently: the backend does
	// not know the order of use.
	Matches []string `json:"matches"`
	// Probed counts the contexts that were asked for their uid.
	Probed int `json:"probed"`
	// SkippedInteractive counts the contexts left out because they need an
	// exec or auth-provider login.
	SkippedInteractive int `json:"skippedInteractive"`
	// NotProbed counts the contexts left out by the limit or the time budget.
	NotProbed int `json:"notProbed"`
	// TimedOut is true when the time budget ended before all probes ended.
	TimedOut bool `json:"timedOut"`
}

// Values of LinkIdentity.UIDStatus.
const (
	UIDStatusOK          = "ok"
	UIDStatusForbidden   = "forbidden"   // the API server refused to show kube-system (403)
	UIDStatusUnreachable = "unreachable" // any other failure, including a timeout
	UIDStatusSkipped     = "skipped"     // the context needs an exec or auth-provider login, so no probe ran
)

// ErrLinkProbeCanceled is returned by FindContextByClusterUID when
// CancelLinkProbes, a newer search or the app shutdown stops the search.
var ErrLinkProbeCanceled = errors.New("cluster search canceled")

const (
	// clusterIdentityTimeout limits one uid probe of one context.
	clusterIdentityTimeout = 5 * time.Second
	// clusterSearchLimit is the most contexts that one search probes. The
	// search sorts the contexts by name and leaves out the rest.
	clusterSearchLimit = 32
	// clusterSearchConcurrency is the most probes that run at the same time.
	clusterSearchConcurrency = 8
	// clusterSearchTimeout limits one search in total.
	clusterSearchTimeout = 12 * time.Second
	// clusterSearchGrace is how long a search waits for more matches after
	// the first match, so that the pick does not depend on probe speed.
	clusterSearchGrace = 1 * time.Second
	// clusterUIDCacheTTL is how long a found uid and a "forbidden" result
	// stay in the cache. A tunnel on a loopback address can point to a
	// different cluster later, and RBAC can change.
	clusterUIDCacheTTL = 10 * time.Minute
	// clusterUIDUnreachableTTL is how long an "unreachable" result stays in
	// the cache. It is short: a follow does not start exec plugins again and
	// again, but a cluster that comes back is found soon.
	clusterUIDUnreachableTTL = 30 * time.Second
)

// errLinkProbeTimeout is the cause of a probe context whose own time limit
// ended. It tells a slow cluster apart from a probe that the caller stopped.
var errLinkProbeTimeout = errors.New("link probe timed out")

// withProbeTimeout returns a context for one probe with the probe time limit.
func withProbeTimeout(parent context.Context, timeout time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeoutCause(parent, timeout, errLinkProbeTimeout)
}

// linkLimits holds the limits of link probes. Tests change them.
type linkLimits struct {
	probeTimeout  time.Duration
	searchTimeout time.Duration
	searchGrace   time.Duration
	searchLimit   int
	concurrency   int
}

var (
	linkLimitsMu      sync.Mutex
	linkLimitsCurrent = linkLimits{
		probeTimeout:  clusterIdentityTimeout,
		searchTimeout: clusterSearchTimeout,
		searchGrace:   clusterSearchGrace,
		searchLimit:   clusterSearchLimit,
		concurrency:   clusterSearchConcurrency,
	}
)

// currentLinkLimits returns a copy of the limits. Each call site reads them
// once, so goroutines never read the shared value.
func currentLinkLimits() linkLimits {
	linkLimitsMu.Lock()
	defer linkLimitsMu.Unlock()
	return linkLimitsCurrent
}

// setLinkLimits replaces the limits and returns the old ones. Tests use it.
func setLinkLimits(l linkLimits) linkLimits {
	linkLimitsMu.Lock()
	defer linkLimitsMu.Unlock()
	old := linkLimitsCurrent
	linkLimitsCurrent = l
	return old
}

// --- Digests and server classification ---

// NormalizeServerURL returns the canonical form of an API server URL, or ""
// when it is not an http or https URL with a host. It lowers the scheme and
// the host, removes user info, query, fragment, the default port and a
// trailing dot of the host. It keeps IPv6 brackets and the escaped path
// without trailing slashes.
func NormalizeServerURL(server string) string {
	u, err := url.Parse(strings.TrimSpace(server))
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "https" && scheme != "http" {
		return ""
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if host == "" {
		return ""
	}
	port := u.Port()
	if (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
		port = ""
	}
	if strings.Contains(host, ":") {
		// IPv6 literal. A zone needs its percent sign escaped again.
		host = "[" + strings.ReplaceAll(host, "%", "%25") + "]"
	}
	if port != "" {
		host += ":" + port
	}
	return scheme + "://" + host + strings.TrimRight(u.EscapedPath(), "/")
}

// linkDigest returns the first 12 bytes of SHA-256 over domain, a NUL byte and
// value, as lowercase hex. The domain keeps digests of different kinds apart.
func linkDigest(domain, value string) string {
	sum := sha256.Sum256([]byte(domain + "\x00" + value))
	return hex.EncodeToString(sum[:12])
}

// ServerKey returns the link digest of an API server URL, or "" when the URL
// does not normalize (see NormalizeServerURL).
func ServerKey(server string) string {
	normalized := NormalizeServerURL(server)
	if normalized == "" {
		return ""
	}
	return linkDigest("kubikles-link/server", normalized)
}

// ClusterKey returns the link digest of a kubeconfig cluster entry name, or ""
// for an empty name.
func ClusterKey(name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		return ""
	}
	return linkDigest("kubikles-link/cluster", name)
}

// serverHost returns the lowercase host of a server URL without brackets,
// zone or trailing dot, or "" when the URL does not normalize.
func serverHost(server string) string {
	normalized := NormalizeServerURL(server)
	if normalized == "" {
		return ""
	}
	u, err := url.Parse(normalized)
	if err != nil {
		return ""
	}
	return u.Hostname()
}

// parseHostIP returns the IP of an IP literal host, or nil.
func parseHostIP(host string) net.IP {
	if i := strings.IndexByte(host, '%'); i >= 0 {
		host = host[:i]
	}
	return net.ParseIP(host)
}

// isLoopbackHost reports whether a host reaches this machine: localhost and
// *.localhost, 127.0.0.0/8, ::1, IPv4-mapped loopback, the unspecified
// address (0.0.0.0, ::), host.docker.internal and kubernetes.docker.internal.
// Such a server is often a tunnel, so it can point to any cluster.
func isLoopbackHost(host string) bool {
	switch {
	case host == "":
		return false
	case host == "localhost", strings.HasSuffix(host, ".localhost"):
		return true
	case host == "host.docker.internal", host == "kubernetes.docker.internal":
		return true
	}
	ip := parseHostIP(host)
	return ip != nil && (ip.IsLoopback() || ip.IsUnspecified())
}

// cgnatBlock is the shared address space 100.64.0.0/10 (RFC 6598).
var cgnatBlock = &net.IPNet{IP: net.IPv4(100, 64, 0, 0).To4(), Mask: net.CIDRMask(10, 32)}

// weakSuffixes are name suffixes that only resolve inside one network.
var weakSuffixes = []string{".local", ".internal", ".localhost", ".lan", ".home.arpa"}

// isWeakHost reports whether a host can name different servers on different
// machines. An empty host is weak: it identifies nothing.
func isWeakHost(host string) bool {
	if host == "" || isLoopbackHost(host) {
		return true
	}
	if ip := parseHostIP(host); ip != nil {
		return ip.IsPrivate() || ip.IsLinkLocalUnicast() || cgnatBlock.Contains(ip)
	}
	if !strings.Contains(host, ".") {
		return true
	}
	for _, suffix := range weakSuffixes {
		if strings.HasSuffix(host, suffix) {
			return true
		}
	}
	return false
}

// genericClusterNames are cluster entry names that local tools give by
// default. Many machines have a cluster entry with such a name.
var genericClusterNames = map[string]bool{
	"kubernetes":         true,
	"default":            true,
	"local":              true,
	"cluster":            true,
	"minikube":           true,
	"docker-desktop":     true,
	"docker-for-desktop": true,
	"rancher-desktop":    true,
	"orbstack":           true,
	"colima":             true,
	"microk8s-cluster":   true,
	"k3s-default":        true,
}

// isGenericClusterName reports whether a cluster entry name is a common
// default (exact match, case-insensitive) or starts with kind- or k3d-.
func isGenericClusterName(name string) bool {
	name = strings.ToLower(strings.TrimSpace(name))
	if genericClusterNames[name] {
		return true
	}
	return strings.HasPrefix(name, "kind-") || strings.HasPrefix(name, "k3d-")
}

// eksClusterARN matches the ARN of an EKS cluster in the aws, aws-cn and
// aws-us-gov partitions: arn:<partition>:eks:<region>:<account>:cluster/<name>.
var eksClusterARN = regexp.MustCompile(`^arn:aws(-cn|-us-gov)?:eks:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:cluster/[A-Za-z0-9][A-Za-z0-9_-]{0,99}$`)

// gkeClusterName matches the name gcloud gives a GKE cluster entry:
// gke_<project>_<location>_<name>. The project can have a domain prefix
// ("example.com:my-project"). The location is a region or a zone.
var gkeClusterName = regexp.MustCompile(`^gke_([a-z0-9][a-z0-9.-]*[a-z0-9]:)?[a-z][a-z0-9-]{4,28}[a-z0-9]_[a-z]+-[a-z]+[0-9]+(-[a-z])?_[a-z]([a-z0-9-]{0,38}[a-z0-9])?$`)

// isUniqueClusterName reports whether a cluster entry name has a shape that a
// cloud provider makes unique. Two machines with such a name very likely
// mean the same cluster. All other names are local labels.
func isUniqueClusterName(name string) bool {
	name = strings.TrimSpace(name)
	return eksClusterARN.MatchString(name) || gkeClusterName.MatchString(name)
}

// silentAuth reports whether a context logs in without a helper program.
// Exec and auth-provider plugins can open a browser or prompt for a login, so
// link probes do not start them unless the user allows it.
func silentAuth(raw clientcmdapi.Config, contextName string) bool {
	kctx, ok := raw.Contexts[contextName]
	if !ok || kctx == nil {
		return false
	}
	auth, ok := raw.AuthInfos[kctx.AuthInfo]
	if !ok || auth == nil {
		// The context names no user entry, or a missing one. client-go then
		// sends no credentials and runs no plugin, so the login is silent.
		return true
	}
	return auth.Exec == nil && auth.AuthProvider == nil
}

// contextServer returns the server URL of a context, or "".
func contextServer(raw clientcmdapi.Config, kctx *clientcmdapi.Context) string {
	if kctx == nil {
		return ""
	}
	if cluster, ok := raw.Clusters[kctx.Cluster]; ok && cluster != nil {
		return cluster.Server
	}
	return ""
}

// linkContextFor describes one context of a parsed kubeconfig.
func linkContextFor(raw clientcmdapi.Config, name, current string) LinkContext {
	kctx := raw.Contexts[name]
	server := contextServer(raw, kctx)
	host := serverHost(server)
	lc := LinkContext{
		Name:       name,
		ServerKey:  ServerKey(server),
		Loopback:   isLoopbackHost(host),
		WeakServer: isWeakHost(host),
		SilentAuth: silentAuth(raw, name),
		Current:    name == current,
	}
	if kctx != nil {
		lc.ClusterKey = ClusterKey(kctx.Cluster)
		lc.GenericCluster = isGenericClusterName(kctx.Cluster)
		lc.UniqueCluster = isUniqueClusterName(kctx.Cluster)
	}
	return lc
}

// --- UID cache ---

type uidCacheEntry struct {
	uid     string
	status  string
	expires time.Time
}

// clusterUIDCache keeps probe results per context and server key: a found
// uid and "forbidden" for clusterUIDCacheTTL, "unreachable" for
// clusterUIDUnreachableTTL. A "skipped" result is never stored.
var clusterUIDCache = struct {
	sync.Mutex
	entries map[string]uidCacheEntry
	now     func() time.Time
}{entries: map[string]uidCacheEntry{}, now: time.Now}

func uidCacheKey(contextName, serverKey string) string {
	return contextName + "\x00" + serverKey
}

// cachedProbe returns the cached uid and status for key.
func cachedProbe(key string) (string, string, bool) {
	clusterUIDCache.Lock()
	defer clusterUIDCache.Unlock()
	entry, ok := clusterUIDCache.entries[key]
	if !ok {
		return "", "", false
	}
	if !clusterUIDCache.now().Before(entry.expires) {
		delete(clusterUIDCache.entries, key)
		return "", "", false
	}
	return entry.uid, entry.status, true
}

// storeProbe caches a probe result with the time to live of its status.
func storeProbe(key, uid, status string) {
	var ttl time.Duration
	switch {
	case status == UIDStatusOK && uid != "":
		ttl = clusterUIDCacheTTL
	case status == UIDStatusForbidden:
		ttl, uid = clusterUIDCacheTTL, ""
	case status == UIDStatusUnreachable:
		ttl, uid = clusterUIDUnreachableTTL, ""
	default:
		return
	}
	clusterUIDCache.Lock()
	defer clusterUIDCache.Unlock()
	now := clusterUIDCache.now()
	for k, entry := range clusterUIDCache.entries {
		if !now.Before(entry.expires) {
			delete(clusterUIDCache.entries, k)
		}
	}
	clusterUIDCache.entries[key] = uidCacheEntry{uid: uid, status: status, expires: now.Add(ttl)}
}

// resetClusterUIDCache empties the cache and sets its clock. A nil clock
// means time.Now. Tests use it.
func resetClusterUIDCache(now func() time.Time) {
	if now == nil {
		now = time.Now
	}
	clusterUIDCache.Lock()
	defer clusterUIDCache.Unlock()
	clusterUIDCache.entries = map[string]uidCacheEntry{}
	clusterUIDCache.now = now
}

// --- Probes ---

// uidPattern matches the canonical lowercase form of a Kubernetes uid. Links
// carry only uids of this form.
var uidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// normalizeUID returns the lowercase uid, or "" when it is not a UUID.
func normalizeUID(uid string) string {
	uid = strings.ToLower(strings.TrimSpace(uid))
	if !uidPattern.MatchString(uid) {
		return ""
	}
	return uid
}

// readKubeSystemUID returns the lowercase uid of the kube-system namespace.
func readKubeSystemUID(ctx context.Context, cs kubernetes.Interface) (string, error) {
	ns, err := cs.CoreV1().Namespaces().Get(ctx, "kube-system", metav1.GetOptions{})
	if err != nil {
		return "", err
	}
	uid := normalizeUID(string(ns.UID))
	if uid == "" {
		return "", fmt.Errorf("kube-system namespace has no valid uid")
	}
	return uid, nil
}

// classifyProbeError maps a probe error to a UIDStatus value.
func classifyProbeError(err error) string {
	if apierrors.IsForbidden(err) {
		return UIDStatusForbidden
	}
	return UIDStatusUnreachable
}

// probeConnect makes the client of one probe. release drops what the client
// holds (idle connections) after the probe.
type probeConnect func() (cs kubernetes.Interface, release func(), err error)

// probeUID returns the kube-system uid of one context and a UIDStatus value.
// It uses the cache first and caches the result (see storeProbe). connect
// makes the client only on a cache miss. The caller sets the time limit on
// ctx with withProbeTimeout.
func probeUID(ctx context.Context, contextName, serverKey string, connect probeConnect) (string, string) {
	key := uidCacheKey(contextName, serverKey)
	if uid, status, ok := cachedProbe(key); ok {
		return uid, status
	}
	cs, release, err := connect()
	if err != nil {
		debug.LogK8s("Link probe: client setup failed", map[string]interface{}{"context": contextName, "error": err.Error()})
		storeProbe(key, "", UIDStatusUnreachable)
		return "", UIDStatusUnreachable
	}
	defer release()
	uid, err := readKubeSystemUID(ctx, cs)
	if err != nil {
		status := classifyProbeError(err)
		if ctx.Err() != nil && !errors.Is(context.Cause(ctx), errLinkProbeTimeout) {
			// The caller stopped the probe. The result tells nothing about
			// the cluster, so it is not cached.
			debug.LogK8s("Link probe canceled", map[string]interface{}{"context": contextName})
			return "", status
		}
		debug.LogK8s("Link probe failed", map[string]interface{}{"context": contextName, "status": status, "error": err.Error()})
		storeProbe(key, "", status)
		return "", status
	}
	storeProbe(key, uid, UIDStatusOK)
	return uid, UIDStatusOK
}

// linkRESTConfig builds the REST config of a context from a parsed kubeconfig.
// It does not read the kubeconfig files again.
func linkRESTConfig(raw clientcmdapi.Config, contextName string) (*rest.Config, error) {
	config, err := clientcmd.NewNonInteractiveClientConfig(raw, contextName, &clientcmd.ConfigOverrides{}, nil).ClientConfig()
	if err != nil {
		return nil, fmt.Errorf("failed to load config for context %s: %w", contextName, err)
	}
	applyProtobuf(config)
	return config, nil
}

// newProbeClient makes a clientset with a transport of its own. release
// closes the idle connections of that transport, so a probe leaves no open
// connection behind.
func newProbeClient(config *rest.Config) (kubernetes.Interface, func(), error) {
	config = rest.CopyConfig(config)
	if config.Proxy == nil {
		// client-go shares one cached transport per TLS configuration, but it
		// cannot compare functions. A Proxy function (the default one) thus
		// gives this client a transport of its own, and closing its idle
		// connections does not touch other clients.
		config.Proxy = http.ProxyFromEnvironment
	}
	var httpClient *http.Client
	cs, err := newAuthenticatedClient(config, func(c *rest.Config, hc *http.Client) (kubernetes.Interface, error) {
		httpClient = hc
		return kubernetes.NewForConfigAndClient(c, hc)
	})
	release := func() {
		if httpClient != nil {
			utilnet.CloseIdleConnectionsFor(httpClient.Transport)
		}
	}
	if err != nil {
		release()
		return nil, nil, err
	}
	return cs, release, nil
}

// --- Probe contexts ---

// linkProbeState owns the contexts of link probes. All probes derive from
// one scope context. CancelLinkProbes cancels the scope, and the next probe
// makes a new one. A new search cancels the previous search.
type linkProbeState struct {
	mu       sync.Mutex
	base     context.Context // the app context; Background until set
	scope    context.Context
	cancel   context.CancelFunc
	searchID uint64
	search   context.CancelFunc
}

// scopeLocked returns the scope context. The caller holds s.mu.
func (s *linkProbeState) scopeLocked() context.Context {
	if s.scope == nil {
		base := s.base
		if base == nil {
			base = context.Background()
		}
		s.scope, s.cancel = context.WithCancel(base)
	}
	return s.scope
}

func (s *linkProbeState) scopeContext() context.Context {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.scopeLocked()
}

// startSearch cancels the running search and returns the context of a new
// one. The caller calls done when the search ends.
func (s *linkProbeState) startSearch() (ctx context.Context, done func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.search != nil {
		s.search()
	}
	ctx, cancel := context.WithCancel(s.scopeLocked())
	s.searchID++
	id := s.searchID
	s.search = cancel
	return ctx, func() {
		s.mu.Lock()
		if s.searchID == id {
			s.search = nil
		}
		s.mu.Unlock()
		cancel()
	}
}

func (s *linkProbeState) cancelAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cancel != nil {
		s.cancel()
	}
	s.scope, s.cancel, s.search = nil, nil, nil
}

func (s *linkProbeState) setBase(ctx context.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cancel != nil {
		s.cancel()
	}
	s.base = ctx
	s.scope, s.cancel, s.search = nil, nil, nil
}

// SetLinkProbeBase sets the context that all link probes derive from. The app
// passes its own context, so that its end cancels the probes.
func (c *Client) SetLinkProbeBase(ctx context.Context) {
	c.links.setBase(ctx)
}

// CancelLinkProbes cancels every running ProbeClusterUID,
// FindContextByClusterUID and LinkIdentity probe.
func (c *Client) CancelLinkProbes() {
	c.links.cancelAll()
}

// rawKubeconfig parses the kubeconfig files once.
func (c *Client) rawKubeconfig() (clientcmdapi.Config, error) {
	loader := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(c.getLoadingRules(), &clientcmd.ConfigOverrides{})
	return loader.RawConfig()
}

// --- Sender side ---

// LinkIdentity returns the identity of one context for a Kubikles link. The
// current context uses the active clientset, so no new login runs. Another
// context is probed only when it logs in silently; else UIDStatus is
// "skipped" and no network call runs. A uid that cannot be read is not an
// error.
func (c *Client) LinkIdentity(contextName string) (LinkIdentity, error) {
	if contextName == "" {
		return LinkIdentity{}, errors.New("no context is selected")
	}
	if IsDebugClusterContext(contextName) {
		return LinkIdentity{}, errors.New("Kubikles links are not available for the debug cluster")
	}
	raw, err := c.rawKubeconfig()
	if err != nil {
		return LinkIdentity{}, err
	}
	kctx, ok := raw.Contexts[contextName]
	if !ok || kctx == nil {
		return LinkIdentity{}, fmt.Errorf("context %q not found", contextName)
	}
	id := LinkIdentity{
		Context:    contextName,
		ServerKey:  ServerKey(contextServer(raw, kctx)),
		ClusterKey: ClusterKey(kctx.Cluster),
	}
	current := c.GetCurrentContext()
	limits := currentLinkLimits()
	ctx, cancel := withProbeTimeout(c.links.scopeContext(), limits.probeTimeout)
	defer cancel()
	// The active clientset of the current context is already logged in, so
	// its probe needs no new login.
	id.UID, id.UIDStatus = c.probeContextUID(ctx, raw, contextName, id.ServerKey, current, contextName == current)
	return id, nil
}

// probeContextUID probes one context of a parsed kubeconfig. The current
// context uses the active clientset, which is already logged in, so it is
// always probed. Any other context that needs an exec or auth-provider
// plugin is probed only when allowExec is true.
func (c *Client) probeContextUID(ctx context.Context, raw clientcmdapi.Config, contextName, serverKey, current string, allowExec bool) (string, string) {
	if contextName == current {
		return probeUID(ctx, contextName, serverKey, c.activeProbeConnect(contextName))
	}
	if !allowExec && !silentAuth(raw, contextName) {
		return "", UIDStatusSkipped
	}
	return probeUID(ctx, contextName, serverKey, func() (kubernetes.Interface, func(), error) {
		config, err := linkRESTConfig(raw, contextName)
		if err != nil {
			return nil, nil, err
		}
		return newProbeClient(config)
	})
}

// activeProbeConnect connects a probe through the active clientset of a
// context. The clientset stays open: the app owns it.
func (c *Client) activeProbeConnect(contextName string) probeConnect {
	return func() (kubernetes.Interface, func(), error) {
		cs, err := c.getClientsetForContext(contextName)
		return cs, func() {}, err
	}
}

// --- Receiver side ---

// LinkContexts describes every kubeconfig context except the debug cluster,
// sorted by name.
func (c *Client) LinkContexts() ([]LinkContext, error) {
	raw, err := c.rawKubeconfig()
	if err != nil {
		return nil, err
	}
	current := c.GetCurrentContext()
	out := make([]LinkContext, 0, len(raw.Contexts))
	for name, kctx := range raw.Contexts {
		if kctx == nil || IsDebugClusterContext(name) {
			continue
		}
		out = append(out, linkContextFor(raw, name, current))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// ProbeClusterUID returns the lowercase kube-system uid of a context, or ""
// when it cannot be read. When allowExec is false and the context needs an
// exec or auth-provider plugin, it returns "" and makes no network call. It
// returns an error only when the kubeconfig does not load or does not have
// the context. CancelLinkProbes cancels it.
func (c *Client) ProbeClusterUID(contextName string, allowExec bool) (string, error) {
	if IsDebugClusterContext(contextName) {
		return "", fmt.Errorf("context %q not found", contextName)
	}
	raw, err := c.rawKubeconfig()
	if err != nil {
		return "", err
	}
	kctx, ok := raw.Contexts[contextName]
	if !ok || kctx == nil {
		return "", fmt.Errorf("context %q not found", contextName)
	}
	limits := currentLinkLimits()
	ctx, cancel := withProbeTimeout(c.links.scopeContext(), limits.probeTimeout)
	defer cancel()
	uid, _ := c.probeContextUID(ctx, raw, contextName, ServerKey(contextServer(raw, kctx)), c.GetCurrentContext(), allowExec)
	return uid, nil
}

// FindContextByClusterUID looks for a context of the cluster whose
// kube-system namespace has the given uid. It probes only contexts that log
// in silently and are not in skip, in name order, at most
// clusterSearchLimit of them, clusterSearchConcurrency at once, for at most
// clusterSearchTimeout. After the first match it waits at most
// clusterSearchGrace for other matches. Then it picks the current context if
// it matched, else the first match by name. A new search cancels the running
// one. A canceled search returns ErrLinkProbeCanceled.
func (c *Client) FindContextByClusterUID(uid string, skip []string) (ClusterSearchResult, error) {
	res := ClusterSearchResult{Matches: []string{}}
	uid = strings.TrimSpace(uid)
	if uid == "" {
		return res, nil
	}
	if uid = normalizeUID(uid); uid == "" {
		return res, errors.New("cluster uid is not a valid uid")
	}
	raw, err := c.rawKubeconfig()
	if err != nil {
		return res, err
	}
	limits := currentLinkLimits()
	skipped := make(map[string]bool, len(skip))
	for _, name := range skip {
		skipped[name] = true
	}
	current := c.GetCurrentContext()
	names := make([]string, 0, len(raw.Contexts))
	for name, kctx := range raw.Contexts {
		if kctx == nil || skipped[name] || IsDebugClusterContext(name) {
			continue
		}
		// The current context is already logged in: its probe starts no login.
		if name != current && !silentAuth(raw, name) {
			res.SkippedInteractive++
			continue
		}
		names = append(names, name)
	}
	sort.Strings(names)
	if len(names) > limits.searchLimit {
		res.NotProbed = len(names) - limits.searchLimit
		names = names[:limits.searchLimit]
	}

	// Build the REST configs here, one after the other, from the one parsed
	// kubeconfig. The probes then share no kubeconfig state.
	type target struct {
		serverKey string
		config    *rest.Config
		err       error
	}
	targets := make(map[string]target, len(names))
	for _, name := range names {
		if name == current {
			targets[name] = target{serverKey: ServerKey(contextServer(raw, raw.Contexts[name]))}
			continue
		}
		t := target{serverKey: ServerKey(contextServer(raw, raw.Contexts[name]))}
		t.config, t.err = linkRESTConfig(raw, name)
		targets[name] = t
	}

	searchCtx, done := c.links.startSearch()
	defer done()
	ctx, cancel := context.WithTimeout(searchCtx, limits.searchTimeout)
	defer cancel()
	out := searchContexts(ctx, names, uid, current, limits, func(ctx context.Context, name string) string {
		t := targets[name]
		connect := func() (kubernetes.Interface, func(), error) {
			if t.err != nil {
				return nil, nil, t.err
			}
			return newProbeClient(t.config)
		}
		if name == current {
			connect = c.activeProbeConnect(name)
		}
		got, _ := probeUID(ctx, name, t.serverKey, connect)
		return got
	})
	res.Context = out.context
	if out.matches != nil {
		res.Matches = out.matches
	}
	res.Probed = out.probed
	res.NotProbed += out.notProbed
	res.TimedOut = out.timedOut
	canceled := searchCtx.Err() != nil
	debug.LogK8s("Link cluster search", map[string]interface{}{
		"matched":            res.Context != "",
		"probed":             res.Probed,
		"skippedInteractive": res.SkippedInteractive,
		"notProbed":          res.NotProbed,
		"timedOut":           res.TimedOut,
		"canceled":           canceled,
	})
	if canceled {
		return res, ErrLinkProbeCanceled
	}
	return res, nil
}

// searchOutcome is the result of searchContexts.
type searchOutcome struct {
	context   string
	matches   []string
	probed    int
	notProbed int
	timedOut  bool
}

// searchContexts probes the contexts in parallel, at most limits.concurrency
// at once, each for at most limits.probeTimeout. probe returns the uid of a
// context or "". After the first match the search waits at most
// limits.searchGrace for other matches; a match of preferred ends it at
// once. It picks preferred if it matched, else the first match by name. It
// does not wait for probes that still run: it cancels their context and
// returns. A panic in a probe counts as a failed probe.
func searchContexts(ctx context.Context, names []string, uid, preferred string, limits linkLimits, probe func(context.Context, string) string) searchOutcome {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	type result struct {
		name    string
		matched bool
	}
	concurrency := limits.concurrency
	if concurrency < 1 {
		concurrency = 1
	}
	sem := make(chan struct{}, concurrency)
	results := make(chan result, len(names)) // buffered: a late probe never blocks

	// started counts probes that began. After closed is set, no probe begins,
	// so the count is final.
	var mu sync.Mutex
	started := 0
	closed := false
	begin := func() bool {
		mu.Lock()
		defer mu.Unlock()
		if closed || ctx.Err() != nil {
			return false
		}
		started++
		return true
	}

	for _, name := range names {
		go func(name string) {
			matched := false
			defer func() {
				if r := recover(); r != nil {
					log.Printf("[Links] probe of context %q panicked: %v", name, r)
					matched = false
				}
				results <- result{name: name, matched: matched}
			}()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()
			if !begin() {
				return
			}
			probeCtx, probeCancel := withProbeTimeout(ctx, limits.probeTimeout)
			defer probeCancel()
			got := probe(probeCtx, name)
			matched = got != "" && strings.EqualFold(got, uid)
		}(name)
	}

	var matches []string
	var timer *time.Timer
	var grace <-chan time.Time
	timedOut := false
	remaining := len(names)
	record := func(r result) bool {
		remaining--
		if !r.matched {
			return false
		}
		matches = append(matches, r.name)
		if timer == nil {
			timer = time.NewTimer(limits.searchGrace)
			grace = timer.C
		}
		return r.name == preferred && preferred != ""
	}
wait:
	for remaining > 0 {
		select {
		case r := <-results:
			if record(r) {
				break wait
			}
		case <-grace:
			break wait
		case <-ctx.Done():
			timedOut = errors.Is(ctx.Err(), context.DeadlineExceeded)
			break wait
		}
	}
	// Take results that arrived at the same time.
drain:
	for remaining > 0 {
		select {
		case r := <-results:
			record(r)
		default:
			break drain
		}
	}
	if timer != nil {
		timer.Stop()
	}

	mu.Lock()
	closed = true
	probed := started
	mu.Unlock()

	out := searchOutcome{probed: probed, notProbed: len(names) - probed, timedOut: timedOut}
	sort.Strings(matches)
	out.matches = matches
	for _, name := range matches {
		if name == preferred {
			out.context = name
			return out
		}
	}
	if len(matches) > 0 {
		out.context = matches[0]
	}
	return out
}
