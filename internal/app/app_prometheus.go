package app

import (
	"encoding/json"
	"fmt"
	"os"
	"time"

	"kubikles/pkg/debug"
	"kubikles/pkg/k8s"
)

// ============================================================================
// Prometheus Integration
// ============================================================================

// loadPrometheusConfigs loads saved Prometheus configurations from disk
func (a *App) loadPrometheusConfigs() {
	a.prometheusConfigMutex.Lock()
	defer a.prometheusConfigMutex.Unlock()

	data, err := os.ReadFile(a.prometheusConfigPath)
	if err != nil {
		if !os.IsNotExist(err) {
			debug.LogPerformance("Prometheus: Failed to read config file", map[string]interface{}{"error": err.Error()})
		}
		return
	}

	var configs map[string]*k8s.PrometheusInfo
	if err := json.Unmarshal(data, &configs); err != nil {
		debug.LogPerformance("Prometheus: Failed to parse config file", map[string]interface{}{"error": err.Error()})
		return
	}

	a.prometheusConfigs = configs
	debug.LogPerformance("Prometheus: Loaded saved configurations", map[string]interface{}{"count": len(configs)})
}

// Compatibility bindings for clients that only understand Prometheus.
// New clients receive generation-scoped IDs from GetMetricsSources.
func (a *App) GetCachedPrometheusConfig() *k8s.PrometheusInfo {
	s, err := a.metricSession(a.GetCurrentContext())
	if err != nil || !s.query[k8s.Prometheus] || s.clusterChanged() {
		return nil
	}
	e, method := s.prefs.History, "manual"
	if e == nil && s.discover[k8s.Prometheus] {
		a.metrics.mu.Lock()
		e, method = a.metrics.prefs[s.name].Cached, "service"
		a.metrics.mu.Unlock()
	}
	if e == nil || e.Backend != k8s.Prometheus {
		return nil
	}
	return &k8s.PrometheusInfo{Available: true, Namespace: e.Namespace, Service: e.Service, Port: e.Port, DetectionMethod: method}
}

func (a *App) SavePrometheusConfig(namespace, service string, port int) error {
	s, err := a.metricSession(a.GetCurrentContext())
	if err != nil {
		return err
	}
	if s.managed {
		return fmt.Errorf("metrics choices are managed on the server")
	}
	src, err := a.TestMetricsService(s.name, s.generation, k8s.MetricEndpoint{Backend: k8s.Prometheus, Namespace: namespace, Service: service, Port: port})
	if err != nil {
		return err
	}
	if src.Check.Problem != "" {
		return fmt.Errorf("test Prometheus: %s", src.Check.Problem)
	}
	return a.SelectMetricsSource(s.name, s.generation, "history", src.ID)
}

func (a *App) ClearPrometheusConfig() error {
	if err := a.plugins.require(k8s.Prometheus, ""); err != nil {
		return err
	}
	s, err := a.metricSession(a.GetCurrentContext())
	if err != nil {
		return err
	}
	if e := s.prefs.History; e != nil && e.Backend != k8s.Prometheus {
		return fmt.Errorf("the current source is not Prometheus")
	}
	return a.SelectMetricsSource(s.name, s.generation, "history", "")
}

func (a *App) DetectPrometheus() (*k8s.PrometheusInfo, error) {
	if err := a.plugins.require(k8s.Prometheus, queryMetrics); err != nil {
		return nil, err
	}
	s, err := a.metricSession(a.GetCurrentContext())
	if err != nil {
		return nil, err
	}
	data, err := s.resolve()
	if err != nil {
		return nil, err
	}
	manual := s.prefs.History
	if manual != nil && manual.Backend != k8s.Prometheus {
		manual = nil
	}
	choice := chooseMetrics(data.Sources, manual, true, k8s.Prometheus, s.prefs.Cached)
	v, err := s.selected(choice)
	if err != nil {
		return &k8s.PrometheusInfo{}, nil
	}
	info := *v.target
	info.DetectionMethod = "service"
	if choice.Manual {
		info.DetectionMethod = "manual"
	}
	return &info, nil
}

func (a *App) ListPrometheusInstalls() ([]k8s.PrometheusInstall, error) {
	if err := a.plugins.require(k8s.Prometheus, discoverMetrics); err != nil {
		return nil, err
	}
	data, err := a.GetMetricsSources(a.GetCurrentContext())
	if err != nil {
		return nil, err
	}
	out := []k8s.PrometheusInstall{}
	for _, src := range data.Sources {
		e := src.Endpoint
		if e.Backend != k8s.Prometheus {
			continue
		}
		out = append(out, k8s.PrometheusInstall{Namespace: e.Namespace, Name: e.Service, Service: e.Service, Port: e.Port, Type: src.Evidence, Reachable: src.Check.Instant})
	}
	return out, nil
}

func (a *App) TestPrometheusEndpoint(namespace, service string, port int) error {
	s, info, err := a.legacyMetricTarget(namespace, service, port)
	if err != nil {
		return err
	}
	check := s.client.VerifyMetrics(s.ctx, s.name, info)
	if err := s.valid(); err != nil {
		return err
	}
	if !check.Instant {
		return fmt.Errorf("test Prometheus: %s", check.Problem)
	}
	return nil
}

// parseMetricsDuration converts a duration string to time.Duration for metrics queries
func parseMetricsDuration(duration string) time.Duration {
	switch duration {
	case "1h":
		return time.Hour
	case "6h":
		return 6 * time.Hour
	case "24h":
		return 24 * time.Hour
	case "7d":
		return 7 * 24 * time.Hour
	case "30d":
		return 30 * 24 * time.Hour
	case "all":
		return 90 * 24 * time.Hour
	default:
		return time.Hour
	}
}

func (a *App) GetPodMetricsHistory(requestId, prometheusNamespace, prometheusService string, prometheusPort int, namespace, pod, container, duration string) (*k8s.PodMetricsHistory, error) {
	out, err := a.legacyHistory(MetricHistoryRequest{RequestID: requestId, Operation: "pod", Namespace: namespace, Name: pod, Container: container, Duration: duration}, prometheusNamespace, prometheusService, prometheusPort)
	if err != nil {
		return nil, err
	}
	return out.Pod, nil
}

func (a *App) GetControllerMetricsHistory(requestId, prometheusNamespace, prometheusService string, prometheusPort int, namespace, name, controllerType, duration string) (*k8s.ControllerMetricsHistory, error) {
	out, err := a.legacyHistory(MetricHistoryRequest{RequestID: requestId, Operation: "controller", Namespace: namespace, Name: name, ControllerType: controllerType, Duration: duration}, prometheusNamespace, prometheusService, prometheusPort)
	if err != nil {
		return nil, err
	}
	return out.Controller, nil
}

func (a *App) GetNodeMetricsHistory(requestId, prometheusNamespace, prometheusService string, prometheusPort int, nodeName, duration string) (*k8s.NodeMetricsHistory, error) {
	out, err := a.legacyHistory(MetricHistoryRequest{RequestID: requestId, Operation: "node", Name: nodeName, Duration: duration}, prometheusNamespace, prometheusService, prometheusPort)
	if err != nil {
		return nil, err
	}
	return out.Node, nil
}

func (a *App) GetNodeMemoryDiagnosticsHistory(requestId, prometheusNamespace, prometheusService string, prometheusPort int, nodeName, duration string) (*k8s.NodeMemoryDiagnosticsHistory, error) {
	out, err := a.legacyHistory(MetricHistoryRequest{RequestID: requestId, Operation: "nodeMemory", Name: nodeName, Duration: duration}, prometheusNamespace, prometheusService, prometheusPort)
	if err != nil {
		return nil, err
	}
	return out.NodeMemory, nil
}

func (a *App) GetNamespaceMetricsHistory(requestId, prometheusNamespace, prometheusService string, prometheusPort int, namespace, duration string) (*k8s.NamespaceMetricsHistory, error) {
	out, err := a.legacyHistory(MetricHistoryRequest{RequestID: requestId, Operation: "namespace", Namespace: namespace, Duration: duration}, prometheusNamespace, prometheusService, prometheusPort)
	if err != nil {
		return nil, err
	}
	return out.Namespace, nil
}

func (a *App) GetPodMetricsHistoryRange(requestId, prometheusNamespace, prometheusService string, prometheusPort int, namespace, pod, container string, startMs, endMs int64) (*k8s.PodMetricsHistory, error) {
	out, err := a.legacyHistory(MetricHistoryRequest{RequestID: requestId, Operation: "pod", Namespace: namespace, Name: pod, Container: container, StartMs: startMs, EndMs: endMs}, prometheusNamespace, prometheusService, prometheusPort)
	if err != nil {
		return nil, err
	}
	return out.Pod, nil
}

func (a *App) GetControllerMetricsHistoryRange(requestId, prometheusNamespace, prometheusService string, prometheusPort int, namespace, name, controllerType string, startMs, endMs int64) (*k8s.ControllerMetricsHistory, error) {
	out, err := a.legacyHistory(MetricHistoryRequest{RequestID: requestId, Operation: "controller", Namespace: namespace, Name: name, ControllerType: controllerType, StartMs: startMs, EndMs: endMs}, prometheusNamespace, prometheusService, prometheusPort)
	if err != nil {
		return nil, err
	}
	return out.Controller, nil
}

func (a *App) GetNodeMetricsHistoryRange(requestId, prometheusNamespace, prometheusService string, prometheusPort int, nodeName string, startMs, endMs int64) (*k8s.NodeMetricsHistory, error) {
	out, err := a.legacyHistory(MetricHistoryRequest{RequestID: requestId, Operation: "node", Name: nodeName, StartMs: startMs, EndMs: endMs}, prometheusNamespace, prometheusService, prometheusPort)
	if err != nil {
		return nil, err
	}
	return out.Node, nil
}

func (a *App) GetNodeMemoryDiagnosticsHistoryRange(requestId, prometheusNamespace, prometheusService string, prometheusPort int, nodeName string, startMs, endMs int64) (*k8s.NodeMemoryDiagnosticsHistory, error) {
	out, err := a.legacyHistory(MetricHistoryRequest{RequestID: requestId, Operation: "nodeMemory", Name: nodeName, StartMs: startMs, EndMs: endMs}, prometheusNamespace, prometheusService, prometheusPort)
	if err != nil {
		return nil, err
	}
	return out.NodeMemory, nil
}

func (a *App) GetNamespaceMetricsHistoryRange(requestId, prometheusNamespace, prometheusService string, prometheusPort int, namespace string, startMs, endMs int64) (*k8s.NamespaceMetricsHistory, error) {
	out, err := a.legacyHistory(MetricHistoryRequest{RequestID: requestId, Operation: "namespace", Namespace: namespace, StartMs: startMs, EndMs: endMs}, prometheusNamespace, prometheusService, prometheusPort)
	if err != nil {
		return nil, err
	}
	return out.Namespace, nil
}

// CancelMetricsRequest cancels an in-flight metrics request
func (a *App) CancelMetricsRequest(requestId string) bool {
	return a.metricsRequestManager.CancelRequest(requestId)
}

// GetMetricsRequestStats returns statistics about metrics requests
func (a *App) GetMetricsRequestStats() MetricsRequestStats {
	return a.metricsRequestManager.GetStats()
}

// CancelListRequest cancels an in-flight list request
func (a *App) CancelListRequest(requestId string) bool {
	return a.listRequestManager.CancelRequest(requestId)
}

// GetListRequestStats returns statistics about list requests
func (a *App) GetListRequestStats() ListRequestStats {
	return a.listRequestManager.GetStats()
}

// SetRequestCancellationEnabled enables or disables actual HTTP request cancellation.
// Due to a Go HTTP/2 bug (golang/go#34944), canceling requests can cause O(N²) performance
// collapse and connection pool issues. When disabled, requests complete in background
// but stale results are ignored via sequence tracking.
func (a *App) SetRequestCancellationEnabled(enabled bool) {
	a.listRequestManager.SetCancellationEnabled(enabled)
	debug.LogPerformance("Request cancellation enabled", map[string]interface{}{"enabled": enabled})
}

// IsRequestCancellationEnabled returns whether HTTP request cancellation is enabled.
func (a *App) IsRequestCancellationEnabled() bool {
	return a.listRequestManager.IsCancellationEnabled()
}
