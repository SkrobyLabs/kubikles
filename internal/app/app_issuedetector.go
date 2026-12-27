package app

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"sync"

	"kubikles/pkg/issuedetector"
)

type issueDetectorSession struct {
	ctx     context.Context
	cancel  context.CancelFunc
	dir     string
	engine  func() *issuedetector.ScanEngine
	ruleSet string
}

var issueDetectorPlugin = bundledPlugin{
	id: "issue-detector", name: "Issue Detector",
	description: "Scan the cluster with built-in and local YAML rules.",
	switchLive: func(a *App, enabled bool) string {
		if !enabled {
			if a.issueDetector != nil {
				a.issueDetector.cancel()
				a.issueDetector = nil
			}
			return ""
		}
		config, err := os.UserConfigDir()
		if err != nil {
			return "Cannot locate the issue rules directory."
		}
		a.startIssueDetector(filepath.Join(config, "kubikles", "rules"), "", nil)
		return ""
	},
}

// Replace the session on a change in authorized rules. An in-flight scan
// cannot publish results for a rule after its permission has been revoked.
func (a *App) startIssueDetector(dir, ruleSet string, rules []issuedetector.Rule) {
	if a.issueDetector != nil {
		a.issueDetector.cancel()
	}
	ctx, cancel := context.WithCancel(a.ctx)
	a.issueDetector = &issueDetectorSession{
		ctx: ctx, cancel: cancel, dir: dir, ruleSet: ruleSet,
		// Read user rules on first use, outside the plugin host lock.
		engine: sync.OnceValue(func() *issuedetector.ScanEngine {
			return issuedetector.NewScanEngine(dir, func(p issuedetector.ScanProgress) {
				if ctx.Err() == nil {
					a.emitEvent("issuedetector:progress", p)
				}
			}, rules...)
		}),
	}
}

func (a *App) currentIssueDetector() *issueDetectorSession {
	if a.plugins == nil {
		return nil
	}
	a.plugins.mu.Lock()
	defer a.plugins.mu.Unlock()
	return a.issueDetector
}

// RunIssueScan runs the issue detector scan against the current cluster.
func (a *App) RunIssueScan(namespaces []string, categories []string, disabledRules []string, clusterWide bool) (*issuedetector.ScanResult, error) {
	session := a.currentIssueDetector()
	if session == nil {
		return nil, fmt.Errorf("Issue Detector plugin is disabled")
	}
	if a.k8sClient == nil {
		return nil, fmt.Errorf("no Kubernetes client available")
	}

	cats := make([]issuedetector.Category, len(categories))
	for i, c := range categories {
		cats[i] = issuedetector.Category(c)
	}

	req := issuedetector.ScanRequest{
		Namespaces:    namespaces,
		Categories:    cats,
		DisabledRules: disabledRules,
		ClusterWide:   clusterWide,
	}

	result, err := session.engine().RunScan(session.ctx, a.k8sClient, req)
	if session.ctx.Err() != nil {
		return nil, session.ctx.Err()
	}
	return result, err
}

// ListIssueRules returns all loaded issue detection rules.
func (a *App) ListIssueRules() []issuedetector.RuleInfo {
	session := a.currentIssueDetector()
	if session == nil {
		return []issuedetector.RuleInfo{}
	}
	return session.engine().ListRules()
}

// ReloadIssueRules reloads user YAML rules from disk.
func (a *App) ReloadIssueRules() []issuedetector.RuleInfo {
	session := a.currentIssueDetector()
	if session == nil {
		return []issuedetector.RuleInfo{}
	}
	return session.engine().ReloadUserRules()
}

// GetIssueRulesDir returns the path to the user rules directory.
func (a *App) GetIssueRulesDir() string {
	session := a.currentIssueDetector()
	if session == nil {
		return ""
	}
	return session.dir
}

// OpenIssueRulesDir opens the rules directory in the system file manager.
func (a *App) OpenIssueRulesDir() error {
	dir := a.GetIssueRulesDir()
	if dir == "" {
		return fmt.Errorf("rules directory not configured")
	}

	// Ensure the directory exists
	if err := os.MkdirAll(dir, 0755); err != nil {
		return fmt.Errorf("failed to create rules directory: %w", err)
	}

	return openConfigFolder(dir)
}

func openConfigFolder(dir string) error {
	var cmd *exec.Cmd
	switch goruntime.GOOS {
	case "darwin":
		cmd = exec.Command("open", dir)
	case "windows":
		cmd = exec.Command("explorer", dir)
	default:
		cmd = exec.Command("xdg-open", dir)
	}
	return cmd.Start()
}
