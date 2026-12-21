package tools

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
)

func TestCommandCluster(t *testing.T) {
	t.Setenv("KUBECONFIG", "inherited")
	for binary, flag := range map[string]string{"kubectl": "--context", "helm": "--kube-context"} {
		cmd := exec.Command(binary, "get", "pods")
		if err := setCommandCluster(cmd, "selected", []string{"primary", "extra file"}); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(cmd.Args, []string{binary, flag + "=selected", "get", "pods"}) {
			t.Errorf("args: %v", cmd.Args)
		}
		want := "KUBECONFIG=primary" + string(filepath.ListSeparator) + "extra file"
		if !slices.Contains(cmd.Environ(), want) || os.Getenv("KUBECONFIG") != "inherited" {
			t.Errorf("wrong %s environment", binary)
		}
		for _, arg := range []string{flag + "=other", "--kubeconfig=other"} {
			if setCommandCluster(exec.Command(binary, "get", "pods", arg), "selected", nil) == nil {
				t.Errorf("accepted %s", arg)
			}
		}
	}
}
