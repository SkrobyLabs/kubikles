//go:build !helm

package helm

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
	"time"
)

func TestBuildListArgs(t *testing.T) {
	statusArgs := []string{
		"--deployed", "--failed", "--pending", "--superseded", "--uninstalled", "--uninstalling",
	}
	tests := []struct {
		name          string
		contextName   string
		namespace     string
		filter        string
		allNamespaces bool
		want          []string
	}{
		{
			name:          "all namespaces with context",
			contextName:   "production",
			allNamespaces: true,
			want: slices.Concat(
				[]string{"list", "-A", "-o", "json"},
				statusArgs,
				[]string{"--kube-context", "production"},
			),
		},
		{
			name:      "single namespace",
			namespace: "default",
			want: slices.Concat(
				[]string{"list", "-o", "json"},
				statusArgs,
				[]string{"-n", "default"},
			),
		},
		{
			name:        "filtered release",
			contextName: "staging",
			namespace:   "apps",
			filter:      "^my-release$",
			want: slices.Concat(
				[]string{"list", "-o", "json"},
				statusArgs,
				[]string{"-f", "^my-release$", "-n", "apps", "--kube-context", "staging"},
			),
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := buildListArgs(tt.contextName, tt.namespace, tt.filter, tt.allNamespaces)
			if !slices.Equal(got, tt.want) {
				t.Fatalf("buildListArgs() = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestParseHelmTime(t *testing.T) {
	tests := []struct {
		input string
		want  time.Time
	}{
		{"2024-01-15 10:30:00.123456789 +0000 UTC", time.Date(2024, 1, 15, 10, 30, 0, 123456789, time.UTC)},
		{"2024-12-31 23:59:59.0 +0000 UTC", time.Date(2024, 12, 31, 23, 59, 59, 0, time.UTC)},
		{"", time.Time{}},
		{"garbage", time.Time{}},
	}
	for _, tt := range tests {
		got := parseHelmTime(tt.input)
		if !got.Equal(tt.want) {
			t.Errorf("parseHelmTime(%q) = %v, want %v", tt.input, got, tt.want)
		}
	}
}

func TestSplitChartNameVersion(t *testing.T) {
	tests := []struct {
		input       string
		wantName    string
		wantVersion string
	}{
		{"nginx-1.2.3", "nginx", "1.2.3"},
		{"my-app-chart-0.1.0", "my-app-chart", "0.1.0"},
		{"simple", "simple", ""},
		{"traefik-26.1.0", "traefik", "26.1.0"},
		{"kube-prometheus-stack-58.2.1", "kube-prometheus-stack", "58.2.1"},
		{"", "", ""},
	}
	for _, tt := range tests {
		name, version := splitChartNameVersion(tt.input)
		if name != tt.wantName || version != tt.wantVersion {
			t.Errorf("splitChartNameVersion(%q) = (%q, %q), want (%q, %q)",
				tt.input, name, version, tt.wantName, tt.wantVersion)
		}
	}
}

func TestCliReleaseToRelease(t *testing.T) {
	cli := cliRelease{
		Name:       "my-release",
		Namespace:  "default",
		Revision:   "3",
		Updated:    "2024-06-15 14:30:00.0 +0000 UTC",
		Status:     "deployed",
		Chart:      "nginx-1.2.3",
		AppVersion: "1.25.0",
	}

	r := cli.toRelease()

	if r.Name != "my-release" {
		t.Errorf("Name = %q, want %q", r.Name, "my-release")
	}
	if r.Revision != 3 {
		t.Errorf("Revision = %d, want 3", r.Revision)
	}
	if r.Chart != "nginx" {
		t.Errorf("Chart = %q, want %q", r.Chart, "nginx")
	}
	if r.ChartVersion != "1.2.3" {
		t.Errorf("ChartVersion = %q, want %q", r.ChartVersion, "1.2.3")
	}
	if r.Status != "deployed" {
		t.Errorf("Status = %q, want %q", r.Status, "deployed")
	}
}

func TestStructuredDryRun(t *testing.T) {
	result, err := parseDryRun("current", []byte(`{"manifest":"new","hooks":[{"manifest":"job"}],"info":{"notes":"done"}}`))
	if err != nil || result.CurrentManifest != "current" || result.ProposedManifest != "new\n---\njob" || result.Notes != "done" {
		t.Fatalf("unexpected result %#v, %v", result, err)
	}
	for _, payload := range []string{"bad", `{"info":{}}`} {
		if _, err := parseDryRun("", []byte(payload)); err == nil {
			t.Fatal("unstructured output was interpreted as a complete removal")
		}
	}
}

func TestGetRevisionPinsEveryArtifact(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a POSIX test stub")
	}
	script := filepath.Join(t.TempDir(), "helm")
	err := os.WriteFile(script, []byte(`#!/bin/sh
case "$*" in
    "get "*" orders --revision 4 -n retail --kube-context stage"*) ;;
    *) exit 1 ;;
esac
case "$2" in
    manifest) echo recorded ;;
    hooks) echo migration ;;
    notes) exit 1 ;;
    values) echo '{"replicas":4}' ;;
esac
`), 0700)
	if err != nil {
		t.Fatal(err)
	}
	client := &Client{helmPath: script}
	record, err := client.GetRevision("stage", "retail", "orders", 4)
	if err != nil {
		t.Fatal(err)
	}
	if record.Revision != 4 || record.Manifest != "recorded\n" || record.Hooks != "migration\n" ||
		record.Values["replicas"] != float64(4) || record.ComputedValues["replicas"] != float64(4) ||
		!slices.Equal(record.Unavailable, []string{"notes"}) {
		t.Fatalf("wrong artifacts %#v", record)
	}
}
