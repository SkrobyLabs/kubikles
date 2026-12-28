package app

import (
	"fmt"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"strings"

	"kubikles/pkg/debug"
	"kubikles/pkg/k8s"

	v1 "k8s.io/api/core/v1"
)

// =============================================================================
// Nodes
// =============================================================================

func (a *App) ListNodes(requestId string) ([]v1.Node, error) {
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	if requestId != "" {
		ctx, seq := a.startResourceListRequest(requestId)
		defer a.listRequestManager.CompleteRequest(requestId, seq)

		result, err := a.k8sClient.ListNodesWithContext(ctx, a.listProgressCallback("nodes"))
		if err == k8s.ErrRequestCancelled {
			return nil, nil
		}
		return result, err
	}
	return a.k8sClient.ListNodes()
}

func (a *App) GetNodeMetrics() (*k8s.NodeMetricsResult, error) {
	if a.k8sClient == nil {
		return &k8s.NodeMetricsResult{Available: false}, nil
	}
	a.pinMetricsShards("nodes")
	return a.k8sClient.GetNodeMetrics()
}

func (a *App) GetPodMetrics() (*k8s.PodMetricsResult, error) {
	if a.k8sClient == nil {
		return &k8s.PodMetricsResult{Available: false}, nil
	}
	a.pinMetricsShards("pods", "nodes")
	return a.k8sClient.GetPodMetrics()
}

// GetNodeMetricsFromPrometheus fetches node metrics from Prometheus (fallback when metrics-server unavailable)
func (a *App) GetNodeMetricsFromPrometheus(prometheusNamespace, prometheusService string, prometheusPort int) (*k8s.NodeMetricsResult, error) {
	s, info, err := a.legacyMetricTarget(prometheusNamespace, prometheusService, prometheusPort)
	if err != nil {
		return nil, err
	}
	result, err := s.client.GetNodeMetricsFromPrometheusWithContext(s.ctx, s.name, info)
	if stale := s.valid(); stale != nil {
		return nil, stale
	}
	return result, err
}

// GetPodMetricsFromPrometheus fetches pod metrics from Prometheus (fallback when metrics-server unavailable)
func (a *App) GetPodMetricsFromPrometheus(prometheusNamespace, prometheusService string, prometheusPort int) (*k8s.PodMetricsResult, error) {
	s, info, err := a.legacyMetricTarget(prometheusNamespace, prometheusService, prometheusPort)
	if err != nil {
		return nil, err
	}
	result, err := s.client.GetPodMetricsFromPrometheusWithContext(s.ctx, s.name, info)
	if stale := s.valid(); stale != nil {
		return nil, stale
	}
	return result, err
}

func (a *App) GetNodeYaml(name string) (string, error) {
	debug.LogK8s("GetNodeYaml called", map[string]interface{}{"name": name})
	if a.k8sClient == nil {
		return "", fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.GetNodeYaml(name)
}

func (a *App) UpdateNodeYaml(name, yamlContent string) error {
	debug.LogK8s("UpdateNodeYaml called", map[string]interface{}{"name": name})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.UpdateNodeYaml(name, yamlContent)
}

func (a *App) DeleteNode(name string) error {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("DeleteNode called", map[string]interface{}{"context": currentContext, "name": name})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.DeleteNode(currentContext, name)
}

func (a *App) SetNodeSchedulable(name string, schedulable bool) error {
	currentContext := a.GetCurrentContext()
	debug.LogK8s("SetNodeSchedulable called", map[string]interface{}{"context": currentContext, "name": name, "schedulable": schedulable})
	if a.k8sClient == nil {
		return fmt.Errorf("k8s client not initialized")
	}
	return a.k8sClient.SetNodeSchedulable(currentContext, name, schedulable)
}

// NodeDebugPodResult contains the result of creating a debug pod for node shell access
type NodeDebugPodResult struct {
	UID       string `json:"uid"`
	PodName   string `json:"podName"`
	Namespace string `json:"namespace"`
}

func (a *App) CreateNodeDebugPod(currentContext, nodeName, uid, image string) (*NodeDebugPodResult, error) {
	if currentContext == "" || currentContext != a.GetCurrentContext() {
		return nil, fmt.Errorf("active context changed")
	}
	debug.LogK8s("CreateNodeDebugPod called", map[string]interface{}{"context": currentContext, "nodeName": nodeName, "image": image})
	if a.k8sClient == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}
	pod, err := a.k8sClient.CreateNodeDebugPod(currentContext, nodeName, uid, image)
	if err != nil {
		return nil, err
	}
	return &NodeDebugPodResult{
		PodName:   pod.Name,
		UID:       string(pod.UID),
		Namespace: pod.Namespace,
	}, nil
}

// CleanupNodeDebugPod is bound to the original helper even after switching contexts.
func (a *App) CleanupNodeDebugPod(contextName, name, uid string) error {
	if a.k8sClient == nil || contextName == "" || !strings.HasPrefix(name, "node-shell-") || uid == "" || strings.Contains(uid, "/") {
		return fmt.Errorf("missing helper identity")
	}
	err := a.k8sClient.DeleteObjectChecked(contextName, "Pod", "default", name, uid)
	if apierrors.IsNotFound(err) {
		return nil
	}
	return err
}
