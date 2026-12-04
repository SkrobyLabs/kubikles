package rows

import (
	"bytes"
	"encoding/json"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"kubikles/pkg/store"
)

func init() { MustRegister(crdefinitionsSpec()) }

// CRDefinitionsType is the view type of the CustomResourceDefinition list.
const CRDefinitionsType = "crds"

func crdObj(r *Row) *unstructured.Unstructured {
	u, _ := r.E.Obj.(*unstructured.Unstructured)
	return u
}

// crdString is `spec.<path> || ”`.
func crdString(r *Row, path ...string) string {
	if u := crdObj(r); u != nil {
		s, _, _ := unstructured.NestedString(u.Object, append([]string{"spec"}, path...)...)
		return s
	}
	return ""
}

type crdVersion struct {
	name                        string
	served, storage, deprecated bool
}

func crdVersions(r *Row) []crdVersion {
	u := crdObj(r)
	if u == nil {
		return nil
	}
	raw, _, _ := unstructured.NestedSlice(u.Object, "spec", "versions")
	out := make([]crdVersion, 0, len(raw))
	for _, v := range raw {
		m, ok := v.(map[string]interface{})
		if !ok {
			continue
		}
		var cv crdVersion
		cv.name, _ = m["name"].(string)
		cv.served, _ = m["served"].(bool)
		cv.storage, _ = m["storage"].(bool)
		cv.deprecated, _ = m["deprecated"].(bool)
		out = append(out, cv)
	}
	return out
}

// crdStorageVersion is `versions.find(v => v.storage)?.name || '-'`.
func crdStorageVersion(r *Row) string {
	for _, v := range crdVersions(r) {
		if v.storage {
			if v.name == "" {
				return "-"
			}
			return v.name
		}
	}
	return "-"
}

// crdVersionBadges lists the versions in the order the legacy cell draws them: the storage version
// first, then the served ones that are neither storage nor deprecated, then every served deprecated
// one (so a storage version that is also served and deprecated appears twice, as it does there).
// Each entry is [name, kind] with kind "storage", "deprecated" or "served" (the badge colour and title).
func crdVersionBadges(r *Row) string {
	vs := crdVersions(r)
	var ordered [][2]string
	kind := func(v crdVersion) string {
		switch {
		case v.storage:
			return "storage"
		case v.deprecated:
			return "deprecated"
		}
		return "served"
	}
	for _, v := range vs {
		if v.storage {
			ordered = append(ordered, [2]string{v.name, kind(v)})
			break
		}
	}
	for _, v := range vs {
		if v.served && !v.storage && !v.deprecated {
			ordered = append(ordered, [2]string{v.name, kind(v)})
		}
	}
	for _, v := range vs {
		if v.served && v.deprecated {
			ordered = append(ordered, [2]string{v.name, kind(v)})
		}
	}
	if len(ordered) == 0 {
		return ""
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(ordered)
	return strings.TrimSuffix(buf.String(), "\n")
}

func crdefinitionsSpec() *Spec {
	text := func(key string, f func(r *Row) string, filter FilterType) Column {
		return Column{Key: key, Kind: KindString, CellType: "string", FilterType: filter,
			Cell: func(r *Row) interface{} { return f(r) }}
	}
	return &Spec{
		Type:       CRDefinitionsType,
		StoreType:  store.CRDDefinitionType,
		Namespaced: false,
		// The kind, group, scope and versions are not in a Table; the store trims the definitions
		// to exactly these fields (version schemas are most of a definition).
		Needs:     store.ModeFull,
		FullPrune: []string{"spec"},
		Columns: []Column{
			text("resource", func(r *Row) string { return crdString(r, "names", "kind") }, FilterSelect),
			text("group", func(r *Row) string { return crdString(r, "group") }, FilterSelect),
			text("version", crdStorageVersion, FilterSelect),
			text("scope", func(r *Row) string { return crdString(r, "scope") }, FilterSelect),
			ageColumn(creationAge),
			// Display-only: the version badges of the Version column.
			text("versionBadges", crdVersionBadges, FilterNone),
		},
		Search: commonSearchFields(),
		Notes: "The list shows the definitions the store holds trimmed to kind, group, scope and the version flags (the version schemas are dropped), " +
			"and a definition is read live when opened. The versionBadges column exists only in view mode (hidden by default): it carries the badges of the Version column, " +
			"which sorts and filters by the storage version name. The list has no name column, as before; search matches the metadata fields (name, namespace, labels, annotations, uid).",
	}
}
