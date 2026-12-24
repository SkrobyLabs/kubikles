package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
	auth "k8s.io/api/authorization/v1"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"kubikles/pkg/k8s"
)

func TestCapacityTotalsAndHistoryGaps(t *testing.T) {
	data := capacityReport([]k8s.NodeMetrics{{CPUCapacity: 1000, CPURequested: 400, CPUUsage: 300, MemoryUsage: 1 << 30, MemCapacity: 2 << 30}, {CPUCapacity: 3000, CPURequested: 1100, CPUUsage: 700, MemCapacity: 6 << 30}})
	plain := strings.Join(strings.Fields(data), " ")
	if !strings.Contains(plain, "CPU m 1000 1500 4000 25.0%") || !strings.Contains(plain, "RAM MiB 1024 0 8192 12.5%") {
		t.Fatal(data)
	}
	start := time.Unix(1600000000, 0)
	points := []k8s.MetricsDataPoint{{Timestamp: start.UnixMilli(), Value: 10}, {Timestamp: start.UnixMilli() + 1, Value: 2}, {Timestamp: start.UnixMilli() + 3000, Value: 0}}
	got := historyChart(points, start, start.Add(3*time.Second), 3, 1)
	if !strings.Contains(got, "10 |#? ") {
		t.Fatal(got)
	}
}

func TestTabRestoresClusterClientAndDiscardsLateRows(t *testing.T) {
	m := demoModel()
	m.cluster = "first"
	m.client = &k8s.Client{}
	m.api = &rest.RESTClient{}
	client, api := m.client, m.api
	m.custom = map[string]resource{"cr:first": {title: "First"}}
	m.tabCommand("new")
	m.dialogs = nil
	m.cluster = "second"
	m.client = &k8s.Client{}
	m.api = &rest.RESTClient{}
	m.namespace = "two"
	m.custom = map[string]resource{"cr:second": {title: "Second"}}
	stale := result{request: m.request, rows: []row{{name: "other cluster"}}}
	m.tabCommand("next")
	send(m, stale)
	if m.cluster != "first" || m.client != client || m.api != api || m.custom["cr:first"].title != "First" || len(m.rows) > 0 || m.namespace != "default" {
		t.Fatal("tab leaked cluster state")
	}
	m.tabCommand("next")
	if m.cluster != "second" || m.client == client || m.namespace != "two" || m.custom["cr:second"].title != "Second" {
		t.Fatal("second tab lost its connection")
	}
}

func TestAccessUsesSelfReviewAndHandlesEvaluationError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var obj auth.SelfSubjectAccessReview
		if r.Method != "POST" || r.URL.Path != "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews" || json.NewDecoder(r.Body).Decode(&obj) != nil || obj.Spec.ResourceAttributes == nil {
			t.Error("unexpected review")
			return
		}
		a := obj.Spec.ResourceAttributes
		if a.Verb != "get" || a.Resource != "pods" || a.Subresource != "log" || a.Namespace != "default" {
			t.Error(a)
		}
		fmt.Fprint(w, "{\"status\":{\"evaluationError\":\"unavailable\"}}")
	}))
	defer server.Close()
	m := demoModel()
	api, err := rest.UnversionedRESTClientFor(&rest.Config{Host: server.URL, ContentConfig: rest.ContentConfig{NegotiatedSerializer: scheme.Codecs.WithoutConversion()}})
	if err != nil {
		t.Fatal(err)
	}
	m.api = api
	keys(m, "A")
	m.topDialog().fields[1] = entry("Resource", "pods/log")
	keys(m, "enter")
	if !strings.Contains(m.body, "Unknown") || !strings.Contains(m.body, "unavailable") {
		t.Fatal(m.body)
	}
}

// Run the actual test binary under the tool's name so subprocess tests
// exercise PATH lookup, arguments and cancellation without a POSIX shell.
func TestMain(m *testing.M) {
	mode := os.Getenv("KUBIKLES_TEST_TOOL")
	if mode == "" {
		os.Exit(m.Run())
	}
	args := os.Args[1:]
	f, err := os.OpenFile(os.Getenv("OUT"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		panic(err)
	}
	switch mode {
	case "forward":
		fmt.Fprint(f, strings.Join(args, " "))
	case "retry":
		fmt.Fprintln(f, "try")
		f.Close()
		os.Exit(1)
	case "blocked":
		fmt.Fprintln(f, "try")
		f.Close()
		fmt.Fprintln(os.Stderr, "Unable to listen on port 8080: Only one usage of each socket address is normally permitted.\nerror: unable to listen on any of the requested ports: [{8080 80}]")
		os.Exit(1)
	case "helm":
		fmt.Fprintln(f, strings.Join(args, " "))
		if len(args) >= 5 && args[4] == "history" {
			fmt.Printf("[{\"revision\":%s}]\n", os.Getenv("REV"))
		}
		if len(args) >= 9 && args[4] == "get" {
			fmt.Println("image: api-" + args[8])
		}
	default:
		panic("unknown fixture")
	}
	f.Close()
	os.Exit(0)
}
func fakeTool(t *testing.T, bin, mode string) string {
	t.Helper()
	dir := t.TempDir()
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(dir, bin)
	if err := os.Link(self, dest); err != nil {
		data, err := os.ReadFile(self)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(dest, data, 0700); err != nil {
			t.Fatal(err)
		}
	}
	output := filepath.Join(dir, "calls")
	t.Setenv("OUT", output)
	t.Setenv("KUBIKLES_TEST_TOOL", mode)
	t.Setenv("PATH", dir)
	return output
}
func TestHelmChecksRevisionAndRequiresTypedConfirmation(t *testing.T) {
	output := fakeTool(t, "helm", "helm")
	m := demoModel()
	m.client = &k8s.Client{}
	m.kind = "Releases"
	m.rows = []row{{name: "api", ns: "team", fields: []field{{"Revision", "3"}}}}
	m.releaseDialog("Rollback")
	if m.submitRelease() != nil || len(m.dialogs) != 1 {
		t.Fatal("read-only rollback")
	}
	m.allowWrites = true
	m.submitRelease()
	d := m.topDialog()
	if d.kind != "releaseConfirm" || d.focus != 2 {
		t.Fatal("unsafe confirmation")
	}
	d.focus = 1
	if m.submitRelease() != nil {
		t.Fatal("empty confirmation")
	}
	d.fields[0] = entry("Release name", "api")
	t.Setenv("REV", "4")
	result := m.submitRelease()().(releaseResult)
	if result.err == nil {
		t.Fatal("accepted a stale revision")
	}
	calls, _ := os.ReadFile(output)
	if strings.Contains(string(calls), "rollback") {
		t.Fatal("ran a stale rollback")
	}
	t.Setenv("REV", "3")
	p := result.plan
	if err := p.apply(context.Background()); err != nil {
		t.Fatal(err)
	}
	p.action = "Upgrade"
	p.first = "library/api"
	p.second = "2.4.1"
	if err := p.apply(context.Background()); err != nil {
		t.Fatal(err)
	}
	calls, _ = os.ReadFile(output)
	for _, op := range []string{"rollback api 2 --wait", "upgrade api library/api --version 2.4.1 --reuse-values --wait"} {
		if !strings.Contains(string(calls), "--kube-context DEMO --namespace team "+op) {
			t.Fatalf("missing %s in %s", op, calls)
		}
	}
	p.first, p.second = "2", "3"
	if diff := p.diff(context.Background()); !strings.Contains(diff, "-image: api-2") || !strings.Contains(diff, "+image: api-3") {
		t.Fatal(diff)
	}
}

func TestIngressChoiceAndForwardPersistence(t *testing.T) {
	var obj map[string]any
	if err := json.Unmarshal([]byte("{\"spec\":{\"rules\":[{\"host\":\"demo\",\"http\":{\"paths\":[{\"path\":\"/api\",\"backend\":{\"service\":{\"name\":\"api\",\"port\":{\"name\":\"http\"}}}}]}}]}}"), &obj); err != nil {
		t.Fatal(err)
	}
	opts := ingressOptions(row{object: obj})
	if len(opts) != 1 || opts[0].value != "services/api:http" || !strings.Contains(opts[0].label, "demo/api") {
		t.Fatal(opts)
	}
	m := demoModel()
	m.client = &k8s.Client{}
	m.path = filepath.Join(t.TempDir(), "test")
	f := forward{Cluster: m.cluster, Namespace: "default", Target: "services/api", Local: "1234", Remote: "http", Retry: true}
	if err := m.saveForward(f, false); err != nil {
		t.Fatal(err)
	}
	m.forwards = nil
	m.readForwards()
	if len(m.forwards) != 1 || m.forwards[0] != f {
		t.Fatal("profile not restored")
	}
	m.forwardList()
	send(m, tea.KeyMsg{Type: tea.KeyCtrlD})
	keys(m, "tab", "enter")
	m.readForwards()
	if len(m.forwards) != 0 {
		t.Fatal("profile not removed")
	}
	f.Target = "services/--bad"
	if f.validate() == nil {
		t.Fatal("accepted invalid service")
	}
}

// Re-execute the test binary in place. Windows can keep translated x64
// executables locked after exit, preventing removal of temporary copies.
func forwardFixture(t *testing.T, m *model, mode string) string {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(t.TempDir(), "calls")
	ctx, cancel := context.WithCancel(context.Background())
	life := &lifetime{ctx: ctx}
	life.command = func(ctx context.Context, name string, args ...string) *exec.Cmd {
		if name != "kubectl" {
			t.Errorf("unexpected command %s", name)
		}
		cmd := exec.CommandContext(ctx, self, args...)
		cmd.Env = append(os.Environ(), "KUBIKLES_TEST_TOOL="+mode, "OUT="+out)
		return cmd
	}
	t.Cleanup(func() { cancel(); life.wg.Wait() })
	m.life = life
	return out
}

func TestRetryStopsDuringBackoff(t *testing.T) {
	m := demoModel()
	m.client = &k8s.Client{}
	m.allowWrites = true
	out := forwardFixture(t, m, "retry")
	delays := make(chan time.Duration, 3)
	tick := make(chan time.Time, 1)
	m.life.after = func(d time.Duration) <-chan time.Time { delays <- d; return tick }
	f := forward{Cluster: m.cluster, Namespace: "team", Target: "services/api", Remote: "80", Local: "8080", Retry: true}
	cmd, err := m.startForward(f)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan tea.Msg, 1)
	go func() { done <- cmd() }()
	for i := 1; i <= 2; i++ {
		select {
		case delay := <-delays:
			if delay != time.Duration(i)*time.Second {
				t.Fatalf("attempt %d: delay %s", i, delay)
			}
		case msg := <-done:
			t.Fatalf("unexpected exit before retry %d: %v", i, msg)
		case <-time.After(2 * time.Minute):
			t.Fatalf("attempt %d never reached backoff", i)
		}
		if i == 1 {
			tick <- time.Now()
		}
	}
	m.tunnels[0].cancel()
	select {
	case msg := <-done:
		send(m, msg)
	case <-time.After(5 * time.Second):
		t.Fatal("retry ignored cancellation")
	}
	data, err := os.ReadFile(out)
	if err != nil || string(data) != "try\ntry\n" || len(m.tunnels) != 0 {
		t.Fatalf("attempts %q, read error %v, tunnels %d", data, err, len(m.tunnels))
	}
}

func TestThemesAndCompactDialogs(t *testing.T) {
	m := demoModel()
	m.height = 10
	m.width = 54
	classic := m.View()
	keys(m, "Y", "down", "enter")
	if m.theme != "Light" || m.View() == classic {
		t.Fatal("theme not applied")
	}
	for _, key := range []string{"A", "U", "E", "Y", "P"} {
		keys(m, key)
		rows := strings.Split(m.View(), "\n")
		if len(rows) != 10 {
			t.Fatalf("%s height %d", key, len(rows))
		}
		for _, row := range rows {
			if ansi.StringWidth(row) > 54 {
				t.Fatalf("%s overflow %s", key, row)
			}
		}
		keys(m, "esc")
	}
}
