package ai

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/zalando/go-keyring"
)

var allVendors = []string{VendorAnthropic, VendorOpenAI, VendorGemini, VendorDeepSeek}

// isolateKeyStorage gives the test an empty in-memory keyring, an empty config
// directory and no API key environment variables.
func isolateKeyStorage(t *testing.T, keyringErr error) string {
	t.Helper()
	if keyringErr != nil {
		keyring.MockInitWithError(keyringErr)
	} else {
		keyring.MockInit()
	}
	dir := t.TempDir()
	orig := userConfigDir
	userConfigDir = func() (string, error) { return dir, nil }
	t.Cleanup(func() { userConfigDir = orig })
	for _, id := range allVendors {
		t.Setenv(apiKeyVendors[id].EnvVar, "")
	}
	return dir
}

func mustStatus(t *testing.T, vendor string) string {
	t.Helper()
	s, err := GetAPIKeyStatus(vendor)
	if err != nil {
		t.Fatalf("GetAPIKeyStatus(%q): %v", vendor, err)
	}
	return s
}

func TestAPIKey_VendorsAreIndependent(t *testing.T) {
	for _, storage := range []struct {
		name string
		err  error
	}{{"keyring", nil}, {"file fallback", errors.New("no keyring")}} {
		t.Run(storage.name, func(t *testing.T) {
			isolateKeyStorage(t, storage.err)
			for _, saved := range allVendors {
				if err := SaveAPIKey(saved, "  key-"+saved+"\n"); err != nil {
					t.Fatalf("SaveAPIKey(%q): %v", saved, err)
				}
				for _, other := range allVendors {
					want := APIKeyStatusNotSet
					if other == saved {
						want = APIKeyStatusConfigured
					}
					if got := mustStatus(t, other); got != want {
						t.Errorf("after saving %s: status(%s) = %q, want %q", saved, other, got, want)
					}
				}
				if got, _ := ResolveAPIKey(saved); got != "key-"+saved {
					t.Errorf("ResolveAPIKey(%q) = %q", saved, got)
				}
				// Change the key.
				if err := SaveAPIKey(saved, "new-"+saved); err != nil {
					t.Fatalf("SaveAPIKey(%q) again: %v", saved, err)
				}
				if got, _ := ResolveAPIKey(saved); got != "new-"+saved {
					t.Errorf("after change ResolveAPIKey(%q) = %q", saved, got)
				}
				if err := ClearAPIKey(saved); err != nil {
					t.Fatalf("ClearAPIKey(%q): %v", saved, err)
				}
				if got := mustStatus(t, saved); got != APIKeyStatusNotSet {
					t.Errorf("after clear status(%s) = %q", saved, got)
				}
			}
		})
	}
}

func TestAPIKey_EnvAffectsOnlyItsVendor(t *testing.T) {
	isolateKeyStorage(t, nil)
	t.Setenv("OPENAI_API_KEY", "sk-env")
	for _, id := range allVendors {
		want := APIKeyStatusNotSet
		if id == VendorOpenAI {
			want = APIKeyStatusEnv
		}
		if got := mustStatus(t, id); got != want {
			t.Errorf("status(%s) = %q, want %q", id, got, want)
		}
	}
	// Env takes priority over a stored key.
	if err := SaveAPIKey(VendorOpenAI, "sk-stored"); err != nil {
		t.Fatal(err)
	}
	if got, _ := ResolveAPIKey(VendorOpenAI); got != "sk-env" {
		t.Errorf("ResolveAPIKey(openai) = %q, want env value", got)
	}
}

func TestAPIKey_EnvVarNames(t *testing.T) {
	want := map[string]string{
		VendorAnthropic: "ANTHROPIC_API_KEY",
		VendorOpenAI:    "OPENAI_API_KEY",
		VendorGemini:    "GEMINI_API_KEY",
		VendorDeepSeek:  "DEEPSEEK_API_KEY",
	}
	for id, env := range want {
		isolateKeyStorage(t, nil)
		t.Setenv(env, "from-env")
		if got := mustStatus(t, id); got != APIKeyStatusEnv {
			t.Errorf("%s: status = %q with %s set", id, got, env)
		}
		t.Setenv(env, "")
	}
}

// Keys stored by versions before multi-vendor support must keep working.
func TestAPIKey_LegacyAnthropicStorage(t *testing.T) {
	t.Run("keyring entry", func(t *testing.T) {
		isolateKeyStorage(t, nil)
		if err := keyring.Set("kubikles", "anthropic-api-key", "sk-legacy"); err != nil {
			t.Fatal(err)
		}
		if got := resolveAnthropicAPIKey(); got != "sk-legacy" {
			t.Errorf("resolveAnthropicAPIKey() = %q", got)
		}
		if got := GetAnthropicAPIKeyStatus(); got != APIKeyStatusConfigured {
			t.Errorf("status = %q", got)
		}
	})
	t.Run("fallback file", func(t *testing.T) {
		dir := isolateKeyStorage(t, nil)
		path := filepath.Join(dir, "kubikles", "anthropic_key")
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("sk-legacy-file\n"), 0600); err != nil {
			t.Fatal(err)
		}
		if got := resolveAnthropicAPIKey(); got != "sk-legacy-file" {
			t.Errorf("resolveAnthropicAPIKey() = %q", got)
		}
		if got := GetAnthropicAPIKeyStatus(); got != APIKeyStatusConfigured {
			t.Errorf("status = %q", got)
		}
	})
}

func TestAPIKey_FallbackFileMode(t *testing.T) {
	dir := isolateKeyStorage(t, errors.New("no keyring"))
	if err := SaveAPIKey(VendorGemini, "g-key"); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(dir, "kubikles", "gemini_key"))
	if err != nil {
		t.Fatal(err)
	}
	if perm := info.Mode().Perm(); perm != 0600 {
		t.Errorf("fallback file mode = %o, want 600", perm)
	}
}

func TestAPIKey_UnknownVendorAndEmptyKey(t *testing.T) {
	isolateKeyStorage(t, nil)
	if _, err := GetAPIKeyStatus("nope"); err == nil {
		t.Error("expected error for unknown vendor status")
	}
	if err := SaveAPIKey("nope", "k"); err == nil {
		t.Error("expected error for unknown vendor save")
	}
	if err := ClearAPIKey("nope"); err == nil {
		t.Error("expected error for unknown vendor clear")
	}
	if _, err := ResolveAPIKey("nope"); err == nil {
		t.Error("expected error for unknown vendor resolve")
	}
	if err := SaveAPIKey(VendorOpenAI, "   "); err == nil {
		t.Error("expected error for empty key")
	}
}
