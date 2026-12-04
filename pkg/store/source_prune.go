package store

import (
	"context"
	"sync"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/watch"
)

// pruneSource wraps a full-object source over custom resources and drops every top-level field
// except apiVersion, kind, metadata and the named roots. A custom resource list that only shows
// a few printer columns then holds a fraction of the object in memory. The pruned objects are
// stored and served as ordinary unstructured objects; detail views fetch the full object on
// demand (GetResourceObject never answers from a pruned shard, see Manager.Lookup).
type pruneSource struct {
	inner Source
	keep  map[string]bool
}

func newPruneSource(inner Source, roots []string) Source {
	keep := map[string]bool{"apiVersion": true, "kind": true, "metadata": true}
	for _, r := range roots {
		keep[r] = true
	}
	return pruneSource{inner: inner, keep: keep}
}

func (s pruneSource) Mode() Mode { return s.inner.Mode() }

func (s pruneSource) prune(o runtime.Object) {
	u, ok := o.(*unstructured.Unstructured)
	if !ok {
		return
	}
	for k := range u.Object {
		if !s.keep[k] {
			delete(u.Object, k)
		}
	}
}

func (s pruneSource) List(ctx context.Context, opts ListOpts, onPage func(Page)) (string, error) {
	return s.inner.List(ctx, opts, func(p Page) {
		for _, it := range p.Items {
			s.prune(it)
		}
		onPage(p)
	})
}

func (s pruneSource) Watch(ctx context.Context, rv string) (watch.Interface, error) {
	w, err := s.inner.Watch(ctx, rv)
	if err != nil {
		return nil, err
	}
	return watch.Filter(w, func(ev watch.Event) (watch.Event, bool) {
		switch ev.Type {
		case watch.Added, watch.Modified, watch.Deleted:
			s.prune(ev.Object)
		}
		return ev, true
	}), nil
}

// scrubSecretSource wraps a full-object source over secrets and removes every value before the
// object reaches a shard: data keys stay (so the key count is available) and so does the length
// of each value (so the size column can be computed), but the bytes are zeros from one shared,
// never written page, and stringData is dropped. It is applied to every Full-mode secrets source,
// so a Table shard that falls back to full objects never holds secret values in memory. No
// reader serves a secrets shard's objects (Shard.peekable), so the zeros are seen only by row
// specs that read lengths.
type scrubSecretSource struct{ inner Source }

var (
	zeroPageOnce sync.Once
	zeroPage     []byte
)

// zeroValue is a zero-filled slice of n bytes that shares one backing array (allocated on first
// use), so scrubbing keeps every value's length without keeping its memory.
func zeroValue(n int) []byte {
	if n == 0 {
		return []byte{}
	}
	zeroPageOnce.Do(func() { zeroPage = make([]byte, 2<<20) })
	if n > len(zeroPage) {
		return make([]byte, n)
	}
	return zeroPage[:n:n]
}

func (s scrubSecretSource) Mode() Mode { return s.inner.Mode() }

func scrubSecret(o runtime.Object) {
	sec, ok := o.(*corev1.Secret)
	if !ok {
		return
	}
	for k, v := range sec.Data {
		sec.Data[k] = zeroValue(len(v))
	}
	sec.StringData = nil
}

func (s scrubSecretSource) List(ctx context.Context, opts ListOpts, onPage func(Page)) (string, error) {
	return s.inner.List(ctx, opts, func(p Page) {
		for _, it := range p.Items {
			scrubSecret(it)
		}
		onPage(p)
	})
}

func (s scrubSecretSource) Watch(ctx context.Context, rv string) (watch.Interface, error) {
	w, err := s.inner.Watch(ctx, rv)
	if err != nil {
		return nil, err
	}
	return watch.Filter(w, func(ev watch.Event) (watch.Event, bool) {
		switch ev.Type {
		case watch.Added, watch.Modified, watch.Deleted:
			scrubSecret(ev.Object)
		}
		return ev, true
	}), nil
}

// CRDDefinitionType is the store type of the CustomResourceDefinition objects themselves.
var CRDDefinitionType = CRDType("apiextensions.k8s.io", "v1", "customresourcedefinitions")

// IsCRDDefinitionType reports whether a store type lists CustomResourceDefinitions.
func IsCRDDefinitionType(typ string) bool { return typ == CRDDefinitionType }

// crdTrimSource wraps a full-object source over CustomResourceDefinitions and keeps what a
// definitions list reads: metadata, spec.group, spec.scope, spec.names.kind and, per version, its
// name, served, storage and deprecated flags. The version schemas (the bulk of a CRD, often
// hundreds of kilobytes each), conversion settings and status are dropped, so a cluster with
// hundreds of CRDs holds a few kilobytes per definition. Trimmed shards never answer object
// lookups (IsPruned), detail views fetch the definition live.
type crdTrimSource struct{ inner Source }

func (s crdTrimSource) Mode() Mode { return s.inner.Mode() }

func trimCRD(o runtime.Object) {
	u, ok := o.(*unstructured.Unstructured)
	if !ok {
		return
	}
	spec, _ := u.Object["spec"].(map[string]interface{})
	trimmed := map[string]interface{}{}
	if v, ok := spec["group"]; ok {
		trimmed["group"] = v
	}
	if v, ok := spec["scope"]; ok {
		trimmed["scope"] = v
	}
	if names, ok := spec["names"].(map[string]interface{}); ok {
		trimmed["names"] = map[string]interface{}{"kind": names["kind"]}
	}
	if versions, ok := spec["versions"].([]interface{}); ok {
		out := make([]interface{}, 0, len(versions))
		for _, v := range versions {
			vm, ok := v.(map[string]interface{})
			if !ok {
				continue
			}
			keep := map[string]interface{}{}
			for _, k := range []string{"name", "served", "storage", "deprecated"} {
				if x, ok := vm[k]; ok {
					keep[k] = x
				}
			}
			out = append(out, keep)
		}
		trimmed["versions"] = out
	}
	for k := range u.Object {
		switch k {
		case "apiVersion", "kind", "metadata":
		default:
			delete(u.Object, k)
		}
	}
	// A definition applied client-side carries its whole schema in this annotation.
	if meta, ok := u.Object["metadata"].(map[string]interface{}); ok {
		delete(meta, "managedFields")
		if ann, ok := meta["annotations"].(map[string]interface{}); ok {
			delete(ann, "kubectl.kubernetes.io/last-applied-configuration")
			if len(ann) == 0 {
				delete(meta, "annotations")
			}
		}
	}
	u.Object["spec"] = trimmed
}

func (s crdTrimSource) List(ctx context.Context, opts ListOpts, onPage func(Page)) (string, error) {
	return s.inner.List(ctx, opts, func(p Page) {
		for _, it := range p.Items {
			trimCRD(it)
		}
		onPage(p)
	})
}

func (s crdTrimSource) Watch(ctx context.Context, rv string) (watch.Interface, error) {
	w, err := s.inner.Watch(ctx, rv)
	if err != nil {
		return nil, err
	}
	return watch.Filter(w, func(ev watch.Event) (watch.Event, bool) {
		switch ev.Type {
		case watch.Added, watch.Modified, watch.Deleted:
			trimCRD(ev.Object)
		}
		return ev, true
	}), nil
}
