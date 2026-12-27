package k8s

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	autoscalingv2 "k8s.io/api/autoscaling/v2"
	batchv1 "k8s.io/api/batch/v1"
	coordinationv1 "k8s.io/api/coordination/v1"
	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	networkingv1 "k8s.io/api/networking/v1"
	policyv1 "k8s.io/api/policy/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	schedulingv1 "k8s.io/api/scheduling/v1"
	storagev1 "k8s.io/api/storage/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	clienttesting "k8s.io/client-go/testing"
)

// Helper to create a fake client with objects
func newTestClient(objects ...runtime.Object) *Client {
	cs := fake.NewSimpleClientset(objects...)
	return &Client{
		clientset:      cs,
		currentContext: "test-context",
	}
}

// ============================================================================
// Context and Configuration Tests
// ============================================================================

func TestGetCurrentContext(t *testing.T) {
	client := &Client{currentContext: "my-context"}
	if got := client.GetCurrentContext(); got != "my-context" {
		t.Errorf("GetCurrentContext() = %q, want %q", got, "my-context")
	}
}

func TestGetCurrentContext_Empty(t *testing.T) {
	client := &Client{}
	if got := client.GetCurrentContext(); got != "" {
		t.Errorf("GetCurrentContext() = %q, want empty string", got)
	}
}

func TestBytesFromDataEntryText(t *testing.T) {
	got, err := BytesFromDataEntry(DataEntry{
		Key:      "config.txt",
		Value:    "plain text value",
		Source:   DataEntrySourceData,
		Encoding: DataEntryEncodingText,
	})
	if err != nil {
		t.Fatalf("BytesFromDataEntry() error = %v", err)
	}
	if string(got) != "plain text value" {
		t.Errorf("BytesFromDataEntry() = %q, want %q", string(got), "plain text value")
	}
}

func TestBytesFromDataEntryBase64(t *testing.T) {
	want := []byte{0, 1, 2, 255}
	got, err := BytesFromDataEntry(DataEntry{
		Key:         "secret.bin",
		Base64Value: base64.StdEncoding.EncodeToString(want),
		IsBinary:    true,
		Source:      DataEntrySourceBinaryData,
		Encoding:    DataEntryEncodingBase64,
	})
	if err != nil {
		t.Fatalf("BytesFromDataEntry() error = %v", err)
	}
	if string(got) != string(want) {
		t.Errorf("BytesFromDataEntry() = %v, want %v", got, want)
	}
}

func TestBytesFromDataEntryInvalidBase64(t *testing.T) {
	_, err := BytesFromDataEntry(DataEntry{
		Key:         "bad",
		Base64Value: "not valid base64",
		IsBinary:    true,
		Encoding:    DataEntryEncodingBase64,
	})
	if err == nil {
		t.Fatal("BytesFromDataEntry() error = nil, want error")
	}
}

// ============================================================================
// Pod Tests
// ============================================================================

func TestListPods(t *testing.T) {
	pods := []runtime.Object{
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{Name: "pod-1", Namespace: "default"},
			Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "c1", Image: "nginx"}}},
		},
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{Name: "pod-2", Namespace: "default"},
			Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "c1", Image: "nginx"}}},
		},
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{Name: "pod-other", Namespace: "other"},
			Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "c1", Image: "nginx"}}},
		},
	}
	client := newTestClient(pods...)

	result, err := client.ListPods("default")
	if err != nil {
		t.Fatalf("ListPods() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListPods() returned %d pods, want 2", len(result))
	}
}

func TestListPods_AllNamespaces(t *testing.T) {
	pods := []runtime.Object{
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod-1", Namespace: "ns1"}},
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod-2", Namespace: "ns2"}},
	}
	client := newTestClient(pods...)

	result, err := client.ListPods("")
	if err != nil {
		t.Fatalf("ListPods() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListPods('') returned %d pods, want 2", len(result))
	}
}

func TestListPods_EmptyNamespace(t *testing.T) {
	client := newTestClient()
	result, err := client.ListPods("nonexistent")
	if err != nil {
		t.Fatalf("ListPods() error = %v", err)
	}
	if len(result) != 0 {
		t.Errorf("ListPods() returned %d pods, want 0", len(result))
	}
}

func TestGetPod(t *testing.T) {
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "multi", Namespace: "default"},
		Spec: corev1.PodSpec{Containers: []corev1.Container{
			{Name: "mongodb", Image: "mongo"},
			{Name: "metrics", Image: "exporter"},
		}},
	}
	client := newTestClient(pod)

	got, err := client.GetPod("default", "multi")
	if err != nil {
		t.Fatalf("GetPod() error = %v", err)
	}
	if got.Name != "multi" {
		t.Errorf("GetPod() name = %q, want %q", got.Name, "multi")
	}
	if len(got.Spec.Containers) != 2 {
		t.Errorf("GetPod() containers = %d, want 2", len(got.Spec.Containers))
	}
}

func TestGetPod_NotFound(t *testing.T) {
	client := newTestClient()
	if _, err := client.GetPod("default", "missing"); err == nil {
		t.Error("GetPod() expected error for missing pod, got nil")
	}
}

// ============================================================================
// Node Tests
// ============================================================================

func TestListNodes(t *testing.T) {
	nodes := []runtime.Object{
		&corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "node-1"}},
		&corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "node-2"}},
	}
	client := newTestClient(nodes...)

	result, err := client.ListNodes()
	if err != nil {
		t.Fatalf("ListNodes() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListNodes() returned %d nodes, want 2", len(result))
	}
}

func TestGetNodeYaml(t *testing.T) {
	node := &corev1.Node{
		ObjectMeta: metav1.ObjectMeta{Name: "test-node"},
		Spec:       corev1.NodeSpec{Unschedulable: false},
	}
	client := newTestClient(node)

	yaml, err := client.GetNodeYaml("test-node")
	if err != nil {
		t.Fatalf("GetNodeYaml() error = %v", err)
	}
	if !strings.Contains(yaml, "test-node") {
		t.Error("GetNodeYaml() should contain node name")
	}
	// Note: fake client doesn't populate TypeMeta, so we check for metadata instead
	if !strings.Contains(yaml, "metadata:") {
		t.Error("GetNodeYaml() should contain metadata section")
	}
}

func TestGetNodeYaml_NotFound(t *testing.T) {
	client := newTestClient()
	_, err := client.GetNodeYaml("nonexistent")
	if err == nil {
		t.Error("GetNodeYaml() should return error for nonexistent node")
	}
}

// ============================================================================
// Namespace Tests
// ============================================================================

func TestListNamespaces(t *testing.T) {
	namespaces := []runtime.Object{
		&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "default"}},
		&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "kube-system"}},
		&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "app"}},
	}
	client := newTestClient(namespaces...)

	result, err := client.ListNamespaces()
	if err != nil {
		t.Fatalf("ListNamespaces() error = %v", err)
	}
	if len(result) != 3 {
		t.Errorf("ListNamespaces() returned %d namespaces, want 3", len(result))
	}
}

func TestInspectNamespaceCountsRetainsPartialInventory(t *testing.T) {
	client := newTestClient(&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "busy", Namespace: "test-ns"}})
	client.clientset.(*fake.Clientset).PrependReactor("list", "secrets", func(clienttesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(corev1.Resource("secrets"), "", nil)
	})
	counts, err := client.InspectNamespaceCounts("test-ns")
	if err != nil || counts.Pods != 1 || counts.Services != 0 || counts.Unavailable["secrets"] != "Access denied" || len(counts.Unavailable) != 1 {
		t.Fatalf("partial count %+v error %v", counts, err)
	}
	if _, err = client.GetNamespaceResourceCounts("test-ns"); !apierrors.IsForbidden(err) {
		t.Fatalf("strict counts lost error %v", err)
	}
}

func TestGetNamespaceResourceCounts(t *testing.T) {
	objects := []runtime.Object{
		&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "test-ns"}},
		// Pods
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod-1", Namespace: "test-ns"}},
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pod-2", Namespace: "test-ns"}},
		// Services
		&corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: "svc-1", Namespace: "test-ns"}},
		// Deployments
		&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "deploy-1", Namespace: "test-ns"}},
		// ConfigMaps
		&corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "cm-1", Namespace: "test-ns"}},
		&corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "cm-2", Namespace: "test-ns"}},
		&corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "cm-3", Namespace: "test-ns"}},
		// Secrets
		&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "secret-1", Namespace: "test-ns"}},
	}
	client := newTestClient(objects...)

	result, err := client.GetNamespaceResourceCounts("test-ns")
	if err != nil {
		t.Fatalf("GetNamespaceResourceCounts() error = %v", err)
	}

	if result.Pods != 2 {
		t.Errorf("Pods count = %d, want 2", result.Pods)
	}
	if result.Services != 1 {
		t.Errorf("Services count = %d, want 1", result.Services)
	}
	if result.Deployments != 1 {
		t.Errorf("Deployments count = %d, want 1", result.Deployments)
	}
	if result.ConfigMaps != 3 {
		t.Errorf("ConfigMaps count = %d, want 3", result.ConfigMaps)
	}
	if result.Secrets != 1 {
		t.Errorf("Secrets count = %d, want 1", result.Secrets)
	}
}

func TestGetNamespaceYAML(t *testing.T) {
	ns := &corev1.Namespace{
		ObjectMeta: metav1.ObjectMeta{
			Name:   "test-ns",
			Labels: map[string]string{"env": "test"},
		},
	}
	client := newTestClient(ns)

	yaml, err := client.GetNamespaceYAML("test-ns")
	if err != nil {
		t.Fatalf("GetNamespaceYAML() error = %v", err)
	}
	if !strings.Contains(yaml, "test-ns") {
		t.Error("GetNamespaceYAML() should contain namespace name")
	}
}

func TestDeleteNamespace(t *testing.T) {
	ns := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "delete-me"}}
	client := newTestClient(ns)

	err := client.DeleteNamespace("test-context", "delete-me")
	if err != nil {
		t.Fatalf("DeleteNamespace() error = %v", err)
	}

	// Verify deletion
	_, err = client.clientset.CoreV1().Namespaces().Get(context.TODO(), "delete-me", metav1.GetOptions{})
	if err == nil {
		t.Error("Namespace should be deleted")
	}
}

// ============================================================================
// Service Tests
// ============================================================================

func TestListServices(t *testing.T) {
	services := []runtime.Object{
		&corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: "svc-1", Namespace: "default"}},
		&corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: "svc-2", Namespace: "default"}},
		&corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: "svc-other", Namespace: "other"}},
	}
	client := newTestClient(services...)

	result, err := client.ListServices("default")
	if err != nil {
		t.Fatalf("ListServices() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListServices() returned %d services, want 2", len(result))
	}
}

func TestGetServiceYaml(t *testing.T) {
	svc := &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Name: "test-svc", Namespace: "default"},
		Spec: corev1.ServiceSpec{
			Ports: []corev1.ServicePort{{Port: 80}},
		},
	}
	client := newTestClient(svc)

	yaml, err := client.GetServiceYaml("default", "test-svc")
	if err != nil {
		t.Fatalf("GetServiceYaml() error = %v", err)
	}
	if !strings.Contains(yaml, "test-svc") {
		t.Error("GetServiceYaml() should contain service name")
	}
}

// ============================================================================
// Deployment Tests
// ============================================================================

func TestListDeployments(t *testing.T) {
	deployments := []runtime.Object{
		&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "deploy-1", Namespace: "default"}},
		&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "deploy-2", Namespace: "default"}},
	}
	client := newTestClient(deployments...)

	result, err := client.ListDeployments("default")
	if err != nil {
		t.Fatalf("ListDeployments() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListDeployments() returned %d deployments, want 2", len(result))
	}
}

func TestGetDeploymentYaml(t *testing.T) {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: "test-deploy", Namespace: "default"},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": "test"}},
		},
	}
	client := newTestClient(deploy)

	yaml, err := client.GetDeploymentYaml("default", "test-deploy")
	if err != nil {
		t.Fatalf("GetDeploymentYaml() error = %v", err)
	}
	if !strings.Contains(yaml, "test-deploy") {
		t.Error("GetDeploymentYaml() should contain deployment name")
	}
}

func TestDeleteDeployment(t *testing.T) {
	deploy := &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "delete-me", Namespace: "default"}}
	client := newTestClient(deploy)

	err := client.DeleteDeployment("", "default", "delete-me")
	if err != nil {
		t.Fatalf("DeleteDeployment() error = %v", err)
	}
}

// ============================================================================
// StatefulSet Tests
// ============================================================================

func TestListStatefulSets(t *testing.T) {
	statefulsets := []runtime.Object{
		&appsv1.StatefulSet{ObjectMeta: metav1.ObjectMeta{Name: "sts-1", Namespace: "default"}},
		&appsv1.StatefulSet{ObjectMeta: metav1.ObjectMeta{Name: "sts-2", Namespace: "default"}},
	}
	client := newTestClient(statefulsets...)

	result, err := client.ListStatefulSets("", "default")
	if err != nil {
		t.Fatalf("ListStatefulSets() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListStatefulSets() returned %d statefulsets, want 2", len(result))
	}
}

func TestGetStatefulSetYaml(t *testing.T) {
	sts := &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{Name: "test-sts", Namespace: "default"},
	}
	client := newTestClient(sts)

	yaml, err := client.GetStatefulSetYaml("default", "test-sts")
	if err != nil {
		t.Fatalf("GetStatefulSetYaml() error = %v", err)
	}
	if !strings.Contains(yaml, "test-sts") {
		t.Error("GetStatefulSetYaml() should contain statefulset name")
	}
}

// ============================================================================
// DaemonSet Tests
// ============================================================================

func TestListDaemonSets(t *testing.T) {
	daemonsets := []runtime.Object{
		&appsv1.DaemonSet{ObjectMeta: metav1.ObjectMeta{Name: "ds-1", Namespace: "default"}},
		&appsv1.DaemonSet{ObjectMeta: metav1.ObjectMeta{Name: "ds-2", Namespace: "default"}},
	}
	client := newTestClient(daemonsets...)

	result, err := client.ListDaemonSets("", "default")
	if err != nil {
		t.Fatalf("ListDaemonSets() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListDaemonSets() returned %d daemonsets, want 2", len(result))
	}
}

func TestGetDaemonSetYaml(t *testing.T) {
	ds := &appsv1.DaemonSet{
		ObjectMeta: metav1.ObjectMeta{Name: "test-ds", Namespace: "default"},
	}
	client := newTestClient(ds)

	yaml, err := client.GetDaemonSetYaml("default", "test-ds")
	if err != nil {
		t.Fatalf("GetDaemonSetYaml() error = %v", err)
	}
	if !strings.Contains(yaml, "test-ds") {
		t.Error("GetDaemonSetYaml() should contain daemonset name")
	}
}

// ============================================================================
// ReplicaSet Tests
// ============================================================================

func TestListReplicaSets(t *testing.T) {
	replicasets := []runtime.Object{
		&appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Name: "rs-1", Namespace: "default"}},
		&appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Name: "rs-2", Namespace: "default"}},
	}
	client := newTestClient(replicasets...)

	result, err := client.ListReplicaSets("", "default")
	if err != nil {
		t.Fatalf("ListReplicaSets() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListReplicaSets() returned %d replicasets, want 2", len(result))
	}
}

// ============================================================================
// ConfigMap Tests
// ============================================================================

func TestListConfigMaps(t *testing.T) {
	configmaps := []runtime.Object{
		&corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "cm-1", Namespace: "default"}},
		&corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "cm-2", Namespace: "default"}},
	}
	client := newTestClient(configmaps...)

	result, err := client.ListConfigMaps("default")
	if err != nil {
		t.Fatalf("ListConfigMaps() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListConfigMaps() returned %d configmaps, want 2", len(result))
	}
}

func TestGetConfigMapYaml(t *testing.T) {
	cm := &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{Name: "test-cm", Namespace: "default"},
		Data:       map[string]string{"key": "value"},
	}
	client := newTestClient(cm)

	yaml, err := client.GetConfigMapYaml("default", "test-cm")
	if err != nil {
		t.Fatalf("GetConfigMapYaml() error = %v", err)
	}
	if !strings.Contains(yaml, "test-cm") {
		t.Error("GetConfigMapYaml() should contain configmap name")
	}
}

func TestDeleteConfigMap(t *testing.T) {
	cm := &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "delete-me", Namespace: "default"}}
	client := newTestClient(cm)

	err := client.DeleteConfigMap("test-context", "default", "delete-me")
	if err != nil {
		t.Fatalf("DeleteConfigMap() error = %v", err)
	}
}

// ============================================================================
// Secret Tests
// ============================================================================

func TestListSecrets(t *testing.T) {
	secrets := []runtime.Object{
		&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "secret-1", Namespace: "default"}},
		&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "secret-2", Namespace: "default"}},
	}
	client := newTestClient(secrets...)

	result, err := client.ListSecrets("default")
	if err != nil {
		t.Fatalf("ListSecrets() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListSecrets() returned %d secrets, want 2", len(result))
	}
}

func TestGetSecretData(t *testing.T) {
	binaryValue := []byte{0x50, 0x4b, 0x03, 0x04, 0xba, 0xa0, 0xff}
	secret := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "test-secret", Namespace: "default"},
		Data: map[string][]byte{
			"password": []byte("secret123"),
			"bundle":   binaryValue,
		},
	}
	client := newTestClient(secret)

	data, err := client.GetSecretData("default", "test-secret")
	if err != nil {
		t.Fatalf("GetSecretData() error = %v", err)
	}
	entries := dataEntriesByKey(data)
	if entries["password"].Value != "secret123" {
		t.Errorf("GetSecretData() password = %q, want %q", entries["password"].Value, "secret123")
	}
	if entries["password"].Base64Value != base64.StdEncoding.EncodeToString([]byte("secret123")) {
		t.Errorf("GetSecretData() password base64 = %q", entries["password"].Base64Value)
	}
	if !entries["bundle"].IsBinary {
		t.Error("GetSecretData() binary bundle should be marked binary")
	}
	if entries["bundle"].Base64Value != base64.StdEncoding.EncodeToString(binaryValue) {
		t.Errorf("GetSecretData() bundle base64 = %q, want %q", entries["bundle"].Base64Value, base64.StdEncoding.EncodeToString(binaryValue))
	}
}

func TestUpdateSecretData(t *testing.T) {
	binaryValue := []byte{0x50, 0x4b, 0x03, 0x04, 0xba, 0xa0, 0xff}
	secret := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "test-secret", Namespace: "default"},
		Data:       map[string][]byte{"old": []byte("data")},
	}
	client := newTestClient(secret)

	newData := []DataEntry{
		{Key: "new", Value: "value", Encoding: DataEntryEncodingText, Source: DataEntrySourceData},
		{Key: "bundle", Base64Value: base64.StdEncoding.EncodeToString(binaryValue), Encoding: DataEntryEncodingBase64, IsBinary: true, Source: DataEntrySourceData},
	}
	err := client.UpdateSecretData("default", "test-secret", newData)
	if err != nil {
		t.Fatalf("UpdateSecretData() error = %v", err)
	}

	// Verify update
	updated, _ := client.clientset.CoreV1().Secrets("default").Get(context.TODO(), "test-secret", metav1.GetOptions{})
	if string(updated.Data["new"]) != "value" {
		t.Error("UpdateSecretData() did not update secret data")
	}
	if string(updated.Data["bundle"]) != string(binaryValue) {
		t.Errorf("UpdateSecretData() binary bytes = %v, want %v", updated.Data["bundle"], binaryValue)
	}
}

func TestConfigMapBinaryDataRoundTrip(t *testing.T) {
	binaryValue := []byte{0x50, 0x4b, 0x03, 0x04, 0xba, 0xa0, 0xff}
	cm := &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{Name: "test-cm", Namespace: "default"},
		Data:       map[string]string{"text": "hello"},
		BinaryData: map[string][]byte{"bundle": binaryValue},
	}
	client := newTestClient(cm)

	data, err := client.GetConfigMapData("default", "test-cm")
	if err != nil {
		t.Fatalf("GetConfigMapData() error = %v", err)
	}
	entries := dataEntriesByKey(data)
	if entries["text"].Value != "hello" {
		t.Errorf("GetConfigMapData() text = %q, want hello", entries["text"].Value)
	}
	if entries["bundle"].Source != DataEntrySourceBinaryData {
		t.Errorf("GetConfigMapData() binary source = %q, want %q", entries["bundle"].Source, DataEntrySourceBinaryData)
	}
	if entries["bundle"].Base64Value != base64.StdEncoding.EncodeToString(binaryValue) {
		t.Errorf("GetConfigMapData() bundle base64 = %q", entries["bundle"].Base64Value)
	}

	err = client.UpdateConfigMapData("default", "test-cm", []DataEntry{
		{Key: "text", Value: "updated", Encoding: DataEntryEncodingText, Source: DataEntrySourceData},
		{Key: "bundle", Base64Value: base64.StdEncoding.EncodeToString(binaryValue), Encoding: DataEntryEncodingBase64, IsBinary: true, Source: DataEntrySourceBinaryData},
	})
	if err != nil {
		t.Fatalf("UpdateConfigMapData() error = %v", err)
	}
	updated, _ := client.clientset.CoreV1().ConfigMaps("default").Get(context.TODO(), "test-cm", metav1.GetOptions{})
	if updated.Data["text"] != "updated" {
		t.Errorf("UpdateConfigMapData() text = %q, want updated", updated.Data["text"])
	}
	if string(updated.BinaryData["bundle"]) != string(binaryValue) {
		t.Errorf("UpdateConfigMapData() binary bytes = %v, want %v", updated.BinaryData["bundle"], binaryValue)
	}
}

func dataEntriesByKey(entries []DataEntry) map[string]DataEntry {
	result := map[string]DataEntry{}
	for _, entry := range entries {
		result[entry.Key] = entry
	}
	return result
}

func TestDeleteSecret(t *testing.T) {
	secret := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "delete-me", Namespace: "default"}}
	client := newTestClient(secret)

	err := client.DeleteSecret("test-context", "default", "delete-me")
	if err != nil {
		t.Fatalf("DeleteSecret() error = %v", err)
	}
}

// ============================================================================
// Ingress Tests
// ============================================================================

func TestListIngresses(t *testing.T) {
	ingresses := []runtime.Object{
		&networkingv1.Ingress{ObjectMeta: metav1.ObjectMeta{Name: "ing-1", Namespace: "default"}},
		&networkingv1.Ingress{ObjectMeta: metav1.ObjectMeta{Name: "ing-2", Namespace: "default"}},
	}
	client := newTestClient(ingresses...)

	result, err := client.ListIngresses("default")
	if err != nil {
		t.Fatalf("ListIngresses() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListIngresses() returned %d ingresses, want 2", len(result))
	}
}

func TestIngressCertificatePEM(t *testing.T) {
	ing := &networkingv1.Ingress{
		ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "one", UID: "original"},
		Spec:       networkingv1.IngressSpec{TLS: []networkingv1.IngressTLS{{SecretName: "site"}}},
	}
	secret := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "site", Namespace: "one"},
		Data: map[string][]byte{"tls.crt": []byte("public"), "tls.key": []byte("synthetic")}}
	client := newTestClient(ing, secret)
	if pem, err := client.IngressCertificatePEM("one", "web", "original", "site"); err != nil || pem != "public" {
		t.Fatalf("expected the linked certificate, got error %v", err)
	}
	for _, args := range [][3]string{{"one", "replacement", "site"}, {"one", "original", "other"}, {"two", "original", "site"}} {
		if pem, err := client.IngressCertificatePEM(args[0], "web", args[1], args[2]); err == nil || pem != "" {
			t.Errorf("returned material for an unrelated reference %v", args)
		}
	}
}

func TestGetIngressYaml(t *testing.T) {
	ing := &networkingv1.Ingress{
		ObjectMeta: metav1.ObjectMeta{Name: "test-ing", Namespace: "default"},
	}
	client := newTestClient(ing)

	yaml, err := client.GetIngressYaml("default", "test-ing")
	if err != nil {
		t.Fatalf("GetIngressYaml() error = %v", err)
	}
	if !strings.Contains(yaml, "test-ing") {
		t.Error("GetIngressYaml() should contain ingress name")
	}
}

// ============================================================================
// Event Tests
// ============================================================================

func TestListEvents(t *testing.T) {
	events := []runtime.Object{
		&corev1.Event{ObjectMeta: metav1.ObjectMeta{Name: "event-1", Namespace: "default"}},
		&corev1.Event{ObjectMeta: metav1.ObjectMeta{Name: "event-2", Namespace: "default"}},
	}
	client := newTestClient(events...)

	result, err := client.ListEvents("default")
	if err != nil {
		t.Fatalf("ListEvents() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListEvents() returned %d events, want 2", len(result))
	}
}

func TestGetEventYAML(t *testing.T) {
	event := &corev1.Event{
		ObjectMeta: metav1.ObjectMeta{Name: "test-event", Namespace: "default"},
		Reason:     "TestReason",
		Message:    "Test message",
	}
	client := newTestClient(event)

	yaml, err := client.GetEventYAML("default", "test-event")
	if err != nil {
		t.Fatalf("GetEventYAML() error = %v", err)
	}
	if !strings.Contains(yaml, "test-event") {
		t.Error("GetEventYAML() should contain event name")
	}
}

func TestDeleteEvent(t *testing.T) {
	event := &corev1.Event{ObjectMeta: metav1.ObjectMeta{Name: "delete-me", Namespace: "default"}}
	client := newTestClient(event)

	err := client.DeleteEvent("test-context", "default", "delete-me")
	if err != nil {
		t.Fatalf("DeleteEvent() error = %v", err)
	}
}

// ============================================================================
// Job Tests
// ============================================================================

func TestListJobs(t *testing.T) {
	jobs := []runtime.Object{
		&batchv1.Job{ObjectMeta: metav1.ObjectMeta{Name: "job-1", Namespace: "default"}},
		&batchv1.Job{ObjectMeta: metav1.ObjectMeta{Name: "job-2", Namespace: "default"}},
	}
	client := newTestClient(jobs...)

	result, err := client.ListJobs("", "default")
	if err != nil {
		t.Fatalf("ListJobs() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListJobs() returned %d jobs, want 2", len(result))
	}
}

// ============================================================================
// CronJob Tests
// ============================================================================

func TestListCronJobs(t *testing.T) {
	cronjobs := []runtime.Object{
		&batchv1.CronJob{ObjectMeta: metav1.ObjectMeta{Name: "cj-1", Namespace: "default"}},
		&batchv1.CronJob{ObjectMeta: metav1.ObjectMeta{Name: "cj-2", Namespace: "default"}},
	}
	client := newTestClient(cronjobs...)

	result, err := client.ListCronJobs("", "default")
	if err != nil {
		t.Fatalf("ListCronJobs() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListCronJobs() returned %d cronjobs, want 2", len(result))
	}
}

// ============================================================================
// PersistentVolume Tests
// ============================================================================

func TestListPVs(t *testing.T) {
	pvs := []runtime.Object{
		&corev1.PersistentVolume{ObjectMeta: metav1.ObjectMeta{Name: "pv-1"}},
		&corev1.PersistentVolume{ObjectMeta: metav1.ObjectMeta{Name: "pv-2"}},
	}
	client := newTestClient(pvs...)

	result, err := client.ListPVs("")
	if err != nil {
		t.Fatalf("ListPVs() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListPVs() returned %d pvs, want 2", len(result))
	}
}

// ============================================================================
// PersistentVolumeClaim Tests
// ============================================================================

func TestListPVCs(t *testing.T) {
	pvcs := []runtime.Object{
		&corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Name: "pvc-1", Namespace: "default"}},
		&corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Name: "pvc-2", Namespace: "default"}},
	}
	client := newTestClient(pvcs...)

	result, err := client.ListPVCs("", "default")
	if err != nil {
		t.Fatalf("ListPVCs() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListPVCs() returned %d pvcs, want 2", len(result))
	}
}

// ============================================================================
// StorageClass Tests
// ============================================================================

func TestListStorageClasses(t *testing.T) {
	scs := []runtime.Object{
		&storagev1.StorageClass{ObjectMeta: metav1.ObjectMeta{Name: "standard"}},
		&storagev1.StorageClass{ObjectMeta: metav1.ObjectMeta{Name: "fast"}},
	}
	client := newTestClient(scs...)

	result, err := client.ListStorageClasses("")
	if err != nil {
		t.Fatalf("ListStorageClasses() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListStorageClasses() returned %d storageclasses, want 2", len(result))
	}
}

// ============================================================================
// HPA Tests
// ============================================================================

func TestListHPAs(t *testing.T) {
	hpas := []runtime.Object{
		&autoscalingv2.HorizontalPodAutoscaler{ObjectMeta: metav1.ObjectMeta{Name: "hpa-1", Namespace: "default"}},
		&autoscalingv2.HorizontalPodAutoscaler{ObjectMeta: metav1.ObjectMeta{Name: "hpa-2", Namespace: "default"}},
	}
	client := newTestClient(hpas...)

	result, err := client.ListHPAs("default")
	if err != nil {
		t.Fatalf("ListHPAs() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListHPAs() returned %d hpas, want 2", len(result))
	}
}

// ============================================================================
// PodDisruptionBudget Tests
// ============================================================================

func TestListPDBs(t *testing.T) {
	pdbs := []runtime.Object{
		&policyv1.PodDisruptionBudget{ObjectMeta: metav1.ObjectMeta{Name: "pdb-1", Namespace: "default"}},
		&policyv1.PodDisruptionBudget{ObjectMeta: metav1.ObjectMeta{Name: "pdb-2", Namespace: "default"}},
	}
	client := newTestClient(pdbs...)

	result, err := client.ListPDBs("default")
	if err != nil {
		t.Fatalf("ListPDBs() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListPDBs() returned %d pdbs, want 2", len(result))
	}
}

// ============================================================================
// NetworkPolicy Tests
// ============================================================================

func TestListNetworkPolicies(t *testing.T) {
	netpols := []runtime.Object{
		&networkingv1.NetworkPolicy{ObjectMeta: metav1.ObjectMeta{Name: "np-1", Namespace: "default"}},
		&networkingv1.NetworkPolicy{ObjectMeta: metav1.ObjectMeta{Name: "np-2", Namespace: "default"}},
	}
	client := newTestClient(netpols...)

	result, err := client.ListNetworkPolicies("default")
	if err != nil {
		t.Fatalf("ListNetworkPolicies() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListNetworkPolicies() returned %d networkpolicies, want 2", len(result))
	}
}

// ============================================================================
// ServiceAccount Tests
// ============================================================================

func TestListServiceAccounts(t *testing.T) {
	sas := []runtime.Object{
		&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "sa-1", Namespace: "default"}},
		&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "sa-2", Namespace: "default"}},
	}
	client := newTestClient(sas...)

	result, err := client.ListServiceAccounts("default")
	if err != nil {
		t.Fatalf("ListServiceAccounts() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListServiceAccounts() returned %d serviceaccounts, want 2", len(result))
	}
}

// ============================================================================
// Role Tests
// ============================================================================

func TestListRoles(t *testing.T) {
	roles := []runtime.Object{
		&rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: "role-1", Namespace: "default"}},
		&rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: "role-2", Namespace: "default"}},
	}
	client := newTestClient(roles...)

	result, err := client.ListRoles("default")
	if err != nil {
		t.Fatalf("ListRoles() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListRoles() returned %d roles, want 2", len(result))
	}
}

// ============================================================================
// RoleBinding Tests
// ============================================================================

func TestListRoleBindings(t *testing.T) {
	rbs := []runtime.Object{
		&rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: "rb-1", Namespace: "default"}},
		&rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: "rb-2", Namespace: "default"}},
	}
	client := newTestClient(rbs...)

	result, err := client.ListRoleBindings("default")
	if err != nil {
		t.Fatalf("ListRoleBindings() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListRoleBindings() returned %d rolebindings, want 2", len(result))
	}
}

// ============================================================================
// ClusterRole Tests
// ============================================================================

func TestListClusterRoles(t *testing.T) {
	crs := []runtime.Object{
		&rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "cr-1"}},
		&rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "cr-2"}},
	}
	client := newTestClient(crs...)

	result, err := client.ListClusterRoles()
	if err != nil {
		t.Fatalf("ListClusterRoles() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListClusterRoles() returned %d clusterroles, want 2", len(result))
	}
}

// ============================================================================
// ClusterRoleBinding Tests
// ============================================================================

func TestListClusterRoleBindings(t *testing.T) {
	crbs := []runtime.Object{
		&rbacv1.ClusterRoleBinding{ObjectMeta: metav1.ObjectMeta{Name: "crb-1"}},
		&rbacv1.ClusterRoleBinding{ObjectMeta: metav1.ObjectMeta{Name: "crb-2"}},
	}
	client := newTestClient(crbs...)

	result, err := client.ListClusterRoleBindings()
	if err != nil {
		t.Fatalf("ListClusterRoleBindings() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListClusterRoleBindings() returned %d clusterrolebindings, want 2", len(result))
	}
}

// ============================================================================
// PriorityClass Tests
// ============================================================================

func TestListPriorityClasses(t *testing.T) {
	pcs := []runtime.Object{
		&schedulingv1.PriorityClass{ObjectMeta: metav1.ObjectMeta{Name: "high"}},
		&schedulingv1.PriorityClass{ObjectMeta: metav1.ObjectMeta{Name: "low"}},
	}
	client := newTestClient(pcs...)

	result, err := client.ListPriorityClasses()
	if err != nil {
		t.Fatalf("ListPriorityClasses() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListPriorityClasses() returned %d priorityclasses, want 2", len(result))
	}
}

// ============================================================================
// ResourceQuota Tests
// ============================================================================

func TestListResourceQuotas(t *testing.T) {
	rqs := []runtime.Object{
		&corev1.ResourceQuota{ObjectMeta: metav1.ObjectMeta{Name: "rq-1", Namespace: "default"}},
		&corev1.ResourceQuota{ObjectMeta: metav1.ObjectMeta{Name: "rq-2", Namespace: "default"}},
	}
	client := newTestClient(rqs...)

	result, err := client.ListResourceQuotas("default")
	if err != nil {
		t.Fatalf("ListResourceQuotas() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListResourceQuotas() returned %d resourcequotas, want 2", len(result))
	}
}

// ============================================================================
// LimitRange Tests
// ============================================================================

func TestListLimitRanges(t *testing.T) {
	lrs := []runtime.Object{
		&corev1.LimitRange{ObjectMeta: metav1.ObjectMeta{Name: "lr-1", Namespace: "default"}},
		&corev1.LimitRange{ObjectMeta: metav1.ObjectMeta{Name: "lr-2", Namespace: "default"}},
	}
	client := newTestClient(lrs...)

	result, err := client.ListLimitRanges("default")
	if err != nil {
		t.Fatalf("ListLimitRanges() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListLimitRanges() returned %d limitranges, want 2", len(result))
	}
}

// ============================================================================
// Lease Tests
// ============================================================================

func TestListLeases(t *testing.T) {
	leases := []runtime.Object{
		&coordinationv1.Lease{ObjectMeta: metav1.ObjectMeta{Name: "lease-1", Namespace: "default"}},
		&coordinationv1.Lease{ObjectMeta: metav1.ObjectMeta{Name: "lease-2", Namespace: "default"}},
	}
	client := newTestClient(leases...)

	result, err := client.ListLeases("", "default")
	if err != nil {
		t.Fatalf("ListLeases() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListLeases() returned %d leases, want 2", len(result))
	}
}

// ============================================================================
// EndpointSlice Tests
// ============================================================================

func TestListEndpointSlices(t *testing.T) {
	eps := []runtime.Object{
		&discoveryv1.EndpointSlice{ObjectMeta: metav1.ObjectMeta{Name: "eps-1", Namespace: "default"}},
		&discoveryv1.EndpointSlice{ObjectMeta: metav1.ObjectMeta{Name: "eps-2", Namespace: "default"}},
	}
	client := newTestClient(eps...)

	result, err := client.ListEndpointSlices("default")
	if err != nil {
		t.Fatalf("ListEndpointSlices() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListEndpointSlices() returned %d endpointslices, want 2", len(result))
	}
}

// ============================================================================
// Endpoints Tests
// ============================================================================

func TestListEndpoints(t *testing.T) {
	endpoints := []runtime.Object{
		&corev1.Endpoints{ObjectMeta: metav1.ObjectMeta{Name: "ep-1", Namespace: "default"}},
		&corev1.Endpoints{ObjectMeta: metav1.ObjectMeta{Name: "ep-2", Namespace: "default"}},
	}
	client := newTestClient(endpoints...)

	result, err := client.ListEndpoints("default")
	if err != nil {
		t.Fatalf("ListEndpoints() error = %v", err)
	}
	if len(result) != 2 {
		t.Errorf("ListEndpoints() returned %d endpoints, want 2", len(result))
	}
}

// ============================================================================
// RuntimeObjectToMap Tests
// ============================================================================

func TestRuntimeObjectToMap(t *testing.T) {
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "test-pod", Namespace: "default"},
		Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "c1", Image: "nginx"}}},
	}

	result, err := RuntimeObjectToMap(pod)
	if err != nil {
		t.Fatalf("RuntimeObjectToMap() error = %v", err)
	}

	metadata, ok := result["metadata"].(map[string]interface{})
	if !ok {
		t.Fatal("RuntimeObjectToMap() should have metadata")
	}
	if metadata["name"] != "test-pod" {
		t.Errorf("RuntimeObjectToMap() name = %v, want test-pod", metadata["name"])
	}
}

// ============================================================================
// Watch Tests
// ============================================================================

func TestWatchPods(t *testing.T) {
	client := newTestClient()
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()

	watcher, err := client.WatchPods(ctx, "default")
	if err != nil {
		t.Fatalf("WatchPods() error = %v", err)
	}
	defer watcher.Stop()

	// Just verify we got a watcher
	if watcher == nil {
		t.Error("WatchPods() returned nil watcher")
	}
}

func TestWatchResource(t *testing.T) {
	tests := []struct {
		name         string
		resourceType string
		namespace    string
	}{
		{"pods", "pods", "default"},
		{"services", "services", "default"},
		{"deployments", "deployments", "default"},
		{"configmaps", "configmaps", "default"},
		{"secrets", "secrets", "default"},
		{"namespaces", "namespaces", ""},
		{"nodes", "nodes", ""},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			client := newTestClient()
			ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
			defer cancel()

			watcher, err := client.WatchResource(ctx, tt.resourceType, tt.namespace, "")
			if err != nil {
				t.Fatalf("WatchResource(%s) error = %v", tt.resourceType, err)
			}
			defer watcher.Stop()

			if watcher == nil {
				t.Errorf("WatchResource(%s) returned nil watcher", tt.resourceType)
			}
		})
	}
}

// ============================================================================
// Pod Management Tests
// ============================================================================

func TestDeletePod(t *testing.T) {
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "delete-me", Namespace: "default"},
		Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "c1", Image: "nginx"}}},
	}
	client := newTestClient(pod)

	err := client.DeletePod("", "default", "delete-me")
	if err != nil {
		t.Fatalf("DeletePod() error = %v", err)
	}
}

func TestGetPodYaml(t *testing.T) {
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "test-pod", Namespace: "default"},
		Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "c1", Image: "nginx"}}},
	}
	client := newTestClient(pod)

	yaml, err := client.GetPodYaml("default", "test-pod")
	if err != nil {
		t.Fatalf("GetPodYaml() error = %v", err)
	}
	if !strings.Contains(yaml, "test-pod") {
		t.Error("GetPodYaml() should contain pod name")
	}
}

// ============================================================================
// Node Management Tests
// ============================================================================

func TestSetNodeSchedulable(t *testing.T) {
	node := &corev1.Node{
		ObjectMeta: metav1.ObjectMeta{Name: "test-node"},
		Spec:       corev1.NodeSpec{Unschedulable: false},
	}
	client := newTestClient(node)

	// Cordon node
	err := client.SetNodeSchedulable("", "test-node", false)
	if err != nil {
		t.Fatalf("SetNodeSchedulable(false) error = %v", err)
	}

	updated, _ := client.clientset.CoreV1().Nodes().Get(context.TODO(), "test-node", metav1.GetOptions{})
	if !updated.Spec.Unschedulable {
		t.Error("SetNodeSchedulable(false) should set Unschedulable to true")
	}

	// Uncordon node
	err = client.SetNodeSchedulable("", "test-node", true)
	if err != nil {
		t.Fatalf("SetNodeSchedulable(true) error = %v", err)
	}

	updated, _ = client.clientset.CoreV1().Nodes().Get(context.TODO(), "test-node", metav1.GetOptions{})
	if updated.Spec.Unschedulable {
		t.Error("SetNodeSchedulable(true) should set Unschedulable to false")
	}
}

func TestSessionTargetIdentity(t *testing.T) {
	client := newTestClient(
		&corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "worker", UID: "node2"}},
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "api", Namespace: "shop", UID: "pod2"}, Status: corev1.PodStatus{
			InitContainerStatuses: []corev1.ContainerStatus{{Name: "setup", State: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: "Completed"}}}},
			ContainerStatuses:     []corev1.ContainerStatus{{Name: "server", State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}}},
		}})
	if _, err := client.CreateNodeDebugPod("test-context", "worker", "node1", ""); err == nil || !strings.Contains(err.Error(), "replaced") {
		t.Fatalf("wrong node accepted: %v", err)
	}
	if _, err := client.PodContainerState("test-context", "shop", "api", "pod1", "server"); err == nil || !strings.Contains(err.Error(), "replaced") {
		t.Fatalf("wrong pod accepted: %v", err)
	}
	for name, want := range map[string]string{"server": "Running", "setup": "Terminated Completed", "missing": "Pending"} {
		got, err := client.PodContainerState("test-context", "shop", "api", "pod2", name)
		if got != want || err != nil {
			t.Errorf("%s: %s %v", name, got, err)
		}
	}
}

func TestFileIdentityAndNestedMounts(t *testing.T) {
	ro := true
	pod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "app", Namespace: "shop", UID: "current"}, Spec: corev1.PodSpec{
		Volumes: []corev1.Volume{{Name: "vault", VolumeSource: corev1.VolumeSource{Secret: &corev1.SecretVolumeSource{}}}},
		Containers: []corev1.Container{{Name: "main", SecurityContext: &corev1.SecurityContext{ReadOnlyRootFilesystem: &ro},
			VolumeMounts: []corev1.VolumeMount{{Name: "scratch", MountPath: "/cache"}, {Name: "vault", MountPath: "/cache/config"}}}},
	}}
	target := newTestClient(pod).PodFileTarget("shop", "app", "main")
	if err := target.VerifyIdentity(t.Context(), "old", "/cache/file", true, false); err == nil {
		t.Fatal("replaced uid accepted")
	}
	for _, p := range []string{"/cache", "/cache/config/entry", "/cache2/file", "/cache/../other", "/"} {
		if err := target.VerifyIdentity(t.Context(), "current", p, true, false); err == nil {
			t.Errorf("allowed write to %s", p)
		}
	}
	if err := target.VerifyIdentity(t.Context(), "current", "/cache/file", true, false); err != nil {
		t.Fatal(err)
	}
	if err := target.VerifyIdentity(t.Context(), "current", "/cache/config/entry", false, true); err == nil {
		t.Fatal("previewed a secret volume")
	}
}

func TestPodFilesTransferGuards(t *testing.T) {
	for _, compressed := range []bool{true, false} {
		for _, approved := range []bool{true, false} {
			flags := extractUpload("/destination", compressed, approved)[1]
			if strings.Contains(flags, "k") == approved || strings.Contains(flags, "z") != compressed {
				t.Fatalf("unexpected tar flags %s", flags)
			}
		}
	}
	var prefix previewPrefix
	for i := 0; i < 4; i++ {
		b := []byte(strings.Repeat("x", 4096))
		if n, err := prefix.Write(b); err != nil || n != len(b) {
			t.Fatalf("did not drain preview: %d %v", n, err)
		}
	}
	if len(prefix.data) != 8193 {
		t.Fatal(len(prefix.data))
	}
}

func TestConnectionTestTimeouts(t *testing.T) {
	c := newTestClient()
	if got := c.checkTimeoutLocked("prod"); got != 5*time.Second {
		t.Fatal(got)
	}
	overrides := map[string]int{"prod": 22, "bad": 90}
	c.SetConnectionTestTimeouts(10, overrides)
	overrides["prod"] = 1
	for name, seconds := range map[string]int{"prod": 22, "dev": 10, "bad": 10} {
		if got := c.checkTimeoutLocked(name); got != time.Duration(seconds)*time.Second {
			t.Errorf("%s received %v", name, got)
		}
	}
	c.SetConnectionTestTimeouts(-1, nil)
	if got := c.checkTimeoutLocked("prod"); got != 5*time.Second {
		t.Fatal(got)
	}
}
