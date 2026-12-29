package k8s

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"kubikles/pkg/debug"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	"k8s.io/client-go/util/homedir"
	metricsclientset "k8s.io/metrics/pkg/client/clientset/versioned"
)

// ErrRequestCancelled is returned when a request was canceled
var ErrRequestCancelled = errors.New("request canceled")

// isCancelledError checks if an error is a context cancellation or deadline exceeded
func isCancelledError(err error) bool {
	return errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)
}

// ptr returns a pointer to the given value. Used for optional fields in K8s API structs.
func ptr[T any](v T) *T {
	return &v
}

// defaultPageSize is the number of items per page for paginated list requests.
// 1000 is a good balance between minimizing round-trips and keeping responses manageable.
const defaultPageSize int64 = 1000

// paginatedList fetches all items using the Kubernetes API pagination mechanism.
// It accumulates results across pages and optionally reports progress.
//
// When onProgress is nil, it performs a single unbounded List call (no Limit set)
// which allows the API server to serve from the watch cache for maximum performance.
// When onProgress is provided, it uses pagination with Limit to enable progress tracking.
func paginatedList[T any](
	ctx context.Context,
	resourceType string,
	pageSize int64,
	fetchPage func(ctx context.Context, opts metav1.ListOptions) (items []T, continueToken string, remaining *int64, err error),
	onProgress func(loaded, total int),
) ([]T, error) {
	start := time.Now()

	// Fast path: no progress callback → single unbounded List (watch-cache friendly)
	if onProgress == nil {
		items, _, _, err := fetchPage(ctx, metav1.ListOptions{})
		if err != nil {
			if debug.IsEnabled() {
				debug.LogK8s("paginatedList fast-path error", map[string]interface{}{"resource": resourceType, "duration": time.Since(start).String(), "error": err.Error()})
			}
			return nil, err
		}
		stripManagedFields(items)
		reportListOutcome(ctx, len(items), false)
		if debug.IsEnabled() {
			debug.LogK8s("paginatedList fast-path", map[string]interface{}{"resource": resourceType, "items": len(items), "duration": time.Since(start).String()})
		}
		return items, nil
	}

	// Paginated path: use Limit to enable progress tracking
	var allItems []T
	opts := metav1.ListOptions{Limit: pageSize}
	pages := 0
	emittedAny, emitMissed := false, false

	for {
		// Check context before each page
		if err := ctx.Err(); err != nil {
			return nil, err
		}

		items, continueToken, remaining, err := fetchPage(ctx, opts)
		if err != nil {
			if debug.IsEnabled() {
				debug.LogK8s("paginatedList page error", map[string]interface{}{"resource": resourceType, "page": pages + 1, "duration": time.Since(start).String(), "error": err.Error()})
			}
			return nil, err
		}
		pages++
		stripManagedFields(items)

		allItems = append(allItems, items...)
		// A single-page response is already ready to return; avoid sending it twice.
		if pages > 1 || continueToken != "" {
			if emitListPage(ctx, items, len(allItems), remaining, continueToken != "") {
				emittedAny = true
			} else {
				emitMissed = true
			}
		}

		// Report progress
		total := len(allItems)
		if remaining != nil {
			total = len(allItems) + int(*remaining)
		}
		onProgress(len(allItems), total)

		// No more pages
		if continueToken == "" {
			break
		}

		opts.Continue = continueToken
	}

	// A page that failed to reach the observer means it does not hold the whole
	// list, so the full array must be returned after all.
	streamed := emittedAny && !emitMissed
	loaded := len(allItems)
	reportListOutcome(ctx, loaded, streamed)
	if streamed {
		// The observer already holds every page, including the first; returning
		// the array too would ship the whole list over the bridge twice. The
		// caller learns that this happened from the outcome.
		allItems = nil
	}
	if debug.IsEnabled() {
		debug.LogK8s("paginatedList complete", map[string]interface{}{"resource": resourceType, "items": loaded, "pages": pages, "duration": time.Since(start).String()})
	}
	return allItems, nil
}

type Client struct {
	clientset               kubernetes.Interface
	metricsClient           metricsclientset.Interface
	metricsSnap             metricsSnapshots               // short-lived shared lists behind GetNodeMetrics/GetPodMetrics
	storeReader             atomic.Pointer[storeReaderBox] // warm-store reader for non-UI lists (SetStoreReader)
	configLoading           clientcmd.ClientConfig
	currentContext          string
	metricsClusterID        string
	metricsClientGeneration uint64
	mu                      sync.RWMutex
	lifetime                context.Context // A detached window can go away before the API deadline.
	apiTimeout              time.Duration
	warmupDone              chan struct{} // Closed when connection warmup completes
	warmupLimit             time.Duration
	checkTimeout            time.Duration
	checkOverrides          map[string]time.Duration

	// HTTP protocol settings
	// When true, forces HTTP/1.1 instead of HTTP/2. HTTP/1.1 opens multiple TCP
	// connections for parallel requests, avoiding HTTP/2 flow control bottlenecks.
	forceHTTP1 bool

	// Client pool for rotating connections. Each clientset has its own HTTP/2
	// connection, so rotating between them provides better parallelism.
	clientPool     []kubernetes.Interface
	clientPoolSize int
	clientPoolIdx  uint64 // atomic counter for round-robin

	// Additional kubeconfig file paths beyond the default ~/.kube/config
	extraKubeconfigPaths []string

	// Contexts of Kubikles link probes (see identity.go)
	links linkProbeState
}

// DefaultAPITimeout is the default timeout for Kubernetes API calls
const DefaultAPITimeout = 60 * time.Second

// SetAPITimeout sets the timeout for Kubernetes API calls
func (c *Client) SetAPITimeout(timeout time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.apiTimeout = timeout
}

// SetForceHTTP1 enables or disables forcing HTTP/1.1 instead of HTTP/2.
// HTTP/1.1 opens multiple connections for parallel requests, avoiding
// HTTP/2 single-connection bottlenecks. Requires reconnect to take effect.
func (c *Client) SetForceHTTP1(enabled bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.forceHTTP1 = enabled
	log.Printf("[K8s Client] Force HTTP/1.1: %v", enabled)
}

// SetClientPoolSize sets the number of clientsets in the rotation pool.
// More clients = more parallel HTTP/2 connections. Set to 0 to disable pooling.
// Requires reconnect to take effect.
func (c *Client) SetClientPoolSize(size int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.clientPoolSize = size
	log.Printf("[K8s Client] Client pool size: %d", size)
}

// SetExtraKubeconfigPaths sets additional kubeconfig file paths to merge contexts from.
func (c *Client) SetExtraKubeconfigPaths(paths []string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.extraKubeconfigPaths = paths
}

// getLoadingRules builds ClientConfigLoadingRules that include all kubeconfig paths.
func (c *Client) getLoadingRules() *clientcmd.ClientConfigLoadingRules {
	home := homedir.HomeDir()
	primary := filepath.Join(home, ".kube", "config")

	c.mu.RLock()
	extra := append([]string(nil), c.extraKubeconfigPaths...)
	c.mu.RUnlock()

	if len(extra) == 0 {
		return &clientcmd.ClientConfigLoadingRules{ExplicitPath: primary}
	}

	// Use Precedence instead of ExplicitPath to merge multiple files
	allPaths := append([]string{primary}, extra...)
	return &clientcmd.ClientConfigLoadingRules{Precedence: allPaths}
}

// KubeconfigPaths returns the kubeconfig files in client loading order.
func (c *Client) KubeconfigPaths() []string {
	return c.getLoadingRules().GetLoadingPrecedence()
}

// contextWithTimeout returns a context with the configured API timeout
func (c *Client) contextWithTimeout() (context.Context, context.CancelFunc) {
	c.mu.RLock()
	timeout := c.apiTimeout
	c.mu.RUnlock()
	if timeout == 0 {
		timeout = DefaultAPITimeout
	}
	parent := c.lifetime
	if parent == nil {
		parent = context.Background()
	}
	return context.WithTimeout(parent, timeout)
}

// NodeMetrics represents CPU/Memory usage for a node
type NodeMetrics struct {
	Name         string `json:"name"`
	CPUUsage     int64  `json:"cpuUsage"`     // millicores
	MemoryUsage  int64  `json:"memoryUsage"`  // bytes
	CPUCapacity  int64  `json:"cpuCapacity"`  // millicores
	MemCapacity  int64  `json:"memCapacity"`  // bytes
	CPURequested int64  `json:"cpuRequested"` // millicores (sum of pod requests)
	MemRequested int64  `json:"memRequested"` // bytes (sum of pod requests)
	CPUCommitted int64  `json:"cpuCommitted"` // millicores (sum of max(usage, effective request) per pod)
	MemCommitted int64  `json:"memCommitted"` // bytes (sum of max(usage, effective request) per pod)
	PodCount     int64  `json:"podCount"`     // number of running pods on node
	PodCapacity  int64  `json:"podCapacity"`  // max pods allowed on node
}

// NodeMetricsResult wraps the metrics response with availability status
type NodeMetricsResult struct {
	Listed         int           `json:"listed,omitempty"`
	OldestSampleAt int64         `json:"oldestSampleAt,omitempty"`
	Source         string        `json:"source,omitempty"`
	SourceLabel    string        `json:"sourceLabel,omitempty"`
	Available      bool          `json:"available"`
	Metrics        []NodeMetrics `json:"metrics"`
	Error          string        `json:"error,omitempty"`
}

// PodMetrics represents CPU/Memory usage for a pod relative to its node
type PodMetrics struct {
	Namespace       string `json:"namespace"`
	Name            string `json:"name"`
	NodeName        string `json:"nodeName"`
	CPUUsage        int64  `json:"cpuUsage"`        // millicores
	MemoryUsage     int64  `json:"memoryUsage"`     // bytes
	CPURequested    int64  `json:"cpuRequested"`    // millicores
	MemRequested    int64  `json:"memRequested"`    // bytes
	CPUCommitted    int64  `json:"cpuCommitted"`    // millicores (max of usage, request)
	MemCommitted    int64  `json:"memCommitted"`    // bytes (max of usage, request)
	NodeCPUCapacity int64  `json:"nodeCpuCapacity"` // millicores
	NodeMemCapacity int64  `json:"nodeMemCapacity"` // bytes
}

// PodMetricsResult wraps the pod metrics response
type PodMetricsResult struct {
	Listed         int          `json:"listed,omitempty"`
	OldestSampleAt int64        `json:"oldestSampleAt,omitempty"`
	Source         string       `json:"source,omitempty"`
	SourceLabel    string       `json:"sourceLabel,omitempty"`
	Available      bool         `json:"available"`
	Metrics        []PodMetrics `json:"metrics"`
	Error          string       `json:"error,omitempty"`
}

func NewClient() (*Client, error) {
	return NewClientForContext("", nil)
}

// NewClientForContext loads the requested context directly. The default file
// need not contain the context or have a usable current-context.
func NewClientForContext(name string, extraPaths []string) (*Client, error) {
	c := &Client{extraKubeconfigPaths: append([]string(nil), extraPaths...)}
	return c.initializeContext(name)
}

// NewContextClient uses this client's kubeconfig sources and transport
// settings, but owns its clientsets, current context, probes and caches.
// HTTP/1 and connection pooling must be set before the first load.
func (c *Client) NewContextClient(ctx context.Context, name string) (*Client, error) {
	c.mu.RLock()
	client := &Client{
		lifetime:             ctx,
		apiTimeout:           c.apiTimeout,
		checkTimeout:         c.checkTimeout,
		checkOverrides:       maps.Clone(c.checkOverrides),
		extraKubeconfigPaths: append([]string(nil), c.extraKubeconfigPaths...),
		forceHTTP1:           c.forceHTTP1,
		clientPoolSize:       c.clientPoolSize,
	}
	c.mu.RUnlock()
	return client.initializeContext(name)
}

func (c *Client) initializeContext(name string) (*Client, error) {
	if IsDebugClusterContext(name) {
		if err := c.SwitchContext(name); err != nil {
			return nil, err
		}
		return c, nil
	}
	if err := c.loadConfig(name); err != nil {
		return nil, err
	}
	return c, nil
}

func (c *Client) loadConfig(contextName string) error {
	c.mu.RLock()
	forceHTTP1 := c.forceHTTP1
	clientPoolSize := c.clientPoolSize
	c.mu.RUnlock()

	loadingRules := c.getLoadingRules()
	configOverrides := &clientcmd.ConfigOverrides{}

	if contextName != "" {
		configOverrides.CurrentContext = contextName
	}

	configLoading := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(loadingRules, configOverrides)

	config, err := configLoading.ClientConfig()
	if err != nil {
		return fmt.Errorf("failed to load client config: %w", err)
	}

	applyHTTPProtocolSettings(config, forceHTTP1)
	applyProtobuf(config)

	clientset, err := newAuthenticatedClient(config, kubernetes.NewForConfigAndClient)
	if err != nil {
		return fmt.Errorf("failed to create clientset: %w", err)
	}

	// Create additional client connections for rotation (improves parallelism)
	var clientPool []kubernetes.Interface
	if clientPoolSize > 0 {
		clientPool = make([]kubernetes.Interface, clientPoolSize)
		for i := 0; i < clientPoolSize; i++ {
			// Create a fresh config for each pool member to ensure separate connections
			poolConfig, err := configLoading.ClientConfig()
			if err != nil {
				return fmt.Errorf("failed to load pool client config: %w", err)
			}
			applyHTTPProtocolSettings(poolConfig, forceHTTP1)
			applyProtobuf(poolConfig)
			poolCs, err := newAuthenticatedClient(poolConfig, kubernetes.NewForConfigAndClient)
			if err != nil {
				return fmt.Errorf("failed to create pool clientset %d: %w", i, err)
			}
			clientPool[i] = poolCs
		}
		log.Printf("[K8s Client] Created %d additional client connections (%d total)", clientPoolSize, clientPoolSize+1)
	}

	rawConfig, err := configLoading.RawConfig()
	if err != nil {
		return fmt.Errorf("failed to load raw client config: %w", err)
	}
	effectiveContext := rawConfig.CurrentContext
	if contextName != "" {
		effectiveContext = contextName
	}
	if effectiveContext == "" {
		return fmt.Errorf("failed to determine current context")
	}

	// Publish all context-derived state together only after every fallible step succeeds.
	c.mu.Lock()
	c.configLoading = configLoading
	c.clientset = clientset
	c.metricsClient = nil // Reset metrics client so it's recreated for the new context
	c.clientPool = clientPool
	c.clientPoolIdx = 0
	c.currentContext = effectiveContext
	c.metricsClientGeneration++
	c.metricsClusterID = ServerKey(config.Host)
	if cc := rawConfig.Contexts[effectiveContext]; cc != nil {
		c.metricsClusterID += ClusterKey(cc.Cluster)
	}
	c.mu.Unlock()

	return nil
}

func applyHTTPProtocolSettings(config *rest.Config, forceHTTP1 bool) {
	if !forceHTTP1 {
		return
	}

	// Force HTTP/1.1 by disabling HTTP/2 ALPN negotiation.
	if config.TLSClientConfig.NextProtos == nil {
		config.TLSClientConfig.NextProtos = []string{"http/1.1"}
	}
	// Also need to disable HTTP/2 at the transport level.
	config.WrapTransport = func(rt http.RoundTripper) http.RoundTripper {
		if t, ok := rt.(*http.Transport); ok {
			t.TLSNextProto = make(map[string]func(authority string, c *tls.Conn) http.RoundTripper)
			t.ForceAttemptHTTP2 = false
		}
		return rt
	}
	log.Printf("[K8s Client] Using HTTP/1.1 (HTTP/2 disabled)")
}

const (
	protobufContentType = "application/vnd.kubernetes.protobuf"
	jsonContentType     = "application/json"

	// rawJSONAccept is what a RESTClient sends by default (JSON, any fallback).
	// Raw proxy requests that do not return Kubernetes objects set it explicitly
	// because the protobuf-configured typed clientset would otherwise advertise
	// protobuf first.
	rawJSONAccept = "application/json, */*"
)

// protobufDisabled reports whether the user opted out of protobuf transport.
// Some access proxies and API gateways only pass JSON through.
func protobufDisabled() bool {
	switch strings.ToLower(os.Getenv("KUBIKLES_DISABLE_PROTOBUF")) {
	case "1", "true", "yes":
		return true
	}
	return false
}

// applyProtobuf switches a rest.Config to the Kubernetes protobuf wire format.
// It must only be applied to configs that build a typed kubernetes.Clientset:
// the dynamic, metrics, apiextensions and SPDY clients decode unstructured JSON
// (or custom resources) and must keep negotiating JSON. Every one of those is
// built from its own freshly loaded rest.Config, never from the typed one, so
// the setting cannot leak. JSON stays in the Accept list as a fallback for
// servers or aggregated APIs without protobuf support.
func applyProtobuf(config *rest.Config) {
	if config == nil || protobufDisabled() {
		return
	}
	config.ContentType = protobufContentType
	config.AcceptContentTypes = protobufContentType + "," + jsonContentType
}

// SetConnectionTestTimeouts configures the lightweight check on subsequent
// context switches. The timeout for a running check stays fixed.
func (c *Client) SetConnectionTestTimeouts(seconds int, overrides map[string]int) {
	if seconds < 1 || seconds > 30 {
		seconds = 5
	}
	byContext := make(map[string]time.Duration, len(overrides))
	for name, value := range overrides {
		if name != "" && value >= 1 && value <= 30 {
			byContext[name] = time.Duration(value) * time.Second
		}
	}
	c.mu.Lock()
	c.checkTimeout = time.Duration(seconds) * time.Second
	c.checkOverrides = byContext
	c.mu.Unlock()
}

func (c *Client) checkTimeoutLocked(name string) time.Duration {
	if override := c.checkOverrides[name]; override > 0 {
		return override
	}
	if c.checkTimeout > 0 {
		return c.checkTimeout
	}
	return 5 * time.Second
}

func (c *Client) SwitchContext(contextName string) error {
	if IsDebugClusterContext(contextName) {
		if err := c.switchToDebugCluster(); err != nil {
			return err
		}
		// Warmup is instant for debug cluster
		c.mu.Lock()
		ch := make(chan struct{})
		close(ch)
		c.warmupDone = ch
		c.mu.Unlock()
		return nil
	}

	if err := c.loadConfig(contextName); err != nil {
		return err
	}

	// Create a new warmup channel
	c.mu.Lock()
	c.warmupDone = make(chan struct{})
	warmupChan := c.warmupDone
	limit := c.checkTimeoutLocked(contextName)
	c.warmupLimit = limit
	cs := c.clientset
	c.mu.Unlock()

	// Warm up the connection by making a lightweight API call in the background.
	// This triggers TLS handshake, auth token fetch, and connection pooling
	// so subsequent requests are fast.
	go func() {
		defer close(warmupChan)
		start := time.Now()
		if cs == nil {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), limit)
		defer cancel()
		// RESTClient().Get() is a lightweight call that warms up the connection
		err := cs.CoreV1().RESTClient().Get().AbsPath("/api/v1").Do(ctx).Error()
		log.Printf("[Warmup] Connection warmup took %v, err=%v", time.Since(start), err)
	}()

	return nil
}

// WaitForWarmup waits at most the timeout captured when the check began.
func (c *Client) WaitForWarmup() {
	c.mu.RLock()
	warmupChan := c.warmupDone
	limit := c.warmupLimit
	c.mu.RUnlock()

	if warmupChan == nil {
		return
	}

	select {
	case <-warmupChan:
		// Warmup completed
	case <-time.After(limit):
		// Timeout waiting for warmup
		log.Printf("[Warmup] Timeout waiting for warmup to complete")
	}
}

// ContextWithExtraPaths snapshots the active context and the ordered files
// used in addition to ~/.kube/config for a subprocess.
func (c *Client) ContextWithExtraPaths() (string, []string) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.currentContext, append([]string(nil), c.extraKubeconfigPaths...)
}

func (c *Client) GetCurrentContext() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.currentContext
}

// TestConnection performs a quick connectivity check to the cluster.
// Returns nil if the cluster is reachable, or an error describing the failure.
// Use a short timeout (e.g., 5 seconds) for fast feedback on unreachable clusters.
func (c *Client) TestConnection(ctx context.Context) error {
	if IsDebugClusterContext(c.GetCurrentContext()) {
		return nil // debug cluster is always "connected"
	}

	cs, err := c.getClientset()
	if err != nil {
		return fmt.Errorf("failed to get clientset: %w", err)
	}

	// Use RESTClient with context for proper timeout control
	// Hits /api which is lightweight and respects the context deadline
	err = cs.CoreV1().RESTClient().Get().AbsPath("/api").Do(ctx).Error()
	if err != nil {
		return fmt.Errorf("cluster unreachable: %w", err)
	}

	return nil
}

func (c *Client) ListContexts() ([]string, error) {
	// Use a fresh loader each call to pick up externally added/removed contexts.
	// The shared c.configLoading may cache internal state after ClientConfig() is called.
	loader := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(
		c.getLoadingRules(), &clientcmd.ConfigOverrides{},
	)
	rawConfig, err := loader.RawConfig()
	if err != nil {
		return nil, err
	}
	contexts := make([]string, 0, len(rawConfig.Contexts)+1)
	for name := range rawConfig.Contexts {
		contexts = append(contexts, name)
	}
	if DebugClusterContextName != "" {
		contexts = append(contexts, DebugClusterContextName)
	}
	return contexts, nil
}

// --- Resources ---

func (c *Client) getClientset() (kubernetes.Interface, error) {
	c.mu.RLock()
	pool := c.clientPool
	mainCs := c.clientset
	c.mu.RUnlock()

	if mainCs == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}

	// If pool is configured, rotate among main client + pool clients
	if len(pool) > 0 {
		idx := atomic.AddUint64(&c.clientPoolIdx, 1)
		totalClients := uint64(len(pool) + 1) //nolint:gosec // pool size is small, safe conversion
		selected := idx % totalClients
		if selected == 0 {
			return mainCs, nil
		}
		return pool[selected-1], nil
	}

	return mainCs, nil
}

// RuntimeObjectToMap converts a runtime.Object to a map[string]interface{}.
// The watch path no longer uses it (see EncodeWatchObject); it remains for
// callers that need to inspect arbitrary fields.
func RuntimeObjectToMap(obj interface{}) (map[string]interface{}, error) {
	// If it's already an unstructured object, get the map directly
	if u, ok := obj.(*unstructured.Unstructured); ok {
		return u.Object, nil
	}

	// A plain JSON round trip yields the same map as the previous YAML detour
	// (numbers decode as float64) without the two extra YAML conversions.
	data, err := json.Marshal(obj)
	if err != nil {
		return nil, fmt.Errorf("failed to marshal object: %w", err)
	}

	var result map[string]interface{}
	if err := json.Unmarshal(data, &result); err != nil {
		return nil, fmt.Errorf("failed to unmarshal to map: %w", err)
	}

	return result, nil
}

func (c *Client) getClientForContext(contextName string) (kubernetes.Interface, error) {
	if IsDebugClusterContext(contextName) {
		return GetDebugClusterClientset()
	}

	c.mu.RLock()
	if contextName == "" || contextName == c.currentContext {
		defer c.mu.RUnlock()
		if c.clientset == nil {
			return nil, fmt.Errorf("k8s client not initialized")
		}
		return c.clientset, nil
	}
	c.mu.RUnlock()

	// Create a temporary config for the requested context
	// We don't want to lock here as loadConfig does, but we are creating a new config
	// entirely separate from the struct's state.
	// Actually, we can reuse the loading logic but we need to be careful not to modify c.configLoading
	// if it's shared.
	// Simplest way: create a new loader.

	loadingRules := c.getLoadingRules()
	configOverrides := &clientcmd.ConfigOverrides{CurrentContext: contextName}

	configLoader := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(loadingRules, configOverrides)
	config, err := configLoader.ClientConfig()
	if err != nil {
		return nil, fmt.Errorf("failed to load client config for context %s: %w", contextName, err)
	}
	applyProtobuf(config)

	return newAuthenticatedClient(config, kubernetes.NewForConfigAndClient)
}

func (c *Client) GetRestConfigForContext(contextName string) (*rest.Config, error) {
	if IsDebugClusterContext(contextName) {
		return nil, fmt.Errorf("no REST config for debug cluster (exec/port-forward/logs are not supported)")
	}

	loadingRules := c.getLoadingRules()

	configOverrides := &clientcmd.ConfigOverrides{}
	if contextName != "" {
		configOverrides.CurrentContext = contextName
	}

	configLoader := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(loadingRules, configOverrides)
	return configLoader.ClientConfig()
}

func (c *Client) getClientsetForContext(contextName string) (kubernetes.Interface, error) {
	if IsDebugClusterContext(contextName) {
		return GetDebugClusterClientset()
	}

	c.mu.RLock()
	currentCtx := c.currentContext
	cs := c.clientset
	c.mu.RUnlock()

	if contextName == "" || contextName == currentCtx {
		if cs == nil {
			return nil, fmt.Errorf("k8s client not initialized")
		}
		return cs, nil
	}

	// Need to create a new client for different context
	loadingRules := c.getLoadingRules()
	configOverrides := &clientcmd.ConfigOverrides{CurrentContext: contextName}

	clientConfig := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(loadingRules, configOverrides)
	config, err := clientConfig.ClientConfig()
	if err != nil {
		return nil, fmt.Errorf("failed to load config for context %s: %w", contextName, err)
	}
	applyProtobuf(config)

	return newAuthenticatedClient(config, kubernetes.NewForConfigAndClient)
}
