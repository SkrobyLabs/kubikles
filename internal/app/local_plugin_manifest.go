package app

import (
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	strictjson "sigs.k8s.io/json"

	"kubikles/internal/pluginlink"
	"kubikles/internal/pluginwasm"
	"kubikles/pkg/issuedetector"
)

const (
	maxLocalPluginBytes  = pluginlink.MaxBytes
	localLabelPermission = "workload.labels"
	localRunPermission   = "wasm.execute"
)

var (
	localPluginID   = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9-]{0,63}$`)
	editorLanguages = []string{"plaintext", "json", "yaml", "xml", "sql", "shell", "markdown", "javascript", "go"}
)

// LocalPluginInfo contains only display metadata and supported renderer inputs.
// The host owns the file name, identity namespace and reviewed file revision.
type LocalPluginInfo struct {
	ID              string                `json:"id"`
	Kind            string                `json:"kind"`
	File            string                `json:"file"`
	Revision        string                `json:"revision"`
	Git             *LocalPluginGitSource `json:"git,omitempty"`
	Download        *pluginlink.Source    `json:"download,omitempty"`
	SourceFile      string                `json:"sourceFile,omitempty"`
	Version         string                `json:"version,omitempty"`
	Retained        bool                  `json:"retained,omitempty"`
	PreviousVersion string                `json:"previousVersion,omitempty"`
	Pinned          bool                  `json:"pinned,omitempty"`
	Languages       []string              `json:"languages,omitempty"`
	Resource        string                `json:"resource,omitempty"`
	Field           string                `json:"field,omitempty"`
	Severity        string                `json:"severity,omitempty"`
	Message         string                `json:"message,omitempty"`
	SuggestedFix    string                `json:"suggestedFix,omitempty"`
}

type localPlugin struct {
	status PluginStatus
	rule   issuedetector.Rule
}

type localJSONManifest struct {
	ID          string `json:"id"`
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
	API         struct {
		Min int `json:"min"`
		Max int `json:"max"`
	} `json:"api"`
	Contribution struct {
		Kind        string   `json:"kind"`
		Languages   []string `json:"languages"`
		Permissions []string `json:"permissions"`
	} `json:"contribution"`
}

func parseJSONManifest(data []byte, executable bool) (localJSONManifest, error) {
	var m localJSONManifest
	if !utf8.Valid(data) {
		return m, errors.New("the manifest must be UTF-8")
	}
	problems, err := strictjson.UnmarshalStrict(data, &m)
	if err != nil {
		return m, fmt.Errorf("invalid JSON: %w", err)
	}
	if len(problems) > 0 {
		return m, problems[0]
	}
	if m.API.Min < 1 || m.API.Min > pluginAPIVersion || m.API.Max < pluginAPIVersion {
		return m, fmt.Errorf("incompatible plugin API range %d–%d, this host supports %d", m.API.Min, m.API.Max, pluginAPIVersion)
	}
	if m.ID != strings.ToLower(m.ID) {
		return m, errors.New("use lowercase letters in JSON plugin IDs")
	}
	c := m.Contribution
	if executable {
		if c.Kind != "wasm-tool" || c.Languages != nil || !slices.Equal(c.Permissions, []string{localRunPermission}) {
			return m, errors.New("the embedded manifest must declare a wasm-tool with only the wasm.execute permission")
		}
		return m, nil
	}
	if c.Kind != "text-editor" {
		return m, errors.New("local JSON plugins must declare a text-editor contribution")
	}
	if len(c.Languages) == 0 || c.Permissions == nil {
		return m, errors.New("provide at least one language and a permissions array")
	}
	for i, language := range c.Languages {
		if !slices.Contains(editorLanguages, language) || slices.Contains(c.Languages[:i], language) {
			return m, fmt.Errorf("unknown or repeated language %q", language)
		}
	}
	for i, key := range c.Permissions {
		if (key != "storage.draft" && key != "clipboard.write") || slices.Contains(c.Permissions[:i], key) {
			return m, fmt.Errorf("unknown or repeated editor permission %q", key)
		}
	}
	return m, nil
}

func localPluginTitle(id string) string {
	parts := strings.Split(id, "-")
	for i, word := range parts {
		if word != "" {
			parts[i] = strings.ToUpper(word[:1]) + word[1:]
		}
	}
	return strings.Join(parts, " ")
}

func validPluginText(value string, limit int) bool {
	return len(value) <= limit && strings.IndexFunc(value, func(r rune) bool {
		return unicode.IsControl(r) || unicode.Is(unicode.Cf, r)
	}) == -1
}

// Binary files from the webview use base64. Git and folder discovery already
// have the original bytes. Always fingerprint the actual installed file.
func localBridgeBytes(name, content string) ([]byte, error) {
	if localPluginExtension(name) != ".wasm" {
		return []byte(content), nil
	}
	if len(content) > base64.StdEncoding.EncodedLen(maxLocalPluginBytes) {
		return nil, errors.New("file exceeds 64 KiB")
	}
	data, err := base64.StdEncoding.Strict().DecodeString(content)
	if err != nil {
		return nil, errors.New("invalid WebAssembly file encoding")
	}
	return data, nil
}

// Decode content independently of acquisition. Only a real Wasm binary may
// declare an executable tool. Preview and discovery never instantiate it.
func parseLocalPlugin(ext string, data []byte) (localPlugin, error) {
	var p localPlugin
	ext = strings.ToLower(ext)
	if len(data) == 0 || len(data) > maxLocalPluginBytes {
		return p, errors.New("choose a nonempty file up to 64 KiB")
	}
	if ext != ".wasm" && !utf8.Valid(data) {
		return p, errors.New("text plugins must use UTF-8")
	}
	info := &LocalPluginInfo{Revision: fmt.Sprintf("%x", sha256.Sum256(data))}
	status := PluginStatus{APIVersion: pluginAPIVersion, Live: true, Local: info, Permissions: map[string]bool{}}
	var rule issuedetector.LabelRule
	switch ext {
	case ".json", ".wasm":
		manifest := data
		if ext == ".wasm" {
			var err error
			manifest, err = pluginwasm.Manifest(data)
			if err != nil {
				return p, err
			}
		}
		m, err := parseJSONManifest(manifest, ext == ".wasm")
		if err != nil {
			return p, err
		}
		info.ID, info.Kind, info.Languages = m.ID, m.Contribution.Kind, m.Contribution.Languages
		status.Name, status.Description = strings.TrimSpace(m.Name), strings.TrimSpace(m.Description)
		if status.Description == "" && ext == ".wasm" {
			status.Description = "A WebAssembly text tool in Diagnostics."
		} else if status.Description == "" {
			status.Description = "A separate text editor in Diagnostics."
		}
		for _, key := range m.Contribution.Permissions {
			status.Permissions[key] = false
		}
	case ".yaml", ".yml":
		var err error
		rule, err = issuedetector.ParseLabelRule(data)
		if err != nil {
			return p, err
		}
		info.ID, info.Kind = rule.ID, "issue-rule"
		info.Resource, info.Field, info.Severity = rule.Check.Resource, rule.Check.Field, string(rule.Severity)
		info.Message, info.SuggestedFix = rule.Check.Message, rule.Check.SuggestedFix
		status.Name, status.Description = strings.TrimSpace(rule.Name), strings.TrimSpace(rule.Description)
		if status.Description == "" {
			status.Description = "Check workload labels in Issue Detector."
		}
		status.Permissions[localLabelPermission] = false
		ext = ".yaml"
	default:
		return p, errors.New("choose a JSON editor, YAML workload rule or WebAssembly tool")
	}
	if !localPluginID.MatchString(info.ID) {
		return p, errors.New("IDs must start with a letter and contain up to 64 letters, digits or hyphens")
	}
	id := strings.ToLower(info.ID)
	if status.Name == "" {
		status.Name = localPluginTitle(id)
	}
	if !validPluginText(status.Name, 96) || !validPluginText(status.Description, 512) {
		return p, errors.New("use a short, single-line name and description")
	}
	// A local page can never replace a built-in view or read its draft.
	status.ID = "local:" + id
	info.File = "local-" + id + ext
	if info.Kind == "issue-rule" {
		p.rule = rule.Rule(status.ID)
	}
	p.status = status
	return p, nil
}

func localPluginExtension(name string) string {
	return strings.ToLower(filepath.Ext(name))
}
