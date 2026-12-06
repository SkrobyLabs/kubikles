package rows

import (
	"encoding/base64"
	"encoding/json"

	corev1 "k8s.io/api/core/v1"

	"kubikles/pkg/store"
)

func init() { MustRegister(secretsSpec()) }

// HelmReleaseSecretType marks the secrets Helm stores release state in.
const HelmReleaseSecretType = "helm.sh/release.v1"

// secretInfo reads a secret's type and number of data keys from whichever representation the
// shard holds: the server-printed Table cells (Type, Data) or a full object when the Table
// shard degraded (fake clientsets, aggregated APIs).
func secretInfo(r *Row) (typ string, dataKeys int) {
	if t, ok := r.TableCell("Type"); ok {
		typ, _ = t.(string)
		if d, ok := r.TableCell("Data"); ok {
			dataKeys = intCell(d)
		}
		return typ, dataKeys
	}
	if s, ok := r.E.Obj.(*corev1.Secret); ok {
		return string(s.Type), len(s.Data)
	}
	return "", 0
}

func intCell(v interface{}) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int64:
		return int(n)
	case int:
		return n
	case int32:
		return int(n)
	case json.Number:
		i, _ := n.Int64()
		return int(i)
	}
	return 0
}

// secretEncodedSize is the sum of the lengths of the base64 strings the API serves for the data
// values, which is what the legacy Size column adds up (`v?.length`). It needs the full object: a
// Table or metadata shard carries no data, and then there is no size (ok false), never a wrong 0,
// until the shard has been raised to full objects (see NeedsFor). Only the number leaves the
// backend, never a value.
func secretEncodedSize(r *Row) (n int, ok bool) {
	s, isSecret := r.E.Obj.(*corev1.Secret)
	if !isSecret {
		return 0, false
	}
	for _, v := range s.Data {
		n += base64.StdEncoding.EncodedLen(len(v))
	}
	return n, true
}

// secretNeedsData says whether a view reads the size column (projected, sorted or filtered by it,
// or projecting every column), the only column that needs the secret data.
func secretNeedsData(vs ViewSpec) store.Mode {
	reads := vs.Sort.Key == "size" || len(vs.Columns) == 0
	for _, c := range vs.Columns {
		reads = reads || c == "size"
	}
	for _, f := range vs.ColumnFilters {
		reads = reads || f.Col == "size"
	}
	if reads {
		return store.ModeFull
	}
	return store.ModeTable
}

func secretsSpec() *Spec {
	return &Spec{
		Type:       "secrets",
		Namespaced: true,
		// Table mode: the list never sees secret data, only its type and key count.
		Needs: store.ModeTable,
		// The size column is the one thing a Table shard cannot answer; a view that reads it holds
		// the full objects (the secret values stay in the shard, only the sum is projected).
		NeedsFor: secretNeedsData,
		Columns: []Column{
			nameColumn(),
			namespaceColumn(),
			{Key: "type", Kind: KindString, CellType: "string | null", FilterType: FilterSelect,
				Cell: func(r *Row) interface{} {
					t, _ := secretInfo(r)
					return stringOrNil(t)
				}},
			ageColumn(creationAge),
			// The legacy keys column joined key names, which list items never carried (it
			// only had values on objects that arrived through a watch event). The view shows the
			// count; key names need the object.
			{Key: "keys", Kind: KindNumber, CellType: "number", FilterType: FilterNone,
				Cell: func(r *Row) interface{} {
					_, n := secretInfo(r)
					return numberCell(n)
				}},
			// The legacy size sums the lengths of the base64 data values; it has no filterType, so
			// it is a select column whose numeric values offer nothing to list.
			{Key: "size", Kind: KindNumber, CellType: "number | null", FilterType: FilterSelect,
				Cell: func(r *Row) interface{} {
					if n, ok := secretEncodedSize(r); ok {
						return numberCell(n)
					}
					return nil
				}},
		},
		Search: append(commonSearchFields(),
			SearchField{Name: "type", Aliases: []string{"secrettype"}, Extract: func(r *Row) string {
				if t, _ := secretInfo(r); t != "" {
					return t
				}
				return "Opaque"
			}},
			SearchField{Name: "keycount", Aliases: []string{"count", "datakeys"}, Extract: func(r *Row) string {
				_, n := secretInfo(r)
				return itoa(n)
			}},
		),
		Presets: []Preset{{Name: "helm", Hide: func(r *Row) bool {
			t, _ := secretInfo(r)
			return t == HelmReleaseSecretType
		}}},
		Notes: "Intentional difference from the legacy list: keys is the number of data keys instead of the joined key names; " +
			"key names are shown after fetching the object on demand. The size column is the sum of the base64 lengths of the " +
			"data values, computed in Go (the view sends the number, never a value). It needs the data, so a view that projects, " +
			"sorts or filters by size holds full objects (NeedsFor) while the default view stays on the Table shard, " +
			"where the size cell is empty (null) until the shard has been raised to full objects, never a wrong number; a shard raised to full stays full " +
			"until it is released (memory only, the values stay scrubbed to their lengths).",
	}
}
