package app

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"kubikles/pkg/k8s"
	"kubikles/pkg/rows"
)

// List overlays use the same live resolver as the UI. Poll only while the
// window is visible and a view subscribes to the source.

const defaultMetricsPollInterval = 30 * time.Second

// metricsOverlayConfig is the part of the user's settings the pollers need.
type metricsOverlayConfig struct {
	preferredSource string // auto, k8s, prometheus
	pollInterval    time.Duration
}

// overlaySources owns the hub, the poller and the settings behind them.
type overlaySources struct {
	hub    *rows.OverlayHub
	poller *rows.OverlayPoller

	visible atomic.Bool

	mu          sync.Mutex
	cfg         metricsOverlayConfig
	podMetrics  func(string, string) (*k8s.PodMetricsResult, error)
	nodeMetrics func(string, string) (*k8s.NodeMetricsResult, error)
	// isCurrent reports whether contextName is the context the backend calls act on. The metrics
	// calls use the current client, so a poll of another context must not run them.
	isCurrent func(contextName string) bool
}

func newOverlaySources() *overlaySources {
	o := &overlaySources{
		hub: rows.NewOverlayHub(nil),
		cfg: metricsOverlayConfig{preferredSource: "auto", pollInterval: defaultMetricsPollInterval},
	}
	o.visible.Store(true)
	o.poller = rows.NewOverlayPoller(rows.PollerConfig{
		Hub:      o.hub,
		Interval: o.interval,
		Visible:  o.visible.Load,
	})
	o.poller.Register(rows.OverlayPodMetrics, o.fetchPods)
	o.poller.Register(rows.OverlayNodeMetrics, o.fetchNodes)
	o.poller.Register(rows.OverlayNamespaceMetrics, o.fetchNamespaces)
	return o
}

func (o *overlaySources) interval() time.Duration {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.cfg.pollInterval
}

func (o *overlaySources) config() metricsOverlayConfig {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.cfg
}

// setConfig applies the user's settings; the loops re-read them at once.
func (o *overlaySources) setConfig(preferredSource string, pollIntervalMs int) bool {
	switch preferredSource {
	case "k8s", "prometheus", "victoriametrics":
	default:
		preferredSource = "auto"
	}
	d := time.Duration(pollIntervalMs) * time.Millisecond
	if d < time.Second {
		d = defaultMetricsPollInterval
	}
	o.mu.Lock()
	sourceChanged := o.cfg.preferredSource != preferredSource
	changed := sourceChanged || o.cfg.pollInterval != d
	o.cfg = metricsOverlayConfig{preferredSource: preferredSource, pollInterval: d}
	o.mu.Unlock()
	if changed {
		o.poller.Notify()
	}
	return sourceChanged
}

func (o *overlaySources) setVisible(visible bool) {
	if o.visible.Swap(visible) != visible {
		o.poller.Notify()
	}
}

func (o *overlaySources) close() { o.poller.Close() }

func (o *overlaySources) fetchPodInputs(contextName string) (in []rows.PodMetricInput, label string, ok, failed bool) {
	if o.isCurrent != nil && !o.isCurrent(contextName) {
		return nil, "", false, true
	}
	fetch := o.podMetrics
	if fetch == nil {
		return nil, "", false, false
	}
	res, err := fetch(contextName, o.config().preferredSource)
	if err != nil {
		return nil, "", false, true
	}
	if res == nil || !res.Available {
		return nil, "", false, false
	}
	in = make([]rows.PodMetricInput, len(res.Metrics))
	for i, m := range res.Metrics {
		in[i] = rows.PodMetricInput{Namespace: m.Namespace, Name: m.Name, CPUUsage: m.CPUUsage, MemoryUsage: m.MemoryUsage,
			CPURequested: m.CPURequested, MemRequested: m.MemRequested, CPUCommitted: m.CPUCommitted, MemCommitted: m.MemCommitted,
			NodeCPUCapacity: m.NodeCPUCapacity, NodeMemCapacity: m.NodeMemCapacity}
	}
	return in, res.SourceLabel, true, false
}

func (o *overlaySources) fetchNodeInputs(contextName string) (in []rows.NodeMetricInput, label string, ok, failed bool) {
	if o.isCurrent != nil && !o.isCurrent(contextName) {
		return nil, "", false, true
	}
	fetch := o.nodeMetrics
	if fetch == nil {
		return nil, "", false, false
	}
	res, err := fetch(contextName, o.config().preferredSource)
	if err != nil {
		return nil, "", false, true
	}
	if res == nil || !res.Available {
		return nil, "", false, false
	}
	in = make([]rows.NodeMetricInput, len(res.Metrics))
	for i, m := range res.Metrics {
		in[i] = rows.NodeMetricInput{Name: m.Name, CPUUsage: m.CPUUsage, MemoryUsage: m.MemoryUsage, CPUCapacity: m.CPUCapacity,
			MemCapacity: m.MemCapacity, CPURequested: m.CPURequested, MemRequested: m.MemRequested, CPUCommitted: m.CPUCommitted,
			MemCommitted: m.MemCommitted, PodCount: m.PodCount, PodCapacity: m.PodCapacity}
	}
	return in, res.SourceLabel, true, false
}

func (o *overlaySources) fetchPods(_ context.Context, contextName string) rows.OverlayResult {
	in, label, ok, failed := o.fetchPodInputs(contextName)
	switch {
	case failed:
		return rows.OverlayResult{Available: false, Keep: true}
	case !ok:
		return rows.OverlayResult{Available: false}
	}
	return rows.OverlayResult{Available: true, SourceLabel: label, Records: rows.PodRecords(in)}
}

func (o *overlaySources) fetchNodes(_ context.Context, contextName string) rows.OverlayResult {
	in, label, ok, failed := o.fetchNodeInputs(contextName)
	switch {
	case failed:
		return rows.OverlayResult{Available: false, Keep: true}
	case !ok:
		return rows.OverlayResult{Available: false}
	}
	return rows.OverlayResult{Available: true, SourceLabel: label, Records: rows.NodeRecords(in)}
}

// fetchNamespaces aggregates the pod samples per namespace against the cluster capacity from the
// node samples; it is available when both are (useNamespaceMetrics).
func (o *overlaySources) fetchNamespaces(_ context.Context, contextName string) rows.OverlayResult {
	pods, label, podOK, podFailed := o.fetchPodInputs(contextName)
	nodes, nodeLabel, nodeOK, nodeFailed := o.fetchNodeInputs(contextName)
	if podFailed || nodeFailed {
		return rows.OverlayResult{Available: false, Keep: true}
	}
	if !podOK || !nodeOK {
		return rows.OverlayResult{Available: false}
	}
	if label != nodeLabel {
		label = "Pods " + label + " · Nodes " + nodeLabel
	}
	return rows.OverlayResult{Available: true, SourceLabel: label, Records: rows.NamespaceRecords(pods, nodes)}
}

// wireOverlayBackends points the fetchers at the app's backend calls.
func (a *App) wireOverlayBackends(o *overlaySources) {
	o.isCurrent = func(contextName string) bool { return contextName == a.GetCurrentContext() }
	o.podMetrics = a.GetLivePodMetrics
	o.nodeMetrics = a.GetLiveNodeMetrics
}

// SetMetricsOverlayConfig tells the backend which metrics source the user prefers ("auto",
// "k8s", "prometheus" or "victoriametrics") and how often to poll, in milliseconds. The lists call it from their
// settings so view-mode metrics follow the same configuration as the legacy hooks.
func (a *App) SetMetricsOverlayConfig(preferredSource string, pollIntervalMs int) {
	if a.overlays != nil && a.overlays.setConfig(preferredSource, pollIntervalMs) {
		a.overlays.hub.InvalidateMetrics(a.GetCurrentContext())
		a.overlays.poller.Notify()
	}
}
