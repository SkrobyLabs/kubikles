package ai

import (
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"

	"github.com/zalando/go-keyring"
)

// API key status values returned by GetAPIKeyStatus.
const (
	APIKeyStatusEnv        = "env"
	APIKeyStatusConfigured = "configured"
	APIKeyStatusNotSet     = "not_set"
)

// Vendor IDs for API key storage.
const (
	VendorAnthropic = "anthropic"
	VendorOpenAI    = "openai"
	VendorGemini    = "gemini"
	VendorDeepSeek  = "deepseek"
)

const keyringService = "kubikles"

// apiKeyVendor describes where one vendor's API key is looked up and stored.
type apiKeyVendor struct {
	EnvVar     string // environment variable checked first
	KeyringKey string // OS keyring entry under keyringService
	FileName   string // 0600 fallback file under <UserConfigDir>/kubikles/
}

// apiKeyVendors maps vendor IDs to their storage locations. The Anthropic
// keyring entry and file name predate multi-vendor support and must not change,
// so keys stored by earlier versions keep working.
var apiKeyVendors = map[string]apiKeyVendor{
	VendorAnthropic: {EnvVar: "ANTHROPIC_API_KEY", KeyringKey: "anthropic-api-key", FileName: "anthropic_key"},
	VendorOpenAI:    {EnvVar: "OPENAI_API_KEY", KeyringKey: "openai-api-key", FileName: "openai_key"},
	VendorGemini:    {EnvVar: "GEMINI_API_KEY", KeyringKey: "gemini-api-key", FileName: "gemini_key"},
	VendorDeepSeek:  {EnvVar: "DEEPSEEK_API_KEY", KeyringKey: "deepseek-api-key", FileName: "deepseek_key"},
}

// userConfigDir is swapped in tests.
var userConfigDir = os.UserConfigDir

func lookupVendor(vendor string) (apiKeyVendor, error) {
	v, ok := apiKeyVendors[vendor]
	if !ok {
		return apiKeyVendor{}, fmt.Errorf("unknown API key vendor %q", vendor)
	}
	return v, nil
}

// ResolveAPIKey returns the API key for a vendor, or "" when none is set.
// Priority: env var → OS keyring → file fallback.
func ResolveAPIKey(vendor string) (string, error) {
	v, err := lookupVendor(vendor)
	if err != nil {
		return "", err
	}
	if key := os.Getenv(v.EnvVar); key != "" {
		return key, nil
	}
	if key, err := keyring.Get(keyringService, v.KeyringKey); err == nil && key != "" {
		return key, nil
	}
	return readFallbackFile(v), nil
}

// SaveAPIKey stores a vendor's API key in the OS keyring.
// Falls back to a 0600 file if the keyring is unavailable.
func SaveAPIKey(vendor, key string) error {
	v, err := lookupVendor(vendor)
	if err != nil {
		return err
	}
	trimmed := strings.TrimSpace(key)
	if trimmed == "" {
		return errors.New("API key is empty")
	}
	if err := keyring.Set(keyringService, v.KeyringKey, trimmed); err != nil {
		log.Printf("[AI] OS keyring unavailable for %s key, falling back to file: %v", vendor, err)
		return saveFallbackFile(v, trimmed)
	}
	// A key saved to the keyring supersedes any older file copy.
	removeFallbackFile(v)
	return nil
}

// ClearAPIKey removes a vendor's API key from the keyring and the fallback file.
func ClearAPIKey(vendor string) error {
	v, err := lookupVendor(vendor)
	if err != nil {
		return err
	}
	if err := keyring.Delete(keyringService, v.KeyringKey); err != nil && err != keyring.ErrNotFound {
		log.Printf("[AI] Failed to delete %s key from keyring: %v", vendor, err)
	}
	removeFallbackFile(v)
	return nil
}

// GetAPIKeyStatus returns "env", "configured", or "not_set" for a vendor.
func GetAPIKeyStatus(vendor string) (string, error) {
	v, err := lookupVendor(vendor)
	if err != nil {
		return "", err
	}
	if os.Getenv(v.EnvVar) != "" {
		return APIKeyStatusEnv, nil
	}
	if key, err := keyring.Get(keyringService, v.KeyringKey); err == nil && key != "" {
		return APIKeyStatusConfigured, nil
	}
	if readFallbackFile(v) != "" {
		return APIKeyStatusConfigured, nil
	}
	return APIKeyStatusNotSet, nil
}

// resolveAnthropicAPIKey returns the Anthropic API key.
func resolveAnthropicAPIKey() string {
	key, _ := ResolveAPIKey(VendorAnthropic)
	return key
}

// GetAnthropicAPIKeyStatus returns "env", "configured", or "not_set".
func GetAnthropicAPIKeyStatus() string {
	status, _ := GetAPIKeyStatus(VendorAnthropic)
	return status
}

// --- file fallback (used when OS keyring is unavailable) ---

func fallbackFilePath(v apiKeyVendor) (string, error) {
	configDir, err := userConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(configDir, "kubikles", v.FileName), nil
}

func readFallbackFile(v apiKeyVendor) string {
	path, err := fallbackFilePath(v)
	if err != nil {
		return ""
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func saveFallbackFile(v apiKeyVendor, key string) error {
	path, err := fallbackFilePath(v)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	if err := os.WriteFile(path, []byte(key), 0600); err != nil {
		return err
	}
	// WriteFile keeps the mode of an existing file; enforce 0600.
	return os.Chmod(path, 0600)
}

func removeFallbackFile(v apiKeyVendor) {
	if path, err := fallbackFilePath(v); err == nil {
		os.Remove(path)
	}
}
