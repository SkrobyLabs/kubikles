package issuedetector

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
)

// LabelRule is the portable subset of the user rule format offered to plugins.
// A plugin can check one literal label key on one kind of workload.
type LabelRule struct {
	ID          string
	Name        string
	Description string
	Severity    Severity
	Category    Category
	Requires    []string
	Check       struct {
		Type         string
		Resource     string
		Field        string
		Message      string
		SuggestedFix string `yaml:"suggestedFix"`
	}
}

const labelPrefix = ".metadata.labels."

// ParseLabelRule accepts a single workload label check. The broader rules/
// directory remains a separate, explicitly user-managed source.
func ParseLabelRule(data []byte) (LabelRule, error) {
	var r LabelRule
	d := yaml.NewDecoder(bytes.NewReader(data))
	d.KnownFields(true)
	if err := d.Decode(&r); err != nil {
		return r, fmt.Errorf("invalid label rule: %w", err)
	}
	if d.Decode(new(yaml.Node)) != io.EOF {
		return r, errors.New("provide one YAML rule per file")
	}
	if r.Category != CategoryWorkloads || !slices.Contains([]Severity{SeverityInfo, SeverityWarning, SeverityCritical}, r.Severity) {
		return r, errors.New("expected a workloads rule with info, warning or critical severity")
	}
	key, ok := strings.CutPrefix(r.Check.Field, labelPrefix)
	if r.Check.Type != "fieldNotEmpty" || !ok || len(validation.IsQualifiedName(key)) != 0 {
		return r, errors.New("local rules support fieldNotEmpty on .metadata.labels.<key>")
	}
	if !slices.Contains([]string{"pods", "deployments", "statefulsets", "daemonsets"}, r.Check.Resource) ||
		!slices.Equal(r.Requires, []string{r.Check.Resource}) {
		return r, errors.New("requires must list only the checked workload (pods, deployments, statefulsets or daemonsets)")
	}
	if strings.TrimSpace(r.Name) == "" || strings.TrimSpace(r.Check.Message) == "" || len(r.Check.Message) > 512 || len(r.Check.SuggestedFix) > 512 {
		return r, errors.New("provide a name and message, with at most 512 bytes per message or suggested fix")
	}
	return r, nil
}

// Use the host-owned ID and a fixed metadata accessor. The general YAML
// evaluator would serialize the whole resource and split dotted label keys.
func (r LabelRule) Rule(id string) Rule {
	return &workloadLabelRule{
		baseRule: baseRule{id: id, name: r.Name, description: r.Description, severity: r.Severity,
			category: r.Category, requires: []string{r.Check.Resource}},
		key: strings.TrimPrefix(r.Check.Field, labelPrefix), message: r.Check.Message, fix: r.Check.SuggestedFix,
	}
}

type workloadLabelRule struct {
	baseRule
	key, message, fix string
}

func (r *workloadLabelRule) Evaluate(ctx context.Context, cache *ResourceCache) ([]Finding, error) {
	var findings []Finding
	resource := r.requires[0]
	check := func(meta *metav1.ObjectMeta) {
		if meta.Labels[r.key] != "" || ctx.Err() != nil {
			return
		}
		ref := ResourceRef{Kind: kindFromResource(resource), Namespace: meta.Namespace, Name: meta.Name}
		message := expandTemplate(r.message, map[string]string{"Namespace": meta.Namespace, "Name": meta.Name})
		findings = append(findings, makeFinding(r, ref, message, r.fix, nil))
	}
	switch resource {
	case "pods":
		items := cache.Pods()
		for i := range items {
			check(&items[i].ObjectMeta)
		}
	case "deployments":
		items := cache.Deployments()
		for i := range items {
			check(&items[i].ObjectMeta)
		}
	case "statefulsets":
		items := cache.StatefulSets()
		for i := range items {
			check(&items[i].ObjectMeta)
		}
	case "daemonsets":
		items := cache.DaemonSets()
		for i := range items {
			check(&items[i].ObjectMeta)
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return findings, nil
}
