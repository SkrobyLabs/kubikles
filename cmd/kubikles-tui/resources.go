package main

import (
	"context"
	"encoding/json"
	"fmt"
	kjson "k8s.io/apimachinery/pkg/util/json"
	"slices"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	ext "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"kubikles/pkg/k8s"
)

type resource struct {
	group, version, plural, title string
	scoped                        bool
	schema                        *ext.JSONSchemaProps
}
type section struct {
	title string
	items []string
}

var groups = []section{
	{"Workloads", []string{"Pods", "Deployments", "StatefulSets", "DaemonSets", "Jobs", "ReplicaSets", "CronJobs"}},
	{"Network", []string{"Services", "Endpoints", "EndpointSlices", "Ingresses", "IngressClasses", "NetworkPolicies"}},
	{"Cluster", []string{"Namespaces", "Nodes", "Events", "PriorityClasses", "Contexts"}},
	{"Configuration", []string{"ConfigMaps", "Secrets", "HPAs", "PDBs", "ResourceQuotas", "LimitRanges", "Leases"}},
	{"Storage", []string{"PVCs", "PVs", "StorageClasses", "CSIDrivers", "CSINodes"}},
	{"Helm", []string{"Releases"}},
	{"Access", []string{"ServiceAccounts", "Roles", "ClusterRoles", "RoleBindings", "ClusterRoleBindings"}},
	{"Admission", []string{"ValidatingWebhooks", "MutatingWebhooks"}},
	{"Custom Resources", []string{"Definitions"}},
}

// API group, served version and scope. The API server supplies printer columns.
func builtins() map[string]resource {
	resources := map[string]resource{}
	register := func(group, version string, scoped bool, names ...string) {
		for _, name := range names {
			title, plural, ok := strings.Cut(name, "=")
			if !ok {
				plural = strings.ToLower(title)
			}
			resources[title] = resource{group: group, version: version, plural: plural, title: title, scoped: scoped}
		}
	}
	register("", "v1", true, "Pods", "Services", "Endpoints", "ConfigMaps", "Secrets", "Events", "ServiceAccounts", "LimitRanges", "ResourceQuotas", "PVCs=persistentvolumeclaims")
	register("", "v1", false, "Nodes", "Namespaces", "PVs=persistentvolumes")
	register("apps", "v1", true, "Deployments", "StatefulSets", "DaemonSets", "ReplicaSets")
	register("batch", "v1", true, "Jobs", "CronJobs")
	register("networking.k8s.io", "v1", true, "Ingresses", "NetworkPolicies")
	register("networking.k8s.io", "v1", false, "IngressClasses")
	register("discovery.k8s.io", "v1", true, "EndpointSlices")
	register("storage.k8s.io", "v1", false, "StorageClasses", "CSIDrivers", "CSINodes")
	register("rbac.authorization.k8s.io", "v1", true, "Roles", "RoleBindings")
	register("rbac.authorization.k8s.io", "v1", false, "ClusterRoles", "ClusterRoleBindings")
	register("scheduling.k8s.io", "v1", false, "PriorityClasses")
	register("autoscaling", "v2", true, "HPAs=horizontalpodautoscalers")
	register("policy", "v1", true, "PDBs=poddisruptionbudgets")
	register("coordination.k8s.io", "v1", true, "Leases")
	register("admissionregistration.k8s.io", "v1", false, "ValidatingWebhooks=validatingwebhookconfigurations", "MutatingWebhooks=mutatingwebhookconfigurations")
	register("apiextensions.k8s.io", "v1", false, "Definitions=customresourcedefinitions")
	return resources
}

var known = builtins()

func newAPI(c *k8s.Client) (*rest.RESTClient, error) {
	cfg, err := c.GetRestConfigForContext(c.GetCurrentContext())
	if err != nil {
		return nil, err
	}
	cfg.NegotiatedSerializer = scheme.Codecs.WithoutConversion()
	client, err := rest.HTTPClientFor(cfg)
	if err != nil {
		return nil, err
	}
	client.Transport, err = k8s.GuardExecAuthTransport(cfg, client.Transport)
	if err != nil {
		return nil, err
	}
	return rest.UnversionedRESTClientForConfigAndClient(cfg, client)
}

func (d resource) path(ns string) string {
	path := "/api/" + d.version
	if d.group != "" {
		path = "/apis/" + d.group + "/" + d.version
	}
	if ns != "" && d.scoped {
		path += "/namespaces/" + ns
	}
	return path + "/" + d.plural
}

type catalog struct {
	cluster string
	items   map[string]resource
	err     error
}

func (m model) discover() tea.Msg {
	c := catalog{cluster: m.cluster, items: map[string]resource{}}
	if m.client == nil {
		c.items["cr:kafkanodepools.kafka.strimzi.io"] = resource{group: "kafka.strimzi.io", version: "v1", plural: "kafkanodepools", title: "KafkaNodePool", scoped: true}
		return c
	}
	defs, err := m.client.ListCRDs(m.cluster)
	c.err = err
	for i := range defs {
		s := &defs[i].Spec
		for _, v := range s.Versions {
			if !v.Served || k8s.ValidateCustomResourceGVR(s.Group, v.Name, s.Names.Plural) != nil {
				continue
			}
			key := "cr:" + s.Names.Plural + "." + s.Group
			if _, ok := c.items[key]; ok && !v.Storage {
				continue
			}
			d := resource{group: s.Group, version: v.Name, plural: s.Names.Plural, title: s.Names.Kind, scoped: s.Scope == ext.NamespaceScoped}
			if v.Schema != nil {
				d.schema = v.Schema.OpenAPIV3Schema
			}
			c.items[key] = d
		}
	}
	return c
}
func (m model) title(key string) string {
	if d, ok := m.custom[key]; ok {
		return d.title
	}
	return key
}
func (m model) resource() resource {
	if d, ok := m.custom[m.kind]; ok {
		return d
	}
	return known[m.kind]
}
func (m model) resolve(input string) string {
	q := strings.ToLower(strings.TrimSpace(input))
	if q == "" {
		return ""
	}
	if name := resolve(q); name != "" {
		return name
	}
	var matches []string
	for key, d := range m.custom {
		if q == strings.TrimPrefix(key, "cr:") {
			return key
		}
		if strings.HasPrefix(strings.ToLower(d.title), q) || strings.HasPrefix(d.plural, q) {
			matches = append(matches, key)
		}
	}
	if len(matches) == 1 {
		return matches[0]
	}
	return ""
}
func (m *model) setCatalog(c catalog) {
	if c.cluster != m.cluster {
		return
	}
	if c.err != nil {
		m.notice = "CRD discovery: " + c.err.Error()
		return
	}
	m.custom = c.items
	m.sections = nil
	byGroup := map[string][]string{}
	var names []string
	for key, d := range c.items {
		if _, ok := byGroup[d.group]; !ok {
			names = append(names, d.group)
		}
		byGroup[d.group] = append(byGroup[d.group], key)
	}
	slices.Sort(names)
	for _, name := range names {
		keys := byGroup[name]
		slices.Sort(keys)
		m.sections = append(m.sections, section{name, keys})
		if _, ok := m.collapsed[name]; !ok {
			m.collapsed[name] = true
		}
	}
}

func (m model) table(ns string) ([]row, error) {
	d := m.resource()
	if m.kind == "Releases" {
		d = known["Secrets"]
	}
	if d.plural == "" {
		return nil, fmt.Errorf("unavailable resource %s", m.kind)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var rows []row
	token := ""
	for {
		req := m.api.Get().AbsPath(d.path(ns)).Param("limit", "500")
		if token != "" {
			req.Param("continue", token)
		}
		if m.kind == "Secrets" || m.kind == "Releases" {
			if m.kind == "Releases" {
				req.Param("labelSelector", "owner=helm")
			}
			req.SetHeader("Accept", "application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1")
		} else {
			req.SetHeader("Accept", "application/json;as=Table;g=meta.k8s.io;v=v1,application/json").Param("includeObject", "Object")
		}
		data, err := req.DoRaw(ctx)
		if err != nil {
			return nil, err
		}
		var page []row
		var next string
		if m.kind == "Releases" {
			var list meta.PartialObjectMetadataList
			if err := json.Unmarshal(data, &list); err != nil {
				return nil, err
			}
			next = list.Continue
			for _, item := range list.Items {
				labels := item.Labels
				if labels["name"] == "" {
					continue
				}
				fields := []field{{"Revision", labels["version"]}, {"Status", labels["status"]}}
				page = append(page, row{name: labels["name"], ns: item.Namespace, status: labels["status"], fields: fields, detail: summary(fields), object: map[string]string{"name": labels["name"], "namespace": item.Namespace, "revision": labels["version"], "status": labels["status"]}})
			}
		} else {
			page, next, err = decodeTable(data, m.kind == "Secrets")
		}
		if err != nil {
			return nil, err
		}
		rows = append(rows, page...)
		if next == "" {
			break
		}
		if token == next {
			return nil, fmt.Errorf("repeated pagination token")
		}
		token = next
	}
	if m.kind == "Releases" {
		latest := map[string]int{}
		var current []row
		for _, r := range rows {
			if i, ok := latest[r.id()]; !ok {
				latest[r.id()] = len(current)
				current = append(current, r)
			} else if compare(current[i], r, "Revision") < 0 {
				current[i] = r
			}
		}
		rows = current
	}
	return rows, nil
}

func decodeTable(data []byte, secret bool) ([]row, string, error) {
	var t struct {
		meta.Table
		Items []json.RawMessage `json:"items"`
	}
	if err := json.Unmarshal(data, &t); err != nil {
		return nil, "", err
	}
	var rows []row
	add := func(raw []byte, values []any) error {
		var obj unstructured.Unstructured
		if err := kjson.Unmarshal(raw, &obj.Object); err != nil {
			return err
		}
		if obj.GetName() == "" {
			return fmt.Errorf("missing resource name")
		}
		obj.SetManagedFields(nil)
		if secret {
			values = nil
			// Even a metadata-only response can contain last-applied configuration.
			obj.Object = map[string]any{"kind": "Secret", "metadata": map[string]any{"name": obj.GetName(), "namespace": obj.GetNamespace()}}
		}
		r := row{name: obj.GetName(), ns: obj.GetNamespace(), object: obj.Object}
		for i, v := range values {
			if i >= len(t.ColumnDefinitions) {
				break
			}
			col := t.ColumnDefinitions[i]
			if strings.EqualFold(col.Name, "Name") || col.Priority > 0 {
				continue
			}
			val := "-"
			if v != nil {
				val = fmt.Sprint(v)
			}
			r.fields = append(r.fields, field{col.Name, val})
			if strings.EqualFold(col.Name, "Status") {
				r.status = val
			}
		}
		if len(r.fields) == 0 {
			status, _, _ := unstructured.NestedString(obj.Object, "status", "phase")
			r.status = status
			if secret {
				r.status = "Masked"
			}
			r.fields = []field{{"Status", r.status}}
		}
		r.detail = summary(r.fields)
		rows = append(rows, r)
		return nil
	}
	for _, tr := range t.Rows {
		if err := add(tr.Object.Raw, tr.Cells); err != nil {
			return nil, "", err
		}
	}
	for _, item := range t.Items {
		if err := add(item, nil); err != nil {
			return nil, "", err
		}
	}
	return rows, t.Continue, nil
}

func (m model) Init() tea.Cmd {
	var restore tea.Cmd
	if m.restoreForwards {
		restore = func() tea.Msg { return restoreTunnels{} }
	}
	return tea.Batch(m.fetch(), m.discover, m.timer(), restore)
}
