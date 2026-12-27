package app

import (
	"fmt"

	"kubikles/pkg/k8s"
)

const timelineLogs = "timeline.logs"

var (
	timelinePlugin = bundledPlugin{
		id: "flow-timeline", name: "Flow Timeline",
		description: "Trace events and optional error logs across a resource and its dependencies.",
		permissions: map[string]bool{timelineLogs: true},
	}
	multiLogPlugin = bundledPlugin{
		id: "multi-log-viewer", name: "Multi-Pod Logs",
		description: "Read and combine logs from selected pods or labels.",
	}
	resourceDiffPlugin = bundledPlugin{
		id: "resource-diff", name: "Resource Diff",
		description: "Compare resources within a cluster or across contexts.",
	}
	rbacPlugin = bundledPlugin{
		id: "rbac-checker", name: "RBAC Checker",
		description: "Check whether a user, group or service account can perform an action.",
	}
)

// GetFlowTimeline returns a unified timeline of events and logs for a resource and its dependencies
func (a *App) GetFlowTimeline(resourceType, namespace, name string, durationMinutes int, includeLogs bool) ([]k8s.FlowTimelineEntry, error) {
	permission := ""
	if includeLogs {
		permission = timelineLogs
	}
	if err := a.plugins.require(timelinePlugin.id, permission); err != nil {
		return nil, err
	}
	if a.k8sClient == nil {
		return nil, fmt.Errorf("no Kubernetes client available")
	}

	req := k8s.FlowTimelineRequest{
		ResourceType:    resourceType,
		Namespace:       namespace,
		Name:            name,
		DurationMinutes: durationMinutes,
		IncludeLogs:     includeLogs,
		MaxEntries:      200,
	}

	return a.k8sClient.GetFlowTimeline(req)
}

// DiffResources compares two Kubernetes resources and returns a structured diff
func (a *App) DiffResources(sourceContext, sourceNamespace, sourceKind, sourceName, targetContext, targetNamespace, targetKind, targetName string, ignoreFields []string) (*k8s.DiffResult, error) {
	if err := a.plugins.require(resourceDiffPlugin.id, ""); err != nil {
		return nil, err
	}
	if a.k8sClient == nil {
		return nil, fmt.Errorf("no Kubernetes client available")
	}

	req := k8s.DiffRequest{
		SourceContext:   sourceContext,
		SourceNamespace: sourceNamespace,
		SourceKind:      sourceKind,
		SourceName:      sourceName,
		TargetContext:   targetContext,
		TargetNamespace: targetNamespace,
		TargetKind:      targetKind,
		TargetName:      targetName,
		IgnoreFields:    ignoreFields,
	}

	return a.k8sClient.DiffResources(req)
}

// CheckRBACAccess checks if a subject has permission to perform an action
func (a *App) CheckRBACAccess(subjectKind, subjectName, subjectNamespace, verb, resource, resourceName, namespace, apiGroup string) (*k8s.RBACCheckResult, error) {
	if err := a.plugins.require(rbacPlugin.id, ""); err != nil {
		return nil, err
	}
	if a.k8sClient == nil {
		return nil, fmt.Errorf("no Kubernetes client available")
	}

	req := k8s.RBACCheckRequest{
		SubjectKind:      subjectKind,
		SubjectName:      subjectName,
		SubjectNamespace: subjectNamespace,
		Verb:             verb,
		Resource:         resource,
		ResourceName:     resourceName,
		Namespace:        namespace,
		APIGroup:         apiGroup,
	}

	return a.k8sClient.CheckRBACAccess(req)
}

// GetMultiPodLogs fetches logs from multiple pods matching criteria (batch mode)
func (a *App) GetMultiPodLogs(namespace string, labelSelector map[string]string, podNames []string, container string, tailLines int64, sinceSeconds int64) ([]k8s.MultiLogEntry, error) {
	if err := a.plugins.require(multiLogPlugin.id, ""); err != nil {
		return nil, err
	}
	if a.k8sClient == nil {
		return nil, fmt.Errorf("no Kubernetes client available")
	}

	req := k8s.MultiLogRequest{
		Namespace:     namespace,
		LabelSelector: labelSelector,
		PodNames:      podNames,
		Container:     container,
		TailLines:     tailLines,
		SinceSeconds:  sinceSeconds,
		Follow:        false,
		Timestamps:    true,
	}

	return a.k8sClient.GetMultiPodLogsBatch(req)
}
