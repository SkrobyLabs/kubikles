package k8s

import (
	"context"
	"errors"
	"time"
)

type PrometheusInfo struct {
	transport       *metricTransport
	Available       bool   `json:"available"`
	Namespace       string `json:"namespace"`
	Service         string `json:"service"`
	Port            int    `json:"port"`
	DetectionMethod string `json:"detectionMethod,omitempty"` // "crd", "service", "manual"
	CRDName         string `json:"crdName,omitempty"`         // Name of the Prometheus CR if detected via CRD
}

// PrometheusInstall represents a discovered Prometheus installation
type PrometheusInstall struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`    // CR name or service name
	Service   string `json:"service"` // The service to connect to
	Port      int    `json:"port"`
	Type      string `json:"type"`      // "operator" (CRD-based) or "standalone"
	Reachable bool   `json:"reachable"` // Whether we can connect to it
}

// PrometheusQueryResult represents the result of a Prometheus query
type PrometheusQueryResult struct {
	Status string `json:"status"`
	Data   struct {
		ResultType string `json:"resultType"`
		Result     []struct {
			Metric map[string]string `json:"metric"`
			Value  []interface{}     `json:"value"`  // [timestamp, value]
			Values [][]interface{}   `json:"values"` // for range queries
		} `json:"result"`
	} `json:"data"`
	Error     string `json:"error,omitempty"`
	ErrorType string `json:"errorType,omitempty"`
}

// MetricsDataPoint represents a single data point in time series
type MetricsDataPoint struct {
	Timestamp int64   `json:"timestamp"`
	Value     float64 `json:"value"`
}

// LifecycleMarker represents a K8s lifecycle event to overlay on metrics charts
type LifecycleMarker struct {
	Timestamp int64  `json:"timestamp"` // Unix ms (matches MetricsDataPoint)
	Reason    string `json:"reason"`    // "OOMKilling", "BackOff", etc.
	Severity  string `json:"severity"`  // "error" | "warning" | "info"
	Message   string `json:"message"`
	Kind      string `json:"kind"` // "Pod", "Deployment", etc.
}

// ContainerMetricsHistory holds historical metrics for a container
type ContainerMetricsHistory struct {
	Container string             `json:"container"`
	CPU       []MetricsDataPoint `json:"cpu"`    // millicores
	Memory    []MetricsDataPoint `json:"memory"` // bytes
}

// PodMetricsHistory holds historical metrics for a pod
type PodMetricsHistory struct {
	Namespace  string                    `json:"namespace"`
	Pod        string                    `json:"pod"`
	Containers []ContainerMetricsHistory `json:"containers"`
	Network    *NetworkMetrics           `json:"network"`
}

// These compatibility methods only consider Prometheus. VictoriaMetrics
// callers must use the provider resolver, which preserves the tenant.
func (c *Client) DetectPrometheus(contextName string) (*PrometheusInfo, error) {
	installs, err := c.ListPrometheusInstalls(contextName)
	if err != nil {
		return nil, err
	}
	var chosen *PrometheusInstall
	for i := range installs {
		if !installs[i].Reachable {
			continue
		}
		if chosen != nil {
			return &PrometheusInfo{}, errors.New("multiple Prometheus sources, choose one in Metrics → Settings")
		}
		chosen = &installs[i]
	}
	if chosen == nil {
		return &PrometheusInfo{}, nil
	}
	return &PrometheusInfo{Available: true, Namespace: chosen.Namespace, Service: chosen.Service, Port: chosen.Port, DetectionMethod: "service"}, nil
}

func (c *Client) ListPrometheusInstalls(contextName string) ([]PrometheusInstall, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	candidates, err := c.DiscoverMetricServices(ctx, contextName, map[string]bool{Prometheus: true})
	if err != nil {
		return nil, err
	}
	out := []PrometheusInstall{}
	for _, item := range candidates {
		e := item.Endpoint
		name, kind := e.Service, "standalone"
		if item.Owner != "" {
			name, kind = item.Owner, "operator"
		}
		info, err := c.BindMetrics(contextName, e)
		if err != nil {
			return nil, err
		}
		out = append(out, PrometheusInstall{Namespace: e.Namespace, Service: e.Service, Port: e.Port, Name: name, Type: kind, Reachable: c.testMetricInstant(ctx, contextName, info) == nil})
	}
	return out, ctx.Err()
}
