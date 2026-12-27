package k8s

import (
	"context"
	"fmt"
	"log"
	"strings"

	apiextensionsv1 "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
	apiextensionsclientset "k8s.io/apiextensions-apiserver/pkg/client/clientset/clientset"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/tools/clientcmd"
	"sigs.k8s.io/yaml"
)

// ValidateCustomResourceGVR checks custom resource coordinates that come from a
// caller. The dynamic client puts them into the request path without checks,
// and the path is joined with path.Join, which resolves "..". A group such as
// ".." can thus turn a custom resource request into a request for another
// API path, for example all Secrets. The group must be a non-empty DNS-1123
// subdomain. The version and the resource (plural) must be DNS-1123 labels.
func ValidateCustomResourceGVR(group, version, resource string) error {
	if group == "" {
		return fmt.Errorf("invalid custom resource group: the group is empty")
	}
	if msgs := validation.IsDNS1123Subdomain(group); len(msgs) > 0 {
		return fmt.Errorf("invalid custom resource group %q: %s", group, strings.Join(msgs, "; "))
	}
	if msgs := validation.IsDNS1123Label(version); len(msgs) > 0 {
		return fmt.Errorf("invalid custom resource version %q: %s", version, strings.Join(msgs, "; "))
	}
	if msgs := validation.IsDNS1123Label(resource); len(msgs) > 0 {
		return fmt.Errorf("invalid custom resource plural %q: %s", resource, strings.Join(msgs, "; "))
	}
	return nil
}

func (c *Client) getApiExtensionsClientForContext(contextName string) (*apiextensionsclientset.Clientset, error) {
	if IsDebugClusterContext(contextName) {
		return nil, fmt.Errorf("CRDs are not supported on the debug cluster")
	}

	loadingRules := c.getLoadingRules()

	configOverrides := &clientcmd.ConfigOverrides{}
	if contextName != "" {
		configOverrides.CurrentContext = contextName
	}

	configLoader := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(loadingRules, configOverrides)
	config, err := configLoader.ClientConfig()
	if err != nil {
		return nil, fmt.Errorf("failed to load client config for context %s: %w", contextName, err)
	}

	return newAuthenticatedClient(config, apiextensionsclientset.NewForConfigAndClient)
}

// CustomResourceDefinition operations (cluster-scoped)
func (c *Client) ListCRDs(contextName string) ([]apiextensionsv1.CustomResourceDefinition, error) {
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	return c.ListCRDsWithContext(ctx, contextName)
}

// ListCRDsWithContext lists CRDs with cancellation support and pagination.
func (c *Client) ListCRDsWithContext(ctx context.Context, contextName string, onProgress ...func(loaded, total int)) ([]apiextensionsv1.CustomResourceDefinition, error) {
	cs, err := c.getApiExtensionsClientForContext(contextName)
	if err != nil {
		return nil, fmt.Errorf("failed to get apiextensions client for context %s: %w", contextName, err)
	}
	var progressFn func(loaded, total int)
	if len(onProgress) > 0 {
		progressFn = onProgress[0]
	}
	result, err := paginatedList(ctx, "crds", defaultPageSize, func(ctx context.Context, opts metav1.ListOptions) ([]apiextensionsv1.CustomResourceDefinition, string, *int64, error) {
		list, err := cs.ApiextensionsV1().CustomResourceDefinitions().List(ctx, opts)
		if err != nil {
			return nil, "", nil, err
		}
		noteListResourceVersion(ctx, list.ResourceVersion)
		return list.Items, list.Continue, list.RemainingItemCount, nil
	}, progressFn)
	if err != nil {
		if isCancelledError(err) {
			return nil, ErrRequestCancelled
		}
		return nil, err
	}
	return result, nil
}

func (c *Client) GetCRDYaml(contextName, name string) (string, error) {
	cs, err := c.getApiExtensionsClientForContext(contextName)
	if err != nil {
		return "", fmt.Errorf("failed to get apiextensions client: %w", err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	crd, err := cs.ApiextensionsV1().CustomResourceDefinitions().Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return "", err
	}

	crd.ManagedFields = nil

	yamlBytes, err := yaml.Marshal(crd)
	if err != nil {
		return "", err
	}
	return string(yamlBytes), nil
}

func (c *Client) UpdateCRDYaml(contextName, name, yamlContent string) error {
	cs, err := c.getApiExtensionsClientForContext(contextName)
	if err != nil {
		return fmt.Errorf("failed to get apiextensions client: %w", err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	var crd apiextensionsv1.CustomResourceDefinition
	if err := yaml.Unmarshal([]byte(yamlContent), &crd); err != nil {
		return fmt.Errorf("failed to parse YAML: %w", err)
	}
	_, err = cs.ApiextensionsV1().CustomResourceDefinitions().Update(ctx, &crd, metav1.UpdateOptions{})
	return err
}

func (c *Client) DeleteCRD(contextName, name string) error {
	log.Printf("Deleting CRD: context=%s, name=%s", contextName, name)
	cs, err := c.getApiExtensionsClientForContext(contextName)
	if err != nil {
		return fmt.Errorf("failed to get apiextensions client for context %s: %w", contextName, err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	return cs.ApiextensionsV1().CustomResourceDefinitions().Delete(ctx, name, metav1.DeleteOptions{})
}

// PrinterColumn represents an additional printer column from a CRD
type PrinterColumn struct {
	Name        string `json:"name"`
	Type        string `json:"type"`        // string, integer, number, boolean, date
	JSONPath    string `json:"jsonPath"`    // JSONPath expression to extract value
	Description string `json:"description"` // Optional description
	Priority    int32  `json:"priority"`    // 0 = always show, higher = hide in narrow views
}

// GetCRDPrinterColumns returns the additional printer columns for a CRD
func (c *Client) GetCRDPrinterColumns(contextName, crdName string) ([]PrinterColumn, error) {
	cs, err := c.getApiExtensionsClientForContext(contextName)
	if err != nil {
		return nil, fmt.Errorf("failed to get apiextensions client: %w", err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()

	crd, err := cs.ApiextensionsV1().CustomResourceDefinitions().Get(ctx, crdName, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to get CRD %s: %w", crdName, err)
	}

	var columns []PrinterColumn

	// Find the served version's printer columns
	for _, version := range crd.Spec.Versions {
		if version.Served {
			for _, col := range version.AdditionalPrinterColumns {
				columns = append(columns, PrinterColumn{
					Name:        col.Name,
					Type:        col.Type,
					JSONPath:    col.JSONPath,
					Description: col.Description,
					Priority:    col.Priority,
				})
			}
			break // Use the first served version
		}
	}

	return columns, nil
}

// CRDViewInfo is what a custom resource view needs to know about a CRD: its scope and the
// printer columns of the requested version.
type CRDViewInfo struct {
	Namespaced bool            `json:"namespaced"`
	Columns    []PrinterColumn `json:"columns"`
	Served     []string        `json:"served"`
	Storage    string          `json:"storage"`
}

// ResolveCRDView reads the CRD that defines group/resource and returns its scope and the
// additionalPrinterColumns of the requested served version only.
func (c *Client) ResolveCRDView(contextName, group, version, resource string) (CRDViewInfo, error) {
	cs, err := c.getApiExtensionsClientForContext(contextName)
	if err != nil {
		return CRDViewInfo{}, fmt.Errorf("failed to get apiextensions client: %w", err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	name := resource
	if group != "" {
		name = resource + "." + group
	}
	crd, err := cs.ApiextensionsV1().CustomResourceDefinitions().Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return CRDViewInfo{}, fmt.Errorf("failed to get CRD %s: %w", name, err)
	}
	return resolveCRDVersion(crd, version)
}

func resolveCRDVersion(crd *apiextensionsv1.CustomResourceDefinition, version string) (CRDViewInfo, error) {
	info := CRDViewInfo{Namespaced: crd.Spec.Scope == apiextensionsv1.NamespaceScoped}
	found := false
	for _, v := range crd.Spec.Versions {
		if v.Storage {
			info.Storage = v.Name
		}
		if !v.Served {
			continue
		}
		info.Served = append(info.Served, v.Name)
		if v.Name != version {
			continue
		}
		found = true
		for _, col := range v.AdditionalPrinterColumns {
			info.Columns = append(info.Columns, PrinterColumn{Name: col.Name, Type: col.Type, JSONPath: col.JSONPath, Description: col.Description, Priority: col.Priority})
		}
	}
	if !found {
		return info, fmt.Errorf("version %s is not served by %s", version, crd.Name)
	}
	return info, nil
}

// getDynamicClientForContext returns a dynamic client for a given context
func (c *Client) getDynamicClientForContext(contextName string) (dynamic.Interface, error) {
	// If context is empty, use the client's current context (not kubeconfig's default)
	if contextName == "" {
		c.mu.RLock()
		contextName = c.currentContext
		c.mu.RUnlock()
	}

	if IsDebugClusterContext(contextName) {
		return nil, fmt.Errorf("custom resources are not supported on the debug cluster")
	}

	loadingRules := c.getLoadingRules()

	configOverrides := &clientcmd.ConfigOverrides{}
	if contextName != "" {
		configOverrides.CurrentContext = contextName
	}

	configLoader := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(loadingRules, configOverrides)
	config, err := configLoader.ClientConfig()
	if err != nil {
		return nil, fmt.Errorf("failed to load client config for context %s: %w", contextName, err)
	}

	return newAuthenticatedClient(config, dynamic.NewForConfigAndClient)
}

// ListCustomResources lists instances of a custom resource
func (c *Client) ListCustomResources(contextName, group, version, resource, namespace string) ([]map[string]interface{}, error) {
	ctx, cancel := c.contextWithTimeout()
	defer cancel()
	return c.ListCustomResourcesWithContext(ctx, contextName, group, version, resource, namespace)
}

// ListCustomResourcesWithContext lists custom resource instances with cancellation support and pagination.
func (c *Client) ListCustomResourcesWithContext(ctx context.Context, contextName, group, version, resource, namespace string, onProgress ...func(loaded, total int)) ([]map[string]interface{}, error) {
	if err := ValidateCustomResourceGVR(group, version, resource); err != nil {
		return nil, err
	}
	dc, err := c.getDynamicClientForContext(contextName)
	if err != nil {
		return nil, fmt.Errorf("failed to get dynamic client for context %s: %w", contextName, err)
	}

	gvr := schema.GroupVersionResource{
		Group:    group,
		Version:  version,
		Resource: resource,
	}

	var progressFn func(loaded, total int)
	if len(onProgress) > 0 {
		progressFn = onProgress[0]
	}
	return listCustomResourcesFrom(ctx, dc, gvr, namespace, progressFn)
}

// listCustomResourcesFrom lists one custom resource type through dc. It records
// the list resourceVersion and outcome like every other list, so a watcher can
// start from the version this list returned.
func listCustomResourcesFrom(ctx context.Context, dc dynamic.Interface, gvr schema.GroupVersionResource, namespace string, progressFn func(loaded, total int)) ([]map[string]interface{}, error) {
	// Paginate unstructured items, then convert to maps
	result, err := paginatedList(ctx, "customresources", defaultPageSize, func(ctx context.Context, opts metav1.ListOptions) ([]map[string]interface{}, string, *int64, error) {
		var list *unstructured.UnstructuredList
		var err error
		if namespace != "" {
			list, err = dc.Resource(gvr).Namespace(namespace).List(ctx, opts)
		} else {
			list, err = dc.Resource(gvr).List(ctx, opts)
		}
		if err != nil {
			return nil, "", nil, err
		}
		items := make([]map[string]interface{}, len(list.Items))
		for i, item := range list.Items {
			items[i] = item.Object
		}
		noteListResourceVersion(ctx, list.GetResourceVersion())
		return items, list.GetContinue(), list.GetRemainingItemCount(), nil
	}, progressFn)
	if err != nil {
		if isCancelledError(err) {
			return nil, ErrRequestCancelled
		}
		return nil, err
	}
	return result, nil
}

// GetCustomResourceYaml gets a custom resource instance as YAML
func (c *Client) GetCustomResourceYaml(contextName, group, version, resource, namespace, name string) (string, error) {
	if err := ValidateCustomResourceGVR(group, version, resource); err != nil {
		return "", err
	}
	dc, err := c.getDynamicClientForContext(contextName)
	if err != nil {
		return "", fmt.Errorf("failed to get dynamic client: %w", err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()

	gvr := schema.GroupVersionResource{
		Group:    group,
		Version:  version,
		Resource: resource,
	}

	var obj *unstructured.Unstructured
	if namespace != "" {
		obj, err = dc.Resource(gvr).Namespace(namespace).Get(ctx, name, metav1.GetOptions{})
	} else {
		obj, err = dc.Resource(gvr).Get(ctx, name, metav1.GetOptions{})
	}
	if err != nil {
		return "", err
	}

	// Remove managed fields
	unstructured.RemoveNestedField(obj.Object, "metadata", "managedFields")

	yamlBytes, err := yaml.Marshal(obj.Object)
	if err != nil {
		return "", err
	}
	return string(yamlBytes), nil
}

// UpdateCustomResourceYaml updates a custom resource instance from YAML
func (c *Client) UpdateCustomResourceYaml(contextName, group, version, resource, namespace, name, yamlContent string) error {
	if err := ValidateCustomResourceGVR(group, version, resource); err != nil {
		return err
	}
	dc, err := c.getDynamicClientForContext(contextName)
	if err != nil {
		return fmt.Errorf("failed to get dynamic client: %w", err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()

	gvr := schema.GroupVersionResource{
		Group:    group,
		Version:  version,
		Resource: resource,
	}

	var obj map[string]interface{}
	if err := yaml.Unmarshal([]byte(yamlContent), &obj); err != nil {
		return fmt.Errorf("failed to parse YAML: %w", err)
	}

	unstructuredObj := &unstructured.Unstructured{Object: obj}

	if namespace != "" {
		_, err = dc.Resource(gvr).Namespace(namespace).Update(ctx, unstructuredObj, metav1.UpdateOptions{})
	} else {
		_, err = dc.Resource(gvr).Update(ctx, unstructuredObj, metav1.UpdateOptions{})
	}
	return err
}

// DeleteCustomResource deletes a custom resource instance
func (c *Client) DeleteCustomResource(contextName, group, version, resource, namespace, name string) error {
	log.Printf("Deleting custom resource: context=%s, gvr=%s/%s/%s, ns=%s, name=%s", contextName, group, version, resource, namespace, name)
	if err := ValidateCustomResourceGVR(group, version, resource); err != nil {
		return err
	}
	dc, err := c.getDynamicClientForContext(contextName)
	if err != nil {
		return fmt.Errorf("failed to get dynamic client for context %s: %w", contextName, err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()

	gvr := schema.GroupVersionResource{
		Group:    group,
		Version:  version,
		Resource: resource,
	}

	if namespace != "" {
		return dc.Resource(gvr).Namespace(namespace).Delete(ctx, name, metav1.DeleteOptions{})
	}
	return dc.Resource(gvr).Delete(ctx, name, metav1.DeleteOptions{})
}

// GetCustomResourceEvents returns events related to a custom resource instance
func (c *Client) GetCustomResourceEvents(contextName, group, version, resource, namespace, name, kind string) ([]map[string]interface{}, error) {
	cs, err := c.getClientForContext(contextName)
	if err != nil {
		return nil, fmt.Errorf("failed to get client for context %s: %w", contextName, err)
	}
	ctx, cancel := c.contextWithTimeout()
	defer cancel()

	// Use field selector to filter events by involvedObject
	fieldSelector := fmt.Sprintf("involvedObject.name=%s", name)
	if kind != "" {
		fieldSelector += fmt.Sprintf(",involvedObject.kind=%s", kind)
	}

	events, err := cs.CoreV1().Events(namespace).List(ctx, metav1.ListOptions{
		FieldSelector: fieldSelector,
	})
	if err != nil {
		return nil, err
	}

	// Build expected apiVersion for matching
	expectedAPIVersion := version
	if group != "" {
		expectedAPIVersion = group + "/" + version
	}

	// Filter by apiVersion match and convert to maps
	var result []map[string]interface{}
	for _, event := range events.Items {
		// Check if the involvedObject's apiVersion matches the CRD's group/version
		if event.InvolvedObject.APIVersion != expectedAPIVersion {
			continue
		}

		eventMap := map[string]interface{}{
			"metadata": map[string]interface{}{
				"name":              event.Name,
				"namespace":         event.Namespace,
				"uid":               string(event.UID),
				"creationTimestamp": event.CreationTimestamp.Format("2006-01-02T15:04:05Z"),
			},
			"type":           event.Type,
			"reason":         event.Reason,
			"message":        event.Message,
			"count":          event.Count,
			"firstTimestamp": event.FirstTimestamp.Format("2006-01-02T15:04:05Z"),
			"lastTimestamp":  event.LastTimestamp.Format("2006-01-02T15:04:05Z"),
			"involvedObject": map[string]interface{}{
				"kind":       event.InvolvedObject.Kind,
				"name":       event.InvolvedObject.Name,
				"namespace":  event.InvolvedObject.Namespace,
				"uid":        string(event.InvolvedObject.UID),
				"apiVersion": event.InvolvedObject.APIVersion,
			},
		}
		result = append(result, eventMap)
	}

	if result == nil {
		result = []map[string]interface{}{}
	}

	return result, nil
}

// --- Port Forwarding Support ---

// GetRestConfigForContext returns the REST config for a specific context
