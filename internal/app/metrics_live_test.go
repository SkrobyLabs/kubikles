package app

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"kubikles/pkg/k8s"
	"kubikles/pkg/rows"
)

// Opt in explicitly. The fixture only reads the named cluster and makes all
// preference changes inside a disposable directory. Avoid logging workloads.
func TestLiveMetricsProvider(t *testing.T) {
	name := os.Getenv("KUBIKLES_LIVE_METRICS_CONTEXT")
	if name == "" {
		t.Skip("set KUBIKLES_LIVE_METRICS_CONTEXT to run against a real cluster")
	}
	backend, ns, svc := os.Getenv("KUBIKLES_LIVE_METRICS_BACKEND"), os.Getenv("KUBIKLES_LIVE_METRICS_NAMESPACE"), os.Getenv("KUBIKLES_LIVE_METRICS_SERVICE")
	if (backend != k8s.Prometheus && backend != k8s.VMSingle) || ns == "" || svc == "" {
		t.Fatal("specify a prometheus or vmsingle Service explicitly")
	}
	client, err := k8s.NewClientForContext(name, filepath.SplitList(os.Getenv("KUBIKLES_LIVE_METRICS_KUBECONFIG")))
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	a := &App{k8sClient: client, metricsRequestManager: NewMetricsRequestManager(), prometheusConfigPath: filepath.Join(dir, "prometheus_config.json")}
	t.Cleanup(a.metrics.invalidate)
	a.plugins = loadPlugins(a, fstest.MapFS{}, filepath.Join(dir, "plugins.json"), "", []bundledPlugin{prometheusPlugin, victoriaMetricsPlugin})
	if backend == k8s.VMSingle {
		if _, err := a.SetPluginPermission(k8s.VictoriaMetrics, discoverMetrics, true); err != nil {
			t.Fatal(err)
		}
	}
	data, err := a.GetMetricsSources(name)
	if err != nil {
		t.Fatal(err)
	}
	if data.DiscoveryError != "" {
		t.Fatal(data.DiscoveryError)
	}
	var source MetricSource
	for _, src := range data.Sources {
		e := src.Endpoint
		t.Logf("%s %s/%s:%d instant=%t range=%t cpu=%t memory=%t %s %s %s", e.Backend, e.Namespace, e.Service, e.Port, src.Check.Instant, src.Check.Range, src.Check.CPU, src.Check.Memory, src.Check.Problem, src.Check.RangeProblem, src.Check.UsageProblem)
		if e.Backend == backend && e.Namespace == ns && e.Service == svc {
			source = src
		}
	}
	if source.ID == "" || !source.Check.Range || !source.Check.Fresh(time.Now()) {
		t.Fatal("requested endpoint did not pass discovery, instant, range and sample verification")
	}
	if err := a.SelectMetricsSource(name, data.Generation, "both", source.ID); err != nil {
		t.Fatal(err)
	}
	data, err = a.GetMetricsSources(name)
	if err != nil || data.Live.Problem != "" || data.History.Problem != "" || data.Live.SourceID == "" || data.Live.SourceID != data.History.SourceID {
		t.Fatalf("selection failed: %v, %s, %s", err, data.Live.Problem, data.History.Problem)
	}
	pods, err := a.GetLivePodMetrics(name, "auto")
	if err != nil {
		t.Fatal(err)
	}
	if !pods.Available || len(pods.Metrics) == 0 || pods.Source != source.Endpoint.Provider() || !strings.Contains(pods.SourceLabel, "/"+svc+":") {
		t.Fatalf("live pods: %s %s", pods.SourceLabel, pods.Error)
	}
	nodes, err := a.GetLiveNodeMetrics(name, "auto")
	if err != nil {
		t.Fatal(err)
	}
	if !nodes.Available || len(nodes.Metrics) == 0 || pods.SourceLabel != nodes.SourceLabel {
		t.Fatalf("live nodes: %s %s", nodes.SourceLabel, nodes.Error)
	}
	t.Logf("source %s, live pods=%d nodes=%d", nodes.SourceLabel, len(pods.Metrics), len(nodes.Metrics))
	// The default windowed lists use the overlay pollers. Require the
	// selected provider on those calls as well as on the legacy hooks.
	overlays := newOverlaySources()
	defer overlays.close()
	a.wireOverlayBackends(overlays)
	for kind, read := range map[string]func(context.Context, string) rows.OverlayResult{
		"pod": overlays.fetchPods, "node": overlays.fetchNodes, "namespace": overlays.fetchNamespaces,
	} {
		result := read(t.Context(), name)
		if !result.Available || len(result.Records) == 0 || result.SourceLabel != pods.SourceLabel {
			t.Fatalf("%s overlay missing, empty or from a different provider", kind)
		}
		t.Logf("verified %s overlay, %d rows", kind, len(result.Records))
	}
	// Use a real Deployment and one of its sampled pods from the monitoring
	// namespace so all chart checks cover the same workload.
	deployments, err := client.ListDeployments(ns)
	if err != nil {
		t.Fatal(err)
	}
	var pod, controller string
	for _, d := range deployments {
		if d.Status.ReadyReplicas == 0 {
			continue
		}
		for _, p := range pods.Metrics {
			if p.Namespace == ns && strings.HasPrefix(p.Name, d.Name+"-") && p.MemoryUsage > 0 {
				pod, controller = p.Name, d.Name
				break
			}
		}
		if pod != "" {
			break
		}
	}
	if pod == "" {
		t.Fatal("expected a monitored Deployment in the Service namespace")
	}
	end := time.Now().Truncate(time.Minute)
	q := MetricHistoryRequest{Context: name, SourceID: data.History.SourceID, Generation: data.Generation, StartMs: end.Add(-15 * time.Minute).UnixMilli(), EndMs: end.UnixMilli(), ControllerType: "deployment", Namespace: ns}
	for _, op := range []string{"pod", "controller", "node", "namespace"} {
		t.Run(op, func(t *testing.T) {
			req := q
			req.Operation, req.RequestID = op, "live-"+op
			req.Name = map[string]string{"pod": pod, "controller": controller, "node": nodes.Metrics[0].Name}[op]
			result, err := a.ReadMetricsHistory(req)
			if err != nil {
				t.Fatal(err)
			}
			cpu, memory := 0, 0
			switch op {
			case "pod":
				for _, container := range result.Pod.Containers {
					cpu += len(container.CPU)
					memory += len(container.Memory)
				}
			case "controller":
				cpu, memory = len(result.Controller.CPU.Usage), len(result.Controller.Memory.Usage)
			case "namespace":
				cpu, memory = len(result.Namespace.CPU), len(result.Namespace.Memory)
			case "node":
				cpu, memory = len(result.Node.CPU.Usage), len(result.Node.Memory.Usage)
			}
			t.Logf("15 minutes, CPU=%d memory=%d samples", cpu, memory)
			if cpu == 0 || memory == 0 {
				t.Fatal("missing usage history")
			}
		})
	}
	if _, err := a.SetPluginPermission(source.Endpoint.Provider(), queryMetrics, false); err != nil {
		t.Fatal(err)
	}
	q.Operation, q.Name = "pod", pod
	if _, err := a.ReadMetricsHistory(q); err == nil {
		t.Fatal("revoked selection still accepted")
	}
}
