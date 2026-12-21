package ai

import (
	"context"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"kubikles/pkg/k8s"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/bedrock"
	"github.com/anthropics/anthropic-sdk-go/option"
	"github.com/aws/aws-sdk-go-v2/aws"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
)

// AnthropicBedrockProvider implements Provider with Claude models on Amazon Bedrock. It runs the
// same tool loop as AnthropicAPIProvider and differs only in client setup: requests go to the
// Bedrock runtime endpoint of the configured region, signed with credentials from the standard
// AWS credential chain. Kubikles stores no AWS secrets.
type AnthropicBedrockProvider struct {
	k8sClient *k8s.Client
	// baseURL overrides the Bedrock runtime endpoint (tests only).
	baseURL string
	// controlBaseURL overrides the Bedrock control-plane endpoint used to list
	// inference profiles (tests only).
	controlBaseURL string
}

// NewAnthropicBedrockProvider creates a new Claude on Amazon Bedrock provider.
func NewAnthropicBedrockProvider(k8sClient *k8s.Client) *AnthropicBedrockProvider {
	return &AnthropicBedrockProvider{k8sClient: k8sClient}
}

// BedrockSettings holds the user's Amazon Bedrock settings (ai.bedrock.region, ai.bedrock.profile).
type BedrockSettings struct {
	Region  string
	Profile string // optional AWS shared config profile; empty uses the default chain
}

var (
	bedrockSettingsMu sync.RWMutex
	bedrockSettings   BedrockSettings
)

// SetBedrockSettings stores the Amazon Bedrock settings used by AnthropicBedrockProvider.
func SetBedrockSettings(s BedrockSettings) {
	s.Region = strings.TrimSpace(s.Region)
	s.Profile = strings.TrimSpace(s.Profile)
	bedrockSettingsMu.Lock()
	bedrockSettings = s
	bedrockSettingsMu.Unlock()
}

// GetBedrockSettings returns the current Amazon Bedrock settings.
func GetBedrockSettings() BedrockSettings {
	bedrockSettingsMu.RLock()
	defer bedrockSettingsMu.RUnlock()
	return bedrockSettings
}

func (p *AnthropicBedrockProvider) Name() string {
	return "Claude on Amazon Bedrock"
}

func (p *AnthropicBedrockProvider) IsAvailable() (bool, string) {
	s := GetBedrockSettings()
	if s.Region == "" {
		return false, "AWS region not set. Set the Bedrock region in Settings → AI → Amazon Bedrock."
	}
	if _, err := bedrockAWSConfig(context.Background(), s); err != nil {
		return false, err.Error()
	}
	// The SDK's Bedrock transport prefers AWS_BEARER_TOKEN_BEDROCK over any profile or chain
	// credentials, so say so rather than naming a profile that will not be used.
	if os.Getenv("AWS_BEARER_TOKEN_BEDROCK") != "" {
		return true, fmt.Sprintf("Bedrock API key from AWS_BEARER_TOKEN_BEDROCK (takes precedence over any AWS profile), region %s", s.Region)
	}
	if s.Profile != "" {
		return true, fmt.Sprintf("AWS credentials from profile %q, region %s", s.Profile, s.Region)
	}
	return true, fmt.Sprintf("AWS credentials from the default credential chain, region %s", s.Region)
}

// SupportsSession returns false — the Bedrock Messages API is stateless.
func (p *AnthropicBedrockProvider) SupportsSession() bool {
	return false
}

// Capabilities returns the provider's capabilities.
func (p *AnthropicBedrockProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		SupportsStreaming: true,
		SupportsSessions:  false,
		SupportedTools:    nil,
		MaxContextLength:  200000,
	}
}

// StartSession is not supported by the Bedrock provider.
func (p *AnthropicBedrockProvider) StartSession(_, _, _, _ string, _, _ []string, _ func(StreamEvent)) (Session, error) {
	return nil, fmt.Errorf("amazon Bedrock does not support persistent sessions")
}

// SendMessage implements the Provider interface with the shared Anthropic tool-use loop.
func (p *AnthropicBedrockProvider) SendMessage(ctx context.Context, req Request, onChunk func(StreamEvent)) error {
	s := GetBedrockSettings()
	if s.Region == "" {
		return fmt.Errorf("AWS region not set for Amazon Bedrock")
	}
	cfg, err := bedrockAWSConfig(ctx, s)
	if err != nil {
		return err
	}
	opts := []option.RequestOption{bedrock.WithConfig(cfg)}
	if p.baseURL != "" {
		opts = append(opts, option.WithBaseURL(p.baseURL))
	}
	client := anthropic.NewClient(opts...)
	return runAnthropicToolLoop(ctx, client, p.k8sClient, req, mapBedrockModel(req.Model, s.Region), "bedrock", onChunk)
}

// bedrockModelIDs maps the stable model aliases to Bedrock base model IDs.
var bedrockModelIDs = map[string]string{
	"sonnet": "anthropic.claude-sonnet-5",
	"opus":   "anthropic.claude-opus-4-8",
	"haiku":  "anthropic.claude-haiku-4-5-20251001-v1:0",
}

// mapBedrockModel maps a model name to the Bedrock ID to invoke in region.
//
// Aliases (sonnet/opus/haiku) and Anthropic model IDs ("claude-…") map to the cross-region
// inference profile for the region's geography, e.g. "us.anthropic.claude-sonnet-5" in us-east-1.
// Names that already look like Bedrock IDs (contain a dot, e.g. "anthropic.claude-…",
// "eu.anthropic.claude-…") or ARNs (application inference profiles, provisioned throughput) pass
// through unchanged.
func mapBedrockModel(name, region string) anthropic.Model {
	if strings.HasPrefix(name, "arn:") || strings.Contains(name, ".") {
		return anthropic.Model(name)
	}
	base, ok := bedrockModelIDs[name]
	if !ok {
		base = "anthropic." + name
	}
	return anthropic.Model(bedrockGeoPrefix(region) + "." + base)
}

// bedrockGeoPrefix returns the cross-region inference profile prefix for an AWS region.
// Regions outside the US, EU and Asia Pacific geographies use the global profile.
func bedrockGeoPrefix(region string) string {
	switch {
	case strings.HasPrefix(region, "us-gov-"):
		return "us-gov"
	case strings.HasPrefix(region, "us-"):
		return "us"
	case strings.HasPrefix(region, "eu-"):
		return "eu"
	case strings.HasPrefix(region, "ap-"):
		return "apac"
	default:
		return "global"
	}
}

// bedrockCredentialRecheck bounds how long a credential lookup result is reused, so
// IsAvailable (called on every model-list refresh) does not walk the AWS credential chain
// (which may include slow SSO or instance-metadata lookups) on every call, while still noticing
// expired or newly added credentials.
const bedrockCredentialRecheck = 30 * time.Second

// bedrockCredentialTimeout bounds one credential lookup.
const bedrockCredentialTimeout = 10 * time.Second

var bedrockCache struct {
	mu        sync.Mutex
	settings  BedrockSettings
	bearerSet bool
	cfg       aws.Config
	err       error
	checkedAt time.Time
}

// bedrockAWSConfig loads the AWS config for the settings and checks that credentials resolve.
// The result is cached for bedrockCredentialRecheck per settings.
func bedrockAWSConfig(ctx context.Context, s BedrockSettings) (aws.Config, error) {
	bearerSet := os.Getenv("AWS_BEARER_TOKEN_BEDROCK") != ""

	bedrockCache.mu.Lock()
	defer bedrockCache.mu.Unlock()
	c := &bedrockCache
	if !c.checkedAt.IsZero() && c.settings == s && c.bearerSet == bearerSet && time.Since(c.checkedAt) < bedrockCredentialRecheck {
		return c.cfg, c.err
	}

	cfg, err := loadBedrockAWSConfig(ctx, s, bearerSet)
	// A lookup cut short by the caller (for example a cancelled chat request) says nothing
	// about the credentials, so do not let it mark Bedrock unavailable for the cache period.
	if ctx.Err() != nil {
		return cfg, err
	}
	c.settings, c.bearerSet, c.cfg, c.err, c.checkedAt = s, bearerSet, cfg, err, time.Now()
	return cfg, err
}

func loadBedrockAWSConfig(ctx context.Context, s BedrockSettings, bearerSet bool) (aws.Config, error) {
	ctx, cancel := context.WithTimeout(ctx, bedrockCredentialTimeout)
	defer cancel()

	opts := []func(*awsconfig.LoadOptions) error{awsconfig.WithRegion(s.Region)}
	if s.Profile != "" {
		opts = append(opts, awsconfig.WithSharedConfigProfile(s.Profile))
	}
	cfg, err := awsconfig.LoadDefaultConfig(ctx, opts...)
	if err != nil {
		if s.Profile != "" {
			return aws.Config{}, fmt.Errorf("AWS profile %q could not be loaded: %v", s.Profile, err)
		}
		return aws.Config{}, fmt.Errorf("AWS config could not be loaded: %v", err)
	}

	// The SDK authenticates with AWS_BEARER_TOKEN_BEDROCK (a Bedrock API key) when it is set.
	if bearerSet {
		return cfg, nil
	}
	if cfg.Credentials == nil {
		return aws.Config{}, missingAWSCredentialsError(s, nil)
	}
	if _, err := cfg.Credentials.Retrieve(ctx); err != nil {
		return aws.Config{}, missingAWSCredentialsError(s, err)
	}
	return cfg, nil
}

func missingAWSCredentialsError(s BedrockSettings, cause error) error {
	where := "the default AWS credential chain (environment, shared config, SSO)"
	if s.Profile != "" {
		where = fmt.Sprintf("AWS profile %q", s.Profile)
	}
	if cause == nil {
		return fmt.Errorf("no AWS credentials found in %s", where)
	}
	return fmt.Errorf("no AWS credentials found in %s: %v", where, cause)
}
