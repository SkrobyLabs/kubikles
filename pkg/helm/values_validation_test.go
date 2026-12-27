//go:build helm

package helm

import (
	"fmt"
	"strings"
	"testing"

	"helm.sh/helm/v3/pkg/chart/loader"
)

// Load actual chart files through the SDK. No cluster or repository is used.
func TestPreflightValidatesActiveChildSchemaWithoutParentSchema(t *testing.T) {
	files := []*loader.BufferedFile{
		{Name: "Chart.yaml", Data: []byte(`apiVersion: v2
name: app
version: 1.0.0
dependencies:
  - name: worker
    condition: worker.enabled
    version: 1.1.0
`)},
		{Name: "values.yaml", Data: []byte("worker:\n  enabled: true\n")},
		{Name: "charts/worker/Chart.yaml", Data: []byte("apiVersion: v2\nname: worker\nversion: 1.1.0\n")},
		{Name: "charts/worker/values.yaml", Data: []byte("replicas: 1\n")},
		{Name: "charts/worker/values.schema.json", Data: []byte(`{
            "type":"object", "properties":{"replicas":{"type":"integer","minimum":1}}, "required":["replicas"]
        }`)},
	}
	for _, tc := range []struct {
		name      string
		values    map[string]interface{}
		wantError bool
	}{
		{"defaults", nil, false},
		{"override", map[string]interface{}{"replicas": 4}, false},
		{"invalid", map[string]interface{}{"replicas": 0}, true},
		{"disabled", map[string]interface{}{"enabled": false, "replicas": 0}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			chart, err := loader.LoadFiles(files)
			if err != nil {
				t.Fatal(err)
			}
			vals := map[string]interface{}{}
			if tc.values != nil {
				vals["worker"] = tc.values
			}
			issues, err := validateChartValues(chart, vals)
			if err != nil {
				t.Fatal(err)
			}
			if (len(issues) > 0) != tc.wantError || (tc.wantError && !strings.Contains(fmt.Sprint(issues), "replicas")) {
				t.Fatal("unexpected schema results", issues)
			}
		})
	}
}
