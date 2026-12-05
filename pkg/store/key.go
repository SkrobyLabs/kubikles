package store

import (
	"fmt"
	"strings"

	"kubikles/pkg/k8s"

	"k8s.io/apimachinery/pkg/runtime/schema"
)

// Key identifies one shard. Type uses the strings the watcher manager already
// uses ("pods", "crd:group/version/resource"). An empty Namespace means
// cluster wide.
type Key struct {
	Context   string
	Type      string
	Namespace string
}

func (k Key) String() string {
	return k.Context + "|" + k.Type + "|" + k.Namespace
}

// ClusterWide returns the key of the cluster-wide shard for the same type.
func (k Key) ClusterWide() Key {
	k.Namespace = ""
	return k
}

const crdPrefix = "crd:"

// CRDType builds the Type string for a custom resource.
func CRDType(group, version, resource string) string {
	return fmt.Sprintf("%s%s/%s/%s", crdPrefix, group, version, resource)
}

// IsCRDType reports whether t has the custom resource prefix. It does not
// validate the coordinates (see CheckCRDType).
func IsCRDType(t string) bool {
	return strings.HasPrefix(t, crdPrefix)
}

// CheckCRDType is the inverse of CRDType. It also validates the coordinates
// (see k8s.ValidateCustomResourceGVR), because they come from callers and go
// into API paths unescaped.
func CheckCRDType(t string) (schema.GroupVersionResource, error) {
	if !IsCRDType(t) {
		return schema.GroupVersionResource{}, fmt.Errorf("not a custom resource type: %q", t)
	}
	parts := strings.Split(strings.TrimPrefix(t, crdPrefix), "/")
	if len(parts) != 3 {
		return schema.GroupVersionResource{}, fmt.Errorf("invalid custom resource type %q: want crd:group/version/resource", t)
	}
	if err := k8s.ValidateCustomResourceGVR(parts[0], parts[1], parts[2]); err != nil {
		return schema.GroupVersionResource{}, fmt.Errorf("invalid custom resource type %q: %w", t, err)
	}
	return schema.GroupVersionResource{Group: parts[0], Version: parts[1], Resource: parts[2]}, nil
}

// ParseCRDType is CheckCRDType without the error text.
func ParseCRDType(t string) (schema.GroupVersionResource, bool) {
	gvr, err := CheckCRDType(t)
	return gvr, err == nil
}
