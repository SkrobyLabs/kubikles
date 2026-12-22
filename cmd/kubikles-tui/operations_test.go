package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	v1 "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"kubikles/pkg/k8s"
)

func TestPodHealth(t *testing.T) {
	for _, tc := range []struct {
		name, want string
		change     func(*v1.Pod)
	}{
		{"image pull", "ImagePullBackOff", func(p *v1.Pod) { p.Status.ContainerStatuses[0].State.Waiting.Reason = "ImagePullBackOff" }},
		{"backoff with prior OOM", "CrashLoopBackOff", func(*v1.Pod) {}},
		{"current OOM", "OOMKilled", func(p *v1.Pod) { c := &p.Status.ContainerStatuses[0]; c.State = c.LastTerminationState }},
		{"deleting outranks waiting", "Terminating", func(p *v1.Pod) { now := meta.Now(); p.DeletionTimestamp = &now }},
		{"init outranks main", "Init:Error", func(p *v1.Pod) {
			p.Status.InitContainerStatuses = []v1.ContainerStatus{{State: v1.ContainerState{Terminated: &v1.ContainerStateTerminated{Reason: "Error", ExitCode: 1}}}}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := samplePod(5, "demo")
			tc.change(p)
			r := podRow(p, nil, time.Now())
			if r.status != tc.want || r.value("Ready") != "1/2" || r.value("Restarts") != "12" || !r.unhealthy {
				t.Fatalf("unexpected summary %s", r.detail)
			}
		})
	}
}
func TestNativeSidecarsAndPreviousTermination(t *testing.T) {
	p := samplePod(1, "demo")
	policy := v1.ContainerRestartPolicyAlways
	started := true
	p.Spec.InitContainers = []v1.Container{{Name: "setup"}, {Name: "mesh", RestartPolicy: &policy}}
	p.Status.InitContainerStatuses = []v1.ContainerStatus{
		{Name: "setup", RestartCount: 1, State: v1.ContainerState{Terminated: &v1.ContainerStateTerminated{ExitCode: 0}}},
		{Name: "mesh", Ready: true, Started: &started, RestartCount: 2, State: v1.ContainerState{Running: &v1.ContainerStateRunning{}}}}
	p.Status.ContainerStatuses[0].LastTerminationState.Terminated = &v1.ContainerStateTerminated{Reason: "OOMKilled"}
	r := podRow(p, nil, time.Now())
	if r.status != "Running" || r.value("Ready") != "3/3" || r.value("Restarts") != "3" || r.unhealthy {
		t.Fatal(r.detail)
	}
}
func TestInspectorReferencesAndBack(t *testing.T) {
	m := demoModel()
	keys(m, "down", "down", "down", "down", "enter", "right")
	if !strings.Contains(m.body, "OOMKilled (exit 137)") {
		t.Fatal(m.body)
	}
	keys(m, "right")
	if !strings.Contains(m.body, "Secret credentials/password (masked)") || len(m.links) != 1 {
		t.Fatal(m.body)
	}
	keys(m, "enter")
	if m.kind != "Secrets" || m.namespace != "default" {
		t.Fatal("wrong reference target")
	}
	keys(m, "esc")
	if m.kind != "Pods" || m.rows[m.selected].name != "pod-05" {
		t.Fatal("lost origin")
	}
}
func TestRefreshIdentityAndStaleInput(t *testing.T) {
	m := demoModel()
	m.namespace = "*"
	other := m.rows[0]
	other.ns = "other"
	m.all = append(m.all, other)
	m.applyFilter()
	m.selected = len(m.rows) - 1
	cmd := m.refresh()
	if cmd == nil || m.refresh() != nil {
		t.Fatal("overlapping refresh")
	}
	send(m, result{request: m.request, rows: []row{m.rows[0], other}})
	if m.rows[m.selected].ns != "other" {
		t.Fatal("same name in two namespaces")
	}
	stale := m.refresh()
	keys(m, "enter", "right")
	send(m, stale())
	if m.page != "Containers" || m.rows[m.selected].ns != "other" {
		t.Fatal("late refresh replaced inspected object")
	}
	keys(m, "esc", "2")
	send(m, cmd())
	if m.kind != "Deployments" || m.rows[0].name != "deployment-01" {
		t.Fatal("stale list")
	}
}
func TestSortAndResize(t *testing.T) {
	m := demoModel()
	keys(m, "s", "s", "s", "s", "S")
	if m.sortCol != "Restarts" || m.rows[0].value("Restarts") != "12" || m.rows[m.selected].name != "pod-01" {
		t.Fatal("sort should preserve selected pod")
	}
	for _, width := range []int{54, 80, 142} {
		send(m, tea.WindowSizeMsg{Width: width, Height: 22})
		total := m.sideWidth()
		for _, c := range m.columns(width - 1 - total) {
			total += c.width
		}
		if total != width-1 || len(strings.Split(m.View(), "\n")) != 22 {
			t.Fatalf("overflow at %d", width)
		}
	}
}
func TestEveryMenuEntryHasSource(t *testing.T) {
	for _, g := range groups {
		for _, k := range g.items {
			if known[k].plural == "" && k != "Contexts" && k != "Releases" {
				t.Errorf("missing API mapping for %s", k)
			}
		}
	}
}
func TestTableColumnsAndSecretRedaction(t *testing.T) {
	raw := []byte(`{"kind":"Table","metadata":{"continue":"next"},"columnDefinitions":[{"name":"Name"},{"name":"Replicas"},{"name":"Ready"}],"rows":[{"cells":["pool",3,true],"object":{"metadata":{"name":"pool","namespace":"a"},"spec":{"replicas":3}}}]}`)
	rows, next, err := decodeTable(raw, false)
	if err != nil || next != "next" || len(rows) != 1 || rows[0].value("Replicas") != "3" || rows[0].value("Ready") != "true" {
		t.Fatalf("table %v %q %v", rows, next, err)
	}
	rows, _, err = decodeTable([]byte(`{"items":[{"metadata":{"name":"key","annotations":{"last-applied":"sensitive"}},"data":{"token":"sensitive"}}]}`), true)
	if err != nil || len(rows) != 1 || strings.Contains(asYAML(rows[0].object), "sensitive") {
		t.Fatal("secret data leaked")
	}
}
func TestDependencyCycle(t *testing.T) {
	var d document
	d.tree(&k8s.DependencyGraph{Nodes: []k8s.DependencyNode{{ID: "a", Kind: "Pod", Name: "p"}, {ID: "b", Kind: "Service", Name: "s"}, {ID: "c", Kind: "ConfigMap", Name: "cfg"}}, Edges: []k8s.DependencyEdge{{Source: "b", Target: "a", Relation: "selects"}, {Source: "a", Target: "c", Relation: "uses"}, {Source: "c", Target: "b", Relation: "shares"}}})
	if strings.Count(d.body, "Pod/p") != 1 || !strings.Contains(d.body, "<- selects") || len(d.links) != 2 {
		t.Fatal(d.body)
	}
}
func TestLiveDiscoveryMetricsAndPagination(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Errorf("unexpected %s", r.Method)
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/apis/apiextensions.k8s.io/v1/customresourcedefinitions":
			fmt.Fprint(w, `{"kind":"CustomResourceDefinitionList","apiVersion":"apiextensions.k8s.io/v1","items":[{"spec":{"names":{"kind":"KafkaNodePool","plural":"kafkanodepools"},"scope":"Namespaced","group":"kafka.strimzi.io","versions":[{"name":"old","served":false},{"name":"v1","storage":true,"served":true,"schema":{"openAPIV3Schema":{"type":"object","description":"node pool settings"}}}]}}]}`)
		case "/apis/kafka.strimzi.io/v1/namespaces/team/kafkanodepools":
			if !strings.Contains(r.Header.Get("Accept"), "as=Table") || r.URL.Query().Get("includeObject") != "Object" {
				t.Error("missing printer negotiation")
			}
			name, next := "pool-1", "more"
			if r.URL.Query().Get("continue") == "more" {
				name, next = "pool-2", ""
			}
			fmt.Fprintf(w, `{"kind":"Table","metadata":{"continue":%q},"columnDefinitions":[{"name":"Replicas"}],"rows":[{"cells":[3],"object":{"metadata":{"name":%q,"namespace":"team"},"spec":{"replicas":3}}}]}`, next, name)
		case "/apis/metrics.k8s.io/v1beta1/namespaces/team/pods":
			fmt.Fprint(w, `{"items":[{"metadata":{"name":"p","namespace":"team"},"containers":[{"usage":{"cpu":"25m","memory":"12Mi"}},{"usage":{"cpu":"30m","memory":"14Mi"}}]}]}`)
		case "/api/v1/namespaces/team/pods":
			fmt.Fprint(w, `{"apiVersion":"v1","kind":"PodList","items":[{"metadata":{"name":"p","namespace":"team"}}]}`)
		case "/api/v1/namespaces/team/secrets":
			if !strings.Contains(r.Header.Get("Accept"), "PartialObjectMetadataList") || r.URL.Query().Get("labelSelector") != "owner=helm" {
				t.Errorf("unsafe helm request: %v", r.URL)
			}
			fmt.Fprint(w, `{"items":[{"metadata":{"namespace":"team","labels":{"name":"web","version":"2","status":"old"}}},{"metadata":{"namespace":"team","labels":{"name":"web","version":"10","status":"deployed"}}}]}`)
		default:
			t.Errorf("unexpected %s", r.URL)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	path := filepath.Join(t.TempDir(), "config")
	if err := os.WriteFile(path, []byte(fmt.Sprintf(`{"apiVersion":"v1","kind":"Config","current-context":"ctx","contexts":[{"name":"ctx","context":{"cluster":"cluster"}}],"clusters":[{"name":"cluster","cluster":{"server":%q}}]}`, server.URL)), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KUBECONFIG", path)
	m := newModel("team")
	send(&m, tea.WindowSizeMsg{Width: 100, Height: 28})
	m.path = filepath.Join(t.TempDir(), "fav")
	var err error
	m.client, err = k8s.NewCLIClient("ctx")
	if err != nil {
		t.Fatal(err)
	}
	m.api, err = newAPI(m.client)
	if err != nil {
		t.Fatal(err)
	}
	m.cluster = "ctx"
	send(&m, m.fetch()())
	if len(m.rows) != 1 || m.rows[0].value("CPU") != "55m" || m.rows[0].value("Memory") != "26Mi" {
		t.Fatalf("metrics %v %s", m.rows, m.problem)
	}
	send(&m, m.discover())
	keys(&m, ":", "kafkanode", "enter", "f")
	if len(m.rows) != 2 || m.rows[1].name != "pool-2" || !slices.Contains(m.favourites, "cr:kafkanodepools.kafka.strimzi.io") {
		t.Fatalf("CRD %v %s %s", m.rows, m.problem, m.notice)
	}
	keys(&m, "enter", "right", "right", "right")
	if !strings.Contains(m.body, "node pool settings") {
		t.Fatal(m.body)
	}
	keys(&m, "esc", ":", "releases", "enter")
	if len(m.rows) != 1 || m.rows[0].status != "deployed" {
		t.Fatalf("helm %v %s", m.rows, m.problem)
	}
}

func TestInspectorTabHitboxes(t *testing.T) {
	for _, width := range []int{54, 80, 90, 140} {
		m := demoModel()
		m.width = width
		keys(m, "enter")
		for _, tab := range m.tabBar() {
			if tab.x+len(tab.label) >= width {
				t.Fatalf("%s overflows at %d", tab.name, width)
			}
			send(m, tea.MouseMsg{Action: tea.MouseActionPress, Button: tea.MouseButtonLeft, X: tab.x + 1, Y: 0})
			if !strings.HasPrefix(m.page, tab.name) {
				t.Fatalf("clicked %s, got %s", tab.name, m.page)
			}
		}
	}
}

func TestAllNamespacesToggleAndMissingContainers(t *testing.T) {
	m := demoModel()
	keys(m, "n", "team", "enter", "a")
	if m.namespace != "*" || m.rows[1].ns != "system" {
		t.Fatal("did not switch scope")
	}
	keys(m, "a")
	if m.namespace != "team" {
		t.Fatal("lost namespace")
	}
	m.rows[0].containers = nil
	keys(m, "enter", "left", "left", "c", "r")
	if m.body != "No containers" {
		t.Fatal(m.body)
	}
}

func TestCatalogContextAndScope(t *testing.T) {
	m := demoModel()
	c := m.discover().(catalog)
	send(m, c)
	keys(m, ":", "kafkanode", "enter", "f")
	key := m.kind
	if m.resource().path("team") != "/apis/kafka.strimzi.io/v1/namespaces/team/kafkanodepools" {
		t.Fatal(m.resource())
	}
	m.cluster = "other"
	m.custom = nil
	m.sections = nil
	send(m, c)
	if len(m.custom) != 0 || m.menu()[0].label == "Favourites" {
		t.Fatal("old cluster polluted menu")
	}
	d := c.items[key]
	d.version = "v2"
	d.scoped = false
	send(m, catalog{cluster: m.cluster, items: map[string]resource{key: d}})
	if m.resource().path("team") != "/apis/kafka.strimzi.io/v2/kafkanodepools" || m.menu()[1].label != key {
		t.Fatal("favourite did not use new scope/version")
	}
}
