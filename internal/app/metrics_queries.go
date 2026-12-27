package app

import (
	"context"
	"errors"
	"fmt"
	"time"

	"k8s.io/apimachinery/pkg/util/validation"
	"kubikles/pkg/k8s"
)

func (s *metricSession) selected(choice MetricChoice) (verifiedMetricSource, error) {
	if s.clusterChanged() {
		return verifiedMetricSource{}, errors.New("review the cluster change in Metrics → Settings")
	}
	if choice.Problem != "" {
		return verifiedMetricSource{}, errors.New(choice.Problem)
	}
	s.mu.Lock()
	verified, ok := s.tested[choice.SourceID]
	s.mu.Unlock()
	if !ok || !s.query[verified.source.Endpoint.Provider()] {
		return verifiedMetricSource{}, errMetricSourceChanged
	}
	return verified, s.valid()
}

func (v verifiedMetricSource) label() string {
	e := v.source.Endpoint
	provider := "Prometheus"
	if e.Provider() == k8s.VictoriaMetrics {
		provider = "VictoriaMetrics"
	}
	label := fmt.Sprintf("%s · %s/%s:%d", provider, e.Namespace, e.Service, e.Port)
	if e.Tenant != "" {
		label += " · tenant " + e.Tenant
	}
	return label
}

// A single policy drives legacy list hooks and the background overlay poller.
// In Auto, do not start discovery just to display healthy Metrics API data.
func liveReading[T any](preference string, manual bool, api func() (*T, error), available func(*T) bool, provider func() (*T, error)) (*T, error) {
	if !manual && (preference == "" || preference == "auto" || preference == "k8s") {
		result, err := api()
		if preference == "k8s" || result != nil && available(result) {
			return result, err
		}
	}
	return provider()
}

func (s *metricSession) liveSource(preferred string) (verifiedMetricSource, error) {
	sources, err := s.resolve()
	if err != nil {
		return verifiedMetricSource{}, err
	}
	choice := sources.Live
	if !choice.Manual && (preferred == k8s.Prometheus || preferred == k8s.VictoriaMetrics) {
		// Reuse an Auto choice when it already matches the configured provider.
		for _, source := range sources.Sources {
			if source.ID == choice.SourceID && source.Endpoint.Provider() == preferred {
				return s.selected(choice)
			}
		}
		choice = chooseMetrics(sources.Sources, nil, false, preferred, s.prefs.History)
	}
	return s.selected(choice)
}

func (a *App) GetLivePodMetrics(contextName, preferred string) (*k8s.PodMetricsResult, error) {
	s, err := a.metricSession(contextName)
	if err != nil {
		return nil, err
	}
	if s.clusterChanged() {
		return nil, errors.New("review the cluster change in Metrics → Settings")
	}
	res, err := liveReading(preferred, s.prefs.Live != nil, a.GetPodMetrics, func(r *k8s.PodMetricsResult) bool { return r.Available }, func() (*k8s.PodMetricsResult, error) {
		v, err := s.liveSource(preferred)
		if err != nil {
			return &k8s.PodMetricsResult{Error: err.Error()}, nil
		}
		r, err := s.client.GetPodMetricsFromPrometheusWithContext(s.ctx, s.name, v.target)
		if r != nil {
			r.Source = v.source.Endpoint.Provider()
			r.SourceLabel = v.label()
		}
		return r, err
	})
	if err := s.valid(); err != nil {
		return nil, err
	}
	if res != nil && res.Available && res.Source == "" {
		res.Source = "k8s"
		res.SourceLabel = "Kubernetes Metrics API"
	}
	return res, err
}

func (a *App) GetLiveNodeMetrics(contextName, preferred string) (*k8s.NodeMetricsResult, error) {
	s, err := a.metricSession(contextName)
	if err != nil {
		return nil, err
	}
	if s.clusterChanged() {
		return nil, errors.New("review the cluster change in Metrics → Settings")
	}
	res, err := liveReading(preferred, s.prefs.Live != nil, a.GetNodeMetrics, func(r *k8s.NodeMetricsResult) bool { return r.Available }, func() (*k8s.NodeMetricsResult, error) {
		v, err := s.liveSource(preferred)
		if err != nil {
			return &k8s.NodeMetricsResult{Error: err.Error()}, nil
		}
		r, err := s.client.GetNodeMetricsFromPrometheusWithContext(s.ctx, s.name, v.target)
		if r != nil {
			r.Source = v.source.Endpoint.Provider()
			r.SourceLabel = v.label()
		}
		return r, err
	})
	if err := s.valid(); err != nil {
		return nil, err
	}
	if res != nil && res.Available && res.Source == "" {
		res.Source = "k8s"
		res.SourceLabel = "Kubernetes Metrics API"
	}
	return res, err
}

type MetricHistoryRequest struct {
	Context        string `json:"context"`
	Generation     uint64 `json:"generation"`
	SourceID       string `json:"sourceID"`
	RequestID      string `json:"requestID"`
	Operation      string `json:"operation"`
	Namespace      string `json:"namespace,omitempty"`
	Name           string `json:"name,omitempty"`
	Container      string `json:"container,omitempty"`
	ControllerType string `json:"controllerType,omitempty"`
	Duration       string `json:"duration,omitempty"`
	StartMs        int64  `json:"startMs,omitempty"`
	EndMs          int64  `json:"endMs,omitempty"`
}

type MetricHistory struct {
	Pod        *k8s.PodMetricsHistory            `json:"pod,omitempty"`
	Controller *k8s.ControllerMetricsHistory     `json:"controller,omitempty"`
	Node       *k8s.NodeMetricsHistory           `json:"node,omitempty"`
	NodeMemory *k8s.NodeMemoryDiagnosticsHistory `json:"nodeMemory,omitempty"`
	Namespace  *k8s.NamespaceMetricsHistory      `json:"namespace,omitempty"`
}

func (q MetricHistoryRequest) validate() error {
	switch q.Operation {
	case "node", "nodeMemory", "pod", "controller", "namespace":
	default:
		return errors.New("unknown metrics operation")
	}
	if (q.Operation == "pod" || q.Operation == "controller" || q.Operation == "namespace") && len(validation.IsDNS1123Label(q.Namespace)) != 0 {
		return errors.New("invalid metrics namespace")
	}
	if q.Operation != "namespace" && len(validation.IsDNS1123Subdomain(q.Name)) != 0 {
		return errors.New("invalid metrics resource")
	}
	if q.Container != "" && len(validation.IsDNS1123Label(q.Container)) != 0 {
		return errors.New("invalid metrics container")
	}
	if q.StartMs != 0 || q.EndMs != 0 {
		if q.StartMs <= 0 || q.EndMs <= q.StartMs || q.EndMs-q.StartMs > int64(366*24*time.Hour/time.Millisecond) {
			return errors.New("choose a metrics range up to one year")
		}
	}
	return nil
}

func (a *App) ReadMetricsHistory(q MetricHistoryRequest) (*MetricHistory, error) {
	if err := q.validate(); err != nil {
		return nil, err
	}
	s, err := a.metricSession(q.Context)
	if err != nil {
		return nil, err
	}
	if q.Generation != s.generation || q.SourceID == "" {
		return nil, errMetricSourceChanged
	}
	sources, err := s.resolve()
	if err != nil {
		return nil, err
	}
	if sources.History.SourceID != q.SourceID {
		return nil, errMetricSourceChanged
	}
	verified, err := s.selected(sources.History)
	if err != nil {
		return nil, err
	}
	return a.readMetricHistory(s, q, verified.target)
}

// Legacy calls share validation and cancellation, but can only build a
// Prometheus endpoint. They never infer a VM route or tenant from a port.
func (a *App) legacyHistory(q MetricHistoryRequest, ns, service string, port int) (*MetricHistory, error) {
	if err := q.validate(); err != nil {
		return nil, err
	}
	s, info, err := a.legacyMetricTarget(ns, service, port)
	if err != nil {
		return nil, err
	}
	return a.readMetricHistory(s, q, info)
}

func (a *App) legacyMetricTarget(ns, service string, port int) (*metricSession, *k8s.PrometheusInfo, error) {
	if err := a.plugins.require(k8s.Prometheus, queryMetrics); err != nil {
		return nil, nil, err
	}
	s, err := a.metricSession(a.GetCurrentContext())
	if err != nil {
		return nil, nil, err
	}
	if !s.query[k8s.Prometheus] || s.clusterChanged() {
		return nil, nil, errMetricSourceChanged
	}
	info, err := s.client.BindMetrics(s.name, k8s.MetricEndpoint{Backend: k8s.Prometheus, Namespace: ns, Service: service, Port: port})
	return s, info, err
}

func (a *App) readMetricHistory(s *metricSession, q MetricHistoryRequest, info *k8s.PrometheusInfo) (*MetricHistory, error) {
	end := time.Now()
	dur := parseMetricsDuration(q.Duration)
	if q.Operation == "namespace" && q.Duration == "all" {
		dur = 365 * 24 * time.Hour
	}
	start := end.Add(-dur)
	if q.StartMs != 0 {
		start, end = time.UnixMilli(q.StartMs), time.UnixMilli(q.EndMs)
	}
	request, seq := a.metricsRequestManager.StartRequest(q.RequestID)
	defer a.metricsRequestManager.CompleteRequest(q.RequestID, seq)
	ctx, cancel := context.WithCancel(request)
	defer cancel()
	stop := context.AfterFunc(s.ctx, cancel)
	defer stop()
	if err := s.valid(); err != nil {
		return nil, err
	}
	var out MetricHistory
	var err error
	switch q.Operation {
	case "pod":
		out.Pod, err = s.client.GetPodMetricsHistoryWithContext(ctx, s.name, info, q.Namespace, q.Name, q.Container, start, end, 150)
	case "controller":
		out.Controller, err = s.client.GetControllerMetricsHistoryWithContext(ctx, s.name, info, q.Namespace, q.Name, q.ControllerType, start, end, 150)
	case "node":
		out.Node, err = s.client.GetNodeMetricsHistoryWithContext(ctx, s.name, info, q.Name, start, end, 150)
	case "nodeMemory":
		out.NodeMemory, err = s.client.GetNodeMemoryDiagnosticsHistoryWithContext(ctx, s.name, info, q.Name, start, end, 150)
	case "namespace":
		out.Namespace, err = s.client.GetNamespaceMetricsHistoryWithContext(ctx, s.name, info, q.Namespace, start, end, 150)
	}
	if stale := s.valid(); stale != nil {
		return nil, stale
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		return nil, err
	}
	return &out, nil
}
