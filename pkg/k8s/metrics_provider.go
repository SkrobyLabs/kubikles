package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

const (
	Prometheus      = "prometheus"
	VictoriaMetrics = "victoriametrics"
	VMSingle        = "vmsingle"
	VMCluster       = "vmcluster"
)

// MetricEndpoint describes a Service in the selected cluster. It deliberately
// cannot carry a URL, credentials, headers, PromQL or a free-form proxy path.
type MetricEndpoint struct {
	Backend   string `json:"backend"`
	Namespace string `json:"namespace"`
	Service   string `json:"service"`
	Port      int    `json:"port"`
	Tenant    string `json:"tenant,omitempty"`
}

func (e MetricEndpoint) Provider() string {
	switch e.Backend {
	case Prometheus:
		return Prometheus
	case VMSingle, VMCluster:
		return VictoriaMetrics
	}
	return ""
}

var ErrMetricTenant = errors.New("tenant required")

func (e MetricEndpoint) Prefix() (string, error) {
	if len(validation.IsDNS1123Label(e.Namespace)) != 0 || len(validation.IsDNS1123Label(e.Service)) != 0 || e.Port < 1 || e.Port > 65535 {
		return "", errors.New("enter a valid namespace, Service name and port (1–65535)")
	}
	if e.Backend != VMCluster && e.Tenant != "" {
		return "", errors.New("only VMCluster accepts a tenant")
	}
	switch e.Backend {
	case Prometheus:
		return "", nil
	case VMSingle:
		return "/prometheus", nil
	case VMCluster:
		if e.Tenant == "" {
			return "", ErrMetricTenant
		}
		n, err := strconv.ParseUint(e.Tenant, 10, 32)
		if err != nil || strconv.FormatUint(n, 10) != e.Tenant {
			return "", errors.New("enter a numeric VictoriaMetrics account ID, including 0 when applicable")
		}
		return "/select/" + e.Tenant + "/prometheus", nil
	}
	return "", errors.New("unrecognized metrics backend")
}

// MetricsIdentity uses the identity captured with the authenticated client.
// An edited kubeconfig takes effect only once the new client is published.
func (c *Client) MetricsIdentity() (string, string) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.currentContext, c.metricsClusterID
}

// BindMetrics captures the client for every request of one resolved selection.
func (c *Client) BindMetrics(contextName string, e MetricEndpoint) (*PrometheusInfo, error) {
	prefix, err := e.Prefix()
	if err != nil {
		return nil, err
	}
	c.mu.RLock()
	defer c.mu.RUnlock()
	if c.currentContext != contextName || c.clientset == nil {
		return nil, errors.New("metrics context changed or unavailable")
	}
	return &PrometheusInfo{
		Available: true, Namespace: e.Namespace, Service: e.Service, Port: e.Port,
		transport: &metricTransport{client: c.clientset, prefix: prefix},
	}, nil
}

type MetricCandidate struct {
	Endpoint MetricEndpoint
	Evidence string
	Owner    string
}

// Adapters only match previously read metadata. The host decides which
// inventories to open and which candidates it may verify.
type metricAdapter struct {
	provider, backend, resource string
	match                       func(*corev1.Service) bool
}

func hasMetricLabel(s *corev1.Service, names ...string) bool {
	for _, key := range []string{"app.kubernetes.io/name", "app", "app.kubernetes.io/component", "component"} {
		for _, name := range names {
			if s.Labels[key] == name || s.Spec.Selector[key] == name {
				return true
			}
		}
	}
	return false
}

var metricAdapters = []metricAdapter{
	{Prometheus, Prometheus, "/apis/monitoring.coreos.com/v1/prometheuses", func(s *corev1.Service) bool {
		name := s.Name
		return name == "prometheus" || name == "prometheus-server" || name == "prometheus-operated" ||
			strings.HasSuffix(name, "-prometheus") || strings.HasSuffix(name, "-prometheus-server") ||
			hasMetricLabel(s, "prometheus", "prometheus-server")
	}},
	{VictoriaMetrics, VMSingle, "/apis/operator.victoriametrics.com/v1beta1/vmsingles", func(s *corev1.Service) bool {
		name := s.Name
		return name == "vmsingle" || strings.HasPrefix(name, "vmsingle-") || strings.HasSuffix(name, "-vmsingle") ||
			name == "victoriametrics" || name == "victoria-read" || strings.Contains(name, "victoria-metrics-single") ||
			hasMetricLabel(s, "vmsingle", "victoriametrics", "victoria-metrics-single", "victoria-metrics-single-server")
	}},
	{VictoriaMetrics, VMCluster, "/apis/operator.victoriametrics.com/v1beta1/vmclusters", func(s *corev1.Service) bool {
		return s.Name == "vmselect" || strings.HasPrefix(s.Name, "vmselect-") || strings.HasSuffix(s.Name, "-vmselect") || hasMetricLabel(s, "vmselect", "victoria-metrics-cluster-vmselect")
	}},
}

func metricServicePort(s *corev1.Service, backend string) int {
	preferred := map[string]int32{Prometheus: 9090, VMSingle: 8428, VMCluster: 8481}[backend]
	fallback := 0
	for _, p := range s.Spec.Ports {
		if p.Protocol != "" && p.Protocol != corev1.ProtocolTCP {
			continue
		}
		if p.Port == preferred {
			return int(p.Port)
		}
		switch strings.ToLower(p.Name) {
		case "http", "http-web", "web", "prometheus", "metrics-query", "http-vmselect", "http-vmsingle":
			fallback = int(p.Port)
		case "":
			if len(s.Spec.Ports) == 1 {
				fallback = int(p.Port)
			}
		}
	}
	return fallback
}

// Operator resources are optional. Only names and namespaces are used.
// A cluster without the CRD or its list grant can still use Service discovery.
func metricOwners(ctx context.Context, cs kubernetes.Interface, path string) map[string]bool {
	owners := map[string]bool{}
	rc := cs.CoreV1().RESTClient()
	if client, ok := rc.(*rest.RESTClient); rc == nil || ok && client == nil {
		return owners
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	data, err := rc.Get().AbsPath(path).Param("limit", "100").
		SetHeader("Accept", "application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1,application/json").DoRaw(ctx)
	if err != nil {
		return owners
	}
	var result struct {
		Items []struct {
			Metadata struct{ Namespace, Name string }
		}
	}
	if json.Unmarshal(data, &result) == nil {
		for _, item := range result.Items {
			owners[item.Metadata.Namespace+"/"+item.Metadata.Name] = true
		}
	}
	return owners
}

func metricCandidates(services []corev1.Service, adapter metricAdapter, owners map[string]bool) []MetricCandidate {
	var result []MetricCandidate
	for i := range services {
		svc := &services[i]
		if svc.Spec.Type == corev1.ServiceTypeExternalName || svc.Spec.ExternalName != "" {
			continue
		}
		skip := false
		for _, part := range []string{"vminsert", "vmstorage", "vmagent", "vmalert", "alertmanager", "exporter", "pushgateway", "operator", "reloader", "scrape", "victorialogs"} {
			if strings.Contains(svc.Name, part) {
				skip = true
				break
			}
		}
		if skip {
			continue
		}
		var owner string
		for _, name := range []string{svc.Spec.Selector["operator.prometheus.io/name"], svc.Spec.Selector["prometheus"], svc.Spec.Selector["app.kubernetes.io/instance"], strings.TrimSuffix(svc.Name, "-operated"), strings.TrimPrefix(svc.Name, "vmsingle-"), strings.TrimPrefix(svc.Name, "vmselect-")} {
			if name != "" && owners[svc.Namespace+"/"+name] {
				owner = name
				break
			}
		}
		if !adapter.match(svc) && (owner == "" || adapter.backend != Prometheus) {
			continue
		}
		port := metricServicePort(svc, adapter.backend)
		if port == 0 {
			continue
		}
		endpoint := MetricEndpoint{Backend: adapter.backend, Namespace: svc.Namespace, Service: svc.Name, Port: port}
		evidence := "Service name or labels"
		if owner != "" {
			evidence = "Operator resource " + svc.Namespace + "/" + owner
		}
		result = append(result, MetricCandidate{Endpoint: endpoint, Evidence: evidence, Owner: owner})
	}
	return result
}

// DiscoverMetricServices reads a single Service inventory shared by all
// authorized adapters. Detection never queries a candidate or selects a tenant.
func (c *Client) DiscoverMetricServices(ctx context.Context, contextName string, allowed map[string]bool) ([]MetricCandidate, error) {
	if !allowed[Prometheus] && !allowed[VictoriaMetrics] {
		return nil, nil
	}
	cs, err := c.getClientsetForContext(contextName)
	if err != nil {
		return nil, err
	}
	services, ok := StoreList[corev1.Service](WithStoreRead(ctx), c, contextName, "services", "")
	if !ok {
		opts := metav1.ListOptions{Limit: 500}
		for page := 0; page < 20; page++ {
			list, err := cs.CoreV1().Services("").List(ctx, opts)
			if err != nil {
				return nil, fmt.Errorf("list Services: %w", err)
			}
			services = append(services, list.Items...)
			opts.Continue = list.Continue
			if opts.Continue == "" {
				break
			}
		}
		if opts.Continue != "" {
			return nil, errors.New("too many Services for automatic discovery, enter a Service manually")
		}
	}
	candidates := []MetricCandidate{}
	for _, adapter := range metricAdapters {
		if !allowed[adapter.provider] {
			continue
		}
		owners := metricOwners(ctx, cs, adapter.resource)
		candidates = append(candidates, metricCandidates(services, adapter, owners)...)
	}
	// The operator's headless prometheus-operated Service covers every
	// instance in a namespace. Prefer the targeted Service(s) when present.
	targeted := map[string]bool{}
	for _, item := range candidates {
		if e := item.Endpoint; e.Backend == Prometheus && e.Service != "prometheus-operated" && item.Owner != "" {
			targeted[e.Namespace] = true
		}
	}
	seen := map[MetricEndpoint]bool{}
	result := []MetricCandidate{}
	for _, item := range candidates {
		e := item.Endpoint
		if seen[e] || e.Backend == Prometheus && e.Service == "prometheus-operated" && targeted[e.Namespace] {
			continue
		}
		seen[e] = true
		result = append(result, item)
	}
	sort.Slice(result, func(i, j int) bool {
		l, r := result[i].Endpoint, result[j].Endpoint
		if l.Namespace != r.Namespace {
			return l.Namespace < r.Namespace
		}
		if l.Service != r.Service {
			return l.Service < r.Service
		}
		return l.Backend < r.Backend
	})
	if len(result) > 24 {
		return nil, errors.New("more than 24 candidate Services, enter a Service manually")
	}
	return result, nil
}
