package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"k8s.io/client-go/tools/clientcmd"
	api "k8s.io/client-go/tools/clientcmd/api"
	"kubikles/pkg/k8s"
)

// The API fixture exposes just enough of a real Service proxy to exercise
// the application bridge, including permission changes and stale IDs.
type metricsAPI struct {
	services                     []string
	declared                     atomic.Int32
	listDenied, forbidden, block atomic.Bool
	lists, queries               atomic.Int32
	started, cancelled           chan struct{}
	first, last                  sync.Once
}

func (f *metricsAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.URL.Path == "/api/v1/services" {
		f.lists.Add(1)
		if f.listDenied.Load() {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		items := make([]any, 0)
		for _, svc := range f.services[:f.declared.Load()] {
			items = append(items, map[string]any{
				"metadata": map[string]string{"namespace": "ops", "name": svc},
				"spec":     map[string]any{"ports": []any{map[string]any{"name": "web", "port": 8080}}},
			})
		}
		json.NewEncoder(w).Encode(map[string]any{"apiVersion": "v1", "kind": "ServiceList", "items": items})
		return
	}
	if r.Method != "POST" || !strings.Contains(r.URL.Path, "/proxy/") {
		http.NotFound(w, r)
		return
	}
	f.queries.Add(1)
	if f.forbidden.Load() {
		http.Error(w, "access denied", http.StatusForbidden)
		return
	}
	query := r.FormValue("query")
	if f.block.Load() && query != "vector(1)" && strings.Contains(query, "container_cpu_usage_seconds_total") {
		f.first.Do(func() { close(f.started) })
		select {
		case <-r.Context().Done():
			f.last.Do(func() { close(f.cancelled) })
		case <-time.After(4 * time.Second):
		}
		return
	}
	now := time.Now().Unix()
	if strings.HasSuffix(r.URL.Path, "query_range") {
		fmt.Fprintf(w, `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"container":"worker"},"values":[[%d,"1"]]}]}}`, now)
		return
	}
	v := int64(1)
	if query != "vector(1)" {
		v = now - 20
	}
	fmt.Fprintf(w, `{"status":"success","data":{"resultType":"vector","result":[{"value":[%d,"%d"]}]}}`, now, v)
}

func newMetricsApp(t *testing.T, serviceNames ...string) (*App, *metricsAPI) {
	t.Helper()
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("KUBECONFIG", "")
	f := &metricsAPI{services: serviceNames, started: make(chan struct{}), cancelled: make(chan struct{})}
	f.declared.Store(int32(len(serviceNames)))
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	config := api.NewConfig()
	config.CurrentContext = "test"
	config.Clusters["cluster"] = &api.Cluster{Server: srv.URL}
	config.AuthInfos["operator"] = &api.AuthInfo{}
	for _, name := range []string{"test", "second"} {
		config.Contexts[name] = &api.Context{Cluster: "cluster", AuthInfo: "operator"}
	}
	file := filepath.Join(root, ".kube", "config")
	if err := clientcmd.WriteToFile(*config, file); err != nil {
		t.Fatal(err)
	}
	client, err := k8s.NewClientForContext("test", []string{file})
	if err != nil {
		t.Fatal(err)
	}
	a := &App{k8sClient: client, metricsRequestManager: NewMetricsRequestManager(), prometheusConfigPath: filepath.Join(root, "prometheus_config.json")}
	a.plugins = loadPlugins(a, fstest.MapFS{}, filepath.Join(root, "plugins.json"), "", []bundledPlugin{prometheusPlugin, victoriaMetricsPlugin})
	t.Cleanup(a.metrics.invalidate)
	return a, f
}

func resolved(t *testing.T, a *App) MetricSources {
	t.Helper()
	d, err := a.GetMetricsSources("test")
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func TestMetricsAutoKeepsPreviouslyVerifiedChoices(t *testing.T) {
	a, f := newMetricsApp(t, "prometheus", "vmsingle-test")
	d := resolved(t, a)
	if len(d.Sources) != 1 || d.History.Problem != "" || d.Live.Problem != "" || d.Live.Manual || d.History.Manual {
		t.Fatalf("first choice: %+v", d)
	}
	for range 3 {
		if got := resolved(t, a); got.Generation != d.Generation || got.History.SourceID != d.History.SourceID {
			t.Fatal("unstable generation or ID")
		}
	}
	if f.lists.Load() != 1 || f.queries.Load() != 4 {
		t.Fatalf("discovery repeated: %d lists, %d queries", f.lists.Load(), f.queries.Load())
	}
	s, err := a.metricSession("test")
	if err != nil {
		t.Fatal(err)
	}
	s.checkedAt = time.Now().Add(-10 * time.Minute)
	if got := resolved(t, a); got.Live.SourceID != d.Live.SourceID || f.lists.Load() != 1 || f.queries.Load() != 8 {
		t.Fatal("expected revalidation without discovery or new IDs")
	}
	if _, err := a.SetPluginPermission(k8s.VictoriaMetrics, discoverMetrics, true); err != nil {
		t.Fatal(err)
	}
	next := resolved(t, a)
	if len(next.Sources) != 2 || next.History.SourceID != next.Sources[0].ID || next.Live.SourceID != next.Sources[0].ID || next.Sources[0].Endpoint.Backend != k8s.Prometheus {
		t.Fatalf("lost verified auto choice: %+v", next)
	}
	if err := a.SelectMetricsSource("test", d.Generation, "history", d.History.SourceID); !errors.Is(err, errMetricSourceChanged) {
		t.Fatalf("stale choice accepted: %v", err)
	}
	if err := a.SelectMetricsSource("test", next.Generation, "history", next.Sources[1].ID); err != nil {
		t.Fatal(err)
	}
	saved := resolved(t, a)
	if saved.Live.Manual || !saved.History.Manual || saved.History.SourceID == saved.Live.SourceID {
		t.Fatalf("history overwrote the live choice: %+v", saved)
	}
	if err := a.SelectMetricsSource("test", saved.Generation, "history", ""); err != nil {
		t.Fatal(err)
	}
	cleared := resolved(t, a)
	if cleared.History.Manual || !strings.Contains(cleared.History.Problem, "Multiple") || cleared.Live.SourceID == "" {
		t.Fatalf("independent reset: %+v", cleared)
	}
}

func TestMetricsManualSelectionWithoutListingSurvivesRevocation(t *testing.T) {
	a, f := newMetricsApp(t)
	f.listDenied.Store(true)
	d := resolved(t, a)
	if d.DiscoveryError == "" || f.queries.Load() != 0 {
		t.Fatalf("expected denied inventory, got %+v", d)
	}
	e := k8s.MetricEndpoint{Backend: k8s.VMCluster, Namespace: "ops", Service: "vmselect-team", Port: 8481}
	if _, err := a.TestMetricsService("test", d.Generation, e); !errors.Is(err, k8s.ErrMetricTenant) || f.queries.Load() != 0 {
		t.Fatalf("queried without tenant: %v", err)
	}
	e.Tenant = "0"
	src, err := a.TestMetricsService("test", d.Generation, e)
	if err != nil || !src.Check.Range || src.Prefix != "/select/0/prometheus" {
		t.Fatalf("manual test %+v %v", src, err)
	}
	if src.Check.CoverageAt == 0 || len(src.Check.CPUHistory) != 31 || len(src.Check.MemoryHistory) != 31 {
		t.Fatalf("missing manual coverage checks: %+v", src.Check)
	}
	if err := a.SelectMetricsSource("test", d.Generation, "both", "unknown"); err == nil {
		t.Fatal("unknown ID accepted")
	}
	if err := a.SelectMetricsSource("test", d.Generation, "both", src.ID); err != nil {
		t.Fatal(err)
	}
	d = resolved(t, a)
	if d.Live.SourceID != d.History.SourceID || d.Live.Problem != "" || !d.Live.Manual || !d.History.Manual {
		t.Fatal(d)
	}
	calls := f.queries.Load()
	if _, err := a.SetPluginPermission(k8s.VictoriaMetrics, queryMetrics, false); err != nil {
		t.Fatal(err)
	}
	paused := resolved(t, a)
	if _, err := a.TestMetricsService("test", paused.Generation, e); err == nil {
		t.Fatal("manual query permitted after revocation")
	}
	live, err := a.GetLivePodMetrics("test", "auto")
	if err != nil || live.Available || live.Error == "" || !paused.Live.Manual || paused.History.Problem == "" || paused.Sources[0].Endpoint != e || f.queries.Load() != calls {
		t.Fatalf("paused choice was lost or queried: %v %+v %v", err, paused, live)
	}
	if _, err := a.SetPluginPermission(k8s.VictoriaMetrics, queryMetrics, true); err != nil {
		t.Fatal(err)
	}
	resumed := resolved(t, a)
	if resumed.History.Problem != "" || f.queries.Load() <= calls || resumed.History.SourceID == d.History.SourceID {
		t.Fatal("no revalidation")
	}
	f.forbidden.Store(true)
	failed, err := a.RescanMetricsSources("test")
	if err != nil || !failed.History.Manual || !strings.Contains(failed.History.Problem, "Access denied") {
		t.Fatalf("failed explicit source: %+v %v", failed, err)
	}
}

func TestMetricsVMClusterReplacesTenantPlaceholder(t *testing.T) {
	a, f := newMetricsApp(t, "vmselect-team")
	if _, err := a.SetPluginPermission(k8s.VictoriaMetrics, discoverMetrics, true); err != nil {
		t.Fatal(err)
	}
	d := resolved(t, a)
	if len(d.Sources) != 1 || d.Sources[0].Check.Problem != "tenant required" || f.queries.Load() != 0 {
		t.Fatal("discovery probed a cluster without a tenant")
	}
	e := d.Sources[0].Endpoint
	e.Tenant = "0"
	manual, err := a.TestMetricsService("test", d.Generation, e)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.SelectMetricsSource("test", d.Generation, "history", manual.ID); err != nil {
		t.Fatal(err)
	}
	next := resolved(t, a)
	if len(next.Sources) != 1 || next.Sources[0].Endpoint != e || next.History.Problem != "" {
		t.Fatalf("unexpected VMCluster choices: %+v", next)
	}
}

func TestMetricsLegacyConfigAndClusterConfirmation(t *testing.T) {
	for _, manual := range []bool{false, true} {
		t.Run(fmt.Sprint(manual), func(t *testing.T) {
			a, f := newMetricsApp(t)
			method := "service"
			if manual {
				method = "manual"
			}
			original := fmt.Sprintf(`{"test":{"available":true,"namespace":"ops","service":"legacy","port":8080,"detectionMethod":%q}}`, method)
			if err := os.WriteFile(a.prometheusConfigPath, []byte(original), 0600); err != nil {
				t.Fatal(err)
			}
			a.loadPrometheusConfigs()
			d := resolved(t, a)
			if d.History.Manual != manual || d.History.SourceID == "" || d.Live.Manual || d.Sources[0].Prefix != "" {
				t.Fatalf("migration: %+v", d)
			}
			if b, err := os.ReadFile(a.prometheusConfigPath); err != nil || string(b) != original {
				t.Fatal("migration modified the legacy file")
			}
			st, err := os.Stat(a.metrics.path)
			if err != nil || st.Mode().Perm()&0077 != 0 {
				t.Fatalf("expected private choices file: %v %v", st, err)
			}
			a.metrics.invalidate()
			p := a.metrics.prefs["test"]
			p.Identity = "previous-cluster"
			a.metrics.prefs["test"] = p
			before := f.queries.Load()
			d = resolved(t, a)
			if !d.ClusterChanged || len(d.Sources) != 0 || f.queries.Load() != before {
				t.Fatal("unconfirmed identity queried")
			}
			if err := a.SelectMetricsSource("test", d.Generation, "both", ""); err == nil {
				t.Fatal("must explicitly confirm identity change")
			}
			if err := a.SelectMetricsSource("test", d.Generation, "confirm-cluster", ""); err != nil {
				t.Fatal(err)
			}
			if now := resolved(t, a); now.ClusterChanged || now.History.Manual || len(now.Sources) != 0 {
				t.Fatal("prior cluster retained")
			}
		})
	}
}

func TestMetricsHistoryCancelsOnSourceChange(t *testing.T) {
	for _, reason := range []string{"tenant", "permission", "disable", "context"} {
		t.Run(reason, func(t *testing.T) {
			a, f := newMetricsApp(t)
			d := resolved(t, a)
			endpoint := k8s.MetricEndpoint{Backend: k8s.VMCluster, Namespace: "ops", Service: "vmselect-team", Port: 8481, Tenant: "0"}
			test := func(gen uint64, tenant string) string {
				endpoint.Tenant = tenant
				src, err := a.TestMetricsService("test", gen, endpoint)
				if err != nil || !src.Check.Range {
					t.Fatalf("test %s: %v %+v", tenant, err, src)
				}
				return src.ID
			}
			if err := a.SelectMetricsSource("test", d.Generation, "history", test(d.Generation, "0")); err != nil {
				t.Fatal(err)
			}
			d = resolved(t, a)
			other := test(d.Generation, "1")
			q := MetricHistoryRequest{Operation: "pod", Context: "test", Generation: d.Generation, SourceID: d.History.SourceID, RequestID: "current", Name: "pod", Namespace: "ops"}
			f.block.Store(true)
			done := make(chan error, 1)
			go func() { _, err := a.ReadMetricsHistory(q); done <- err }()
			select {
			case <-f.started:
			case <-time.After(3 * time.Second):
				t.Fatal("request never started")
			}
			var err error
			switch reason {
			case "tenant":
				err = a.SelectMetricsSource("test", d.Generation, "history", other)
			case "permission":
				_, err = a.SetPluginPermission(k8s.VictoriaMetrics, queryMetrics, false)
			case "disable":
				_, err = a.SetPluginEnabled(k8s.VictoriaMetrics, false)
			case "context":
				if err = a.k8sClient.SwitchContext("second"); err == nil {
					a.k8sClient.WaitForWarmup()
					a.metrics.invalidate()
				}
			}
			if err != nil {
				t.Fatal(err)
			}
			select {
			case err := <-done:
				if !errors.Is(err, errMetricSourceChanged) && !errors.Is(err, context.Canceled) {
					t.Fatalf("late result returned: %v", err)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("history did not stop")
			}
			select {
			case <-f.cancelled:
			case <-time.After(2 * time.Second):
				t.Fatal("upstream was not cancelled")
			}
			if _, err := a.ReadMetricsHistory(q); !errors.Is(err, errMetricSourceChanged) {
				t.Fatalf("stale ID accepted: %v", err)
			}
		})
	}
}

func TestMetricsManagedAndDamagedPreferences(t *testing.T) {
	a, _ := newMetricsApp(t, "prometheus")
	a.plugins = loadPlugins(a, nil, a.plugins.path, "", []bundledPlugin{prometheusPlugin, victoriaMetricsPlugin})
	d := resolved(t, a)
	if !d.Managed || d.History.Problem != "" {
		t.Fatal(d)
	}
	if err := a.SelectMetricsSource("test", d.Generation, "both", d.History.SourceID); err == nil {
		t.Fatal("server mutation allowed")
	}
	if err := a.SavePrometheusConfig("ops", "prometheus", 8080); err == nil {
		t.Fatal("legacy server mutation allowed")
	}
	a.metrics.invalidate()
	path := a.metrics.path
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("server created desktop preferences")
	}
	if err := os.WriteFile(path, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	a.metrics.prefs = nil
	if _, err := a.GetMetricsSources("test"); err == nil {
		t.Fatal("invalid preferences were ignored")
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != "{" {
		t.Fatal("damaged preferences overwritten")
	}
}

func TestMetricsResolutionCapabilities(t *testing.T) {
	fresh := time.Now().UnixMilli()
	good := MetricSource{ID: "a", Endpoint: k8s.MetricEndpoint{Backend: k8s.Prometheus}, Check: k8s.MetricCheck{Instant: true, Range: true, CPU: true, Memory: true, SampleAt: fresh}}
	instant := good
	instant.ID = "b"
	instant.Endpoint.Backend = k8s.VMSingle
	instant.Check.Range = false
	instant.Check.RangeProblem = "Range denied"
	if live := chooseMetrics([]MetricSource{instant}, nil, false, "", nil); live.SourceID != "b" {
		t.Fatal(live)
	}
	if h := chooseMetrics([]MetricSource{instant}, nil, true, "", nil); h.SourceID != "" || h.Problem == "" {
		t.Fatal(h)
	}
	both := []MetricSource{good, instant}
	if live := chooseMetrics(both, nil, false, "", nil); live.SourceID != "" || !strings.Contains(live.Problem, "Multiple") {
		t.Fatal(live)
	}
	if h := chooseMetrics(both, nil, true, "", nil); h.SourceID != "a" {
		t.Fatal(h)
	}
	if h := chooseMetrics(both, &instant.Endpoint, true, "", nil); h.SourceID != "b" || h.Problem != "Range denied" {
		t.Fatal(h)
	}
	good.Check.SampleAt = time.Now().Add(-time.Hour).UnixMilli()
	if live := chooseMetrics([]MetricSource{good}, nil, false, "", nil); live.SourceID != "" {
		t.Fatal(live)
	}
	if h := chooseMetrics([]MetricSource{good}, nil, true, "", nil); h.SourceID != "a" {
		t.Fatal(h)
	}
}
