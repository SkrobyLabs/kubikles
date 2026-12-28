package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestMetricEndpointValidation(t *testing.T) {
	base := MetricEndpoint{Backend: VMCluster, Namespace: "ops", Service: "vmselect-dev", Port: 8088}
	if _, err := base.Prefix(); !errors.Is(err, ErrMetricTenant) {
		t.Fatalf("missing tenant: %v", err)
	}
	for _, tenant := range []string{"-1", "1:2", "multitenant", "1.5", "01", "4294967296", "../1", "17/"} {
		e := base
		e.Tenant = tenant
		if _, err := e.Prefix(); err == nil {
			t.Errorf("accepted account %q", tenant)
		}
	}
	for _, mutate := range []func(*MetricEndpoint){
		func(e *MetricEndpoint) { e.Backend = "unknown" },
		func(e *MetricEndpoint) { e.Backend = Prometheus },
		func(e *MetricEndpoint) { e.Backend = VMSingle },
		func(e *MetricEndpoint) { e.Namespace = "ops/other" },
		func(e *MetricEndpoint) { e.Service = "https://service" },
		func(e *MetricEndpoint) { e.Port = 0 },
		func(e *MetricEndpoint) { e.Port = 65536 },
	} {
		e := base
		e.Tenant = "0"
		mutate(&e)
		if _, err := e.Prefix(); err == nil {
			t.Errorf("accepted %+v", e)
		}
	}
}

func TestMetricsDiscoverySharesServiceInventoryAndChecksGrants(t *testing.T) {
	svc := func(name string, port int32) corev1.Service {
		return corev1.Service{ObjectMeta: metav1.ObjectMeta{Namespace: "ops", Name: name},
			Spec: corev1.ServiceSpec{Ports: []corev1.ServicePort{{Name: "web", Port: port}}}}
	}
	labelled := svc("custom", 6789)
	labelled.Spec.Selector = map[string]string{"app.kubernetes.io/name": "vmsingle"}
	ext := svc("vmsingle-outside", 8428)
	ext.Spec.Type = corev1.ServiceTypeExternalName
	prom := svc("stack-prometheus", 9010)
	prom.Spec.Selector = map[string]string{"prometheus": "stack"}
	vm := svc("vmselect-a", 9001)
	vm.Spec.Ports = append([]corev1.ServicePort{{Name: "grpc", Port: 8401}}, vm.Spec.Ports...)
	var lists, operator, vmop atomic.Int32
	c := newAPIServerClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method != "GET" {
			t.Errorf("unexpected probe %s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		switch r.URL.Path {
		case "/api/v1/services":
			lists.Add(1)
			json.NewEncoder(w).Encode(corev1.ServiceList{Items: []corev1.Service{
				svc("prometheus-operated", 9090), prom, vm, labelled, ext, svc("vminsert-a", 8480),
				svc("vmstorage-a", 8482), svc("vmagent-prometheus", 9090), svc("alertmanager-prometheus", 9090),
				svc("prometheus-operator", 9090), svc("node-exporter", 9090), svc("victoria-read", 8428),
			}})
		case "/apis/monitoring.coreos.com/v1/prometheuses":
			operator.Add(1)
			fmt.Fprint(w, `{"items":[{"metadata":{"namespace":"ops","name":"stack"}}]}`)
		default:
			if !strings.HasPrefix(r.URL.Path, "/apis/operator.victoriametrics.com/") {
				t.Errorf("unexpected request %s", r.URL.Path)
			}
			vmop.Add(1)
			http.NotFound(w, r)
		}
	}))
	discover := func(allowed map[string]bool) []MetricCandidate {
		t.Helper()
		out, err := c.DiscoverMetricServices(t.Context(), "test-context", allowed)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	if got := discover(nil); len(got) != 0 || lists.Load() != 0 || operator.Load() != 0 || vmop.Load() != 0 {
		t.Fatal("unauthorized inventory read")
	}
	only := discover(map[string]bool{Prometheus: true})
	if len(only) != 1 || only[0].Endpoint.Service != "stack-prometheus" || only[0].Endpoint.Port != 9010 || only[0].Owner != "stack" || vmop.Load() != 0 {
		t.Fatalf("prometheus discovery: %+v", only)
	}
	all := discover(map[string]bool{Prometheus: true, VictoriaMetrics: true})
	if lists.Load() != 2 || operator.Load() != 2 || vmop.Load() != 2 || len(all) != 4 {
		t.Fatalf("inventory %+v, calls %d/%d/%d", all, lists.Load(), operator.Load(), vmop.Load())
	}
	if all[0].Endpoint.Backend != VMSingle || all[0].Endpoint.Port != 6789 || all[3].Endpoint.Backend != VMCluster || all[3].Endpoint.Port != 9001 || all[3].Endpoint.Tenant != "" {
		t.Fatal(all)
	}
}

func TestMetricsProviderRoutesAndHistory(t *testing.T) {
	for _, tc := range []struct{ backend, tenant, prefix string }{
		{Prometheus, "", ""}, {VMSingle, "", "/prometheus"}, {VMCluster, "0", "/select/0/prometheus"}, {VMCluster, "17", "/select/17/prometheus"},
	} {
		t.Run(tc.backend+tc.tenant, func(t *testing.T) {
			instant, ranges := atomic.Int32{}, atomic.Int32{}
			c := newAPIServerClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				path := "/api/v1/namespaces/ops/services/metrics:8088/proxy" + tc.prefix + "/api/v1/query"
				if r.Method != "POST" || r.URL.RawQuery != "" || r.Header.Get("Content-Type") != "application/x-www-form-urlencoded" || r.ParseForm() != nil {
					t.Errorf("expected a form-encoded POST, received %s %v", r.Method, r.URL)
					http.NotFound(w, r)
					return
				}
				q := r.PostForm.Get("query")
				if q == "" {
					t.Error("no query")
				}
				w.Header().Set("Content-Type", "application/json")
				now := time.Now().Unix()
				switch r.URL.Path {
				case path:
					instant.Add(1)
					value := int64(1)
					if strings.HasPrefix(q, "max(timestamp(") {
						value = now - 10
					} else if q != "vector(1)" {
						t.Errorf("unexpected probe %s", q)
					}
					if len(r.PostForm) != 1 {
						t.Errorf("instant parameters: %v", r.PostForm)
					}
					fmt.Fprintf(w, `{"status":"success","data":{"resultType":"vector","result":[{"metric":{},"value":[%d,"%d"]}]}}`, now, value)
				case path + "_range":
					ranges.Add(1)
					f := r.PostForm
					if len(f) != 4 || f.Get("start") == "" || f.Get("end") == "" || f.Get("step") == "" || (q == "vector(1)" && f.Get("step") != "60") {
						t.Errorf("range form: %v", f)
					}
					fmt.Fprintf(w, `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"container":"app"},"values":[[%d,"1"]]}]}}`, now)
				default:
					t.Errorf("wrong metrics route %s", r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			e := MetricEndpoint{Backend: tc.backend, Namespace: "ops", Service: "metrics", Port: 8088, Tenant: tc.tenant}
			ctx := t.Context()
			const name = "test-context"
			target, err := c.BindMetrics(name, e)
			if err != nil {
				t.Fatal(err)
			}
			check := c.VerifyMetrics(ctx, name, target)
			if !check.Fresh(time.Now()) || !check.Range || instant.Load() != 3 || ranges.Load() != 1 {
				t.Fatalf("probe %+v", check)
			}
			end := time.Now()
			start := end.Add(-15 * time.Minute)
			p, err := c.GetPodMetricsHistoryWithContext(ctx, name, target, "ns", "pod", "all", start, end, 150)
			if err != nil || len(p.Containers) != 1 || len(p.Containers[0].CPU) != 1 || len(p.Containers[0].Memory) != 1 {
				t.Fatalf("pod %+v: %v", p, err)
			}
			d, err := c.GetControllerMetricsHistoryWithContext(ctx, name, target, "ns", "web", "deployment", start, end, 150)
			if err != nil || len(d.CPU.Usage) != 1 || len(d.Memory.Usage) != 1 {
				t.Fatalf("deployment %+v: %v", d, err)
			}
			n, err := c.GetNodeMetricsHistoryWithContext(ctx, name, target, "one", start, end, 150)
			if err != nil || len(n.CPU.Usage) != 1 || len(n.Memory.Usage) != 1 {
				t.Fatalf("node %+v: %v", n, err)
			}
			ns, err := c.GetNamespaceMetricsHistoryWithContext(ctx, name, target, "ns", start, end, 150)
			if err != nil || len(ns.CPU) != 1 || len(ns.Memory) != 1 {
				t.Fatalf("namespace %+v: %v", ns, err)
			}
			if _, err := c.GetNodeMemoryDiagnosticsHistoryWithContext(ctx, name, target, "one", start, end, 150); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestMetricsProbeFailures(t *testing.T) {
	for _, tc := range []struct{ kind, want string }{
		{"denied", "access denied"}, {"html", "html"}, {"bad-vector", "unexpected result"}, {"stale", "stale"}, {"missing", "missing"}, {"instant-only", "range"}, {"unreachable", "unreachable"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			c := newAPIServerClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch tc.kind {
				case "denied":
					http.Error(w, "no access", http.StatusForbidden)
					return
				case "unreachable":
					http.Error(w, "no endpoints", http.StatusServiceUnavailable)
					return
				case "html":
					fmt.Fprint(w, "  <html>sign in</html>")
					return
				}
				if strings.HasSuffix(r.URL.Path, "query_range") {
					if tc.kind == "instant-only" {
						http.Error(w, "unsupported", 400)
						return
					}
					fmt.Fprint(w, `{"status":"success","data":{"resultType":"matrix","result":[{"values":[[1000,"1"]]}]}}`)
					return
				}
				now := time.Now().Unix()
				v := int64(1)
				if r.FormValue("query") != "vector(1)" {
					if tc.kind == "missing" {
						fmt.Fprint(w, `{"status":"success","data":{"resultType":"vector","result":[]}}`)
						return
					}
					v = now
					if tc.kind == "stale" {
						v -= 400
					}
				} else if tc.kind == "bad-vector" {
					v = 2
				}
				fmt.Fprintf(w, `{"status":"success","data":{"resultType":"vector","result":[{"value":[%d,"%d"]}]}}`, now, v)
			}))
			check := c.VerifyMetrics(t.Context(), "test-context", testPrometheusInfo())
			if tc.kind == "instant-only" {
				if check.Range || check.RangeProblem == "" || !check.Fresh(time.Now()) {
					t.Fatalf("should still serve live data: %+v", check)
				}
			} else if !strings.Contains(strings.ToLower(check.Problem+" "+check.UsageProblem), tc.want) || check.Fresh(time.Now()) {
				t.Fatalf("unexpected result %+v", check)
			}
		})
	}
	if !strings.Contains(metricFailure(context.DeadlineExceeded), "timed out") {
		t.Fatal("missing timeout reason")
	}
}

func TestMetricsTransportSharesRequestsAndCancelsTheLastWaiter(t *testing.T) {
	var calls atomic.Int32
	transport := new(metricTransport)
	arrived, release := make(chan struct{}), make(chan struct{})
	fetch := func(ctx context.Context) ([]byte, error) {
		if calls.Add(1) == 1 {
			close(arrived)
		}
		select {
		case <-release:
			return []byte("ok"), nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	a, cancel := context.WithCancel(t.Context())
	one, two := make(chan error, 1), make(chan error, 1)
	key := url.Values{"query": {"up"}}.Encode()
	go func() { _, err := transport.share(a, key, fetch); one <- err }()
	<-arrived
	go func() { _, err := transport.share(t.Context(), key, fetch); two <- err }()
	for limit := time.Now().Add(3 * time.Second); ; {
		transport.mu.Lock()
		waiting := transport.calls[key].waiting
		transport.mu.Unlock()
		if waiting == 2 {
			break
		}
		if time.Now().After(limit) {
			t.Fatal("second consumer never joined")
		}
		time.Sleep(time.Millisecond)
	}
	cancel()
	if !errors.Is(<-one, context.Canceled) {
		t.Fatal("first request not cancelled")
	}
	close(release)
	if err := <-two; err != nil || calls.Load() != 1 {
		t.Fatalf("remaining consumer: %v, calls %d", err, calls.Load())
	}
	ctx, stop := context.WithCancel(t.Context())
	unwound := make(chan struct{})
	_, err := transport.share(ctx, key, func(upstream context.Context) ([]byte, error) {
		stop()
		<-upstream.Done()
		close(unwound)
		return nil, upstream.Err()
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	select {
	case <-unwound:
	case <-time.After(time.Second):
		t.Fatal("upstream still running")
	}
}

func TestMetricResponseLimitsAndMissingSamples(t *testing.T) {
	if got := appendMetricPoints(nil, [][]any{{}, {1.0, "NaN"}, {1.0, "+Inf"}, {2.0, "invalid"}, {nil, "3"}, {3.25, "0"}}); len(got) != 1 || got[0].Timestamp != 3250 || got[0].Value != 0 {
		t.Fatalf("expected only the real zero: %v", got)
	}
	for _, payload := range []string{
		`{"status":"success","data":{"resultType":"vector","result":[]}}`,
		`{"status":"success","data":{"resultType":"matrix","result":[` + strings.Repeat("{},", maxMetricSeries) + `{}]}}`,
		`{"status":"success","data":{"resultType":"matrix","result":[{"values":[` + strings.Repeat("[],", maxMetricPoints) + `[]]}]}}`,
	} {
		if _, err := decodeMetrics([]byte(payload), "matrix"); err == nil {
			t.Fatal("unexpected range response accepted")
		}
	}
	c := newAPIServerClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(strings.Repeat(" ", maxMetricResponse+1)))
	}))
	if _, err := c.QueryPrometheus("test-context", testPrometheusInfo(), "up"); err == nil || !strings.Contains(err.Error(), "16 MiB") {
		t.Fatalf("size limit: %v", err)
	}
}

func TestDailyCoveragePreservesMissingAndStaleDays(t *testing.T) {
	end := time.Unix(1786867200, 0)
	now := float64(end.Unix())
	got := dailyCoverage([][]any{
		{now - 30*86400, fmt.Sprint(now - 30*86400)}, {now - 31*86400, "1"},
		{now - 29*86400, fmt.Sprint(now - 29*86400 - 301)}, {now - 1, fmt.Sprint(now)},
		{now - 86400, "NaN"}, {now - 86400, fmt.Sprint(now - 86400 + 61)},
		{"0", "0"}, {}, {now, fmt.Sprint(now - 90)},
	}, end)
	if got != "1"+strings.Repeat("0", 29)+"1" {
		t.Fatalf("coverage = %q", got)
	}
}
