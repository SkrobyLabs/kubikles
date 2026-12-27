package app

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	goruntime "runtime"
	"sort"
	"strings"
	"sync"
)

// ThemeColors represents theme color definitions
type ThemeColors struct {
	Background          string `json:"background"`
	BackgroundDark      string `json:"backgroundDark"`
	Surface             string `json:"surface"`
	SurfaceLight        string `json:"surfaceLight"`
	SurfaceHover        string `json:"surfaceHover"`
	Primary             string `json:"primary"`
	Text                string `json:"text"`
	TextMuted           string `json:"textMuted"`
	Border              string `json:"border"`
	Success             string `json:"success"`
	SuccessDark         string `json:"successDark"`
	Error               string `json:"error"`
	ErrorDark           string `json:"errorDark"`
	Warning             string `json:"warning"`
	WarningDark         string `json:"warningDark"`
	RedOrange           string `json:"redOrange"`
	RedOrangeDark       string `json:"redOrangeDark"`
	ScrollbarTrack      string `json:"scrollbarTrack"`
	ScrollbarThumb      string `json:"scrollbarThumb"`
	ScrollbarThumbHover string `json:"scrollbarThumbHover"`

	// Gray palette override (Tailwind gray-50 through gray-950).
	// Values are hex colors. If empty, CSS defaults apply.
	Gray50  string `json:"gray50,omitempty"`
	Gray100 string `json:"gray100,omitempty"`
	Gray200 string `json:"gray200,omitempty"`
	Gray300 string `json:"gray300,omitempty"`
	Gray400 string `json:"gray400,omitempty"`
	Gray500 string `json:"gray500,omitempty"`
	Gray600 string `json:"gray600,omitempty"`
	Gray700 string `json:"gray700,omitempty"`
	Gray800 string `json:"gray800,omitempty"`
	Gray900 string `json:"gray900,omitempty"`
	Gray950 string `json:"gray950,omitempty"`
}

// ThemeFontConfig represents font configuration
type ThemeFontConfig struct {
	Family  string `json:"family"`
	Weights []int  `json:"weights,omitempty"`
}

// ThemeFonts represents theme font definitions
type ThemeFonts struct {
	UI   ThemeFontConfig `json:"ui"`
	Mono ThemeFontConfig `json:"mono"`
}

// Theme represents a complete theme definition
type Theme struct {
	ID          string      `json:"id"`
	Name        string      `json:"name"`
	Type        string      `json:"type"` // "dark" or "light"
	Version     string      `json:"version,omitempty"`
	Author      string      `json:"author,omitempty"`
	Description string      `json:"description,omitempty"`
	Colors      ThemeColors `json:"colors"`
	Fonts       ThemeFonts  `json:"fonts"`
	IsBuiltin   bool        `json:"isBuiltin"`
	FilePath    string      `json:"filePath,omitempty"`
}

// ThemeManager manages theme loading and switching
type ThemeManager struct {
	app            *App
	themes         map[string]*Theme
	currentThemeID string
	configPath     string
	themesDir      string
	mu             sync.RWMutex
}

// ThemeConfig persisted to disk
type ThemeConfig struct {
	SelectedTheme string `json:"selectedTheme"`
}

// NewThemeManager creates a new theme manager
func NewThemeManager(app *App, configDir string) *ThemeManager {
	m := &ThemeManager{
		app:        app,
		themes:     make(map[string]*Theme),
		configPath: filepath.Join(configDir, "theme_config.json"),
		themesDir:  filepath.Join(configDir, "themes"),
	}

	// Ensure themes directory exists
	os.MkdirAll(m.themesDir, 0755)

	m.loadBuiltinThemes()
	m.loadUserThemes()
	m.loadConfig()

	return m
}

// loadBuiltinThemes loads the built-in themes
func (m *ThemeManager) loadBuiltinThemes() {
	// Keep the previous neutral palette available for existing workspaces.
	m.themes["classic-dark"] = &Theme{
		ID:          "classic-dark",
		Name:        "Classic Dark",
		Type:        "dark",
		Version:     "1.0.0",
		Author:      "Kubikles",
		Description: "Original neutral charcoal palette",
		IsBuiltin:   true,
		Colors: ThemeColors{
			Background:          "#1e1e1e",
			BackgroundDark:      "#1a1a1a",
			Surface:             "#252526",
			SurfaceLight:        "#2d2d2d",
			SurfaceHover:        "#3d3d3d",
			Primary:             "#007acc",
			Text:                "#cccccc",
			TextMuted:           "#808080",
			Border:              "#3e3e42",
			Success:             "#4CC38A",
			SuccessDark:         "#3AA876",
			Error:               "#E5484D",
			ErrorDark:           "#C33A3F",
			Warning:             "#F5A623",
			WarningDark:         "#D98C1C",
			RedOrange:           "#E66B2F",
			RedOrangeDark:       "#C75A27",
			ScrollbarTrack:      "#252526",
			ScrollbarThumb:      "#3e3e42",
			ScrollbarThumbHover: "#007acc",
		},
		Fonts: ThemeFonts{
			UI:   ThemeFontConfig{Family: "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"},
			Mono: ThemeFontConfig{Family: "'JetBrains Mono', 'Menlo', 'Monaco', 'Consolas', monospace"},
		},
	}

	dark := *m.themes["classic-dark"]
	dark.ID, dark.Name = "default-dark", "Default Dark"
	dark.Description = "Navy surfaces with high-contrast blue controls"
	dark.Colors.Background, dark.Colors.BackgroundDark = "#101826", "#0b1220"
	dark.Colors.Surface, dark.Colors.SurfaceLight, dark.Colors.SurfaceHover = "#172234", "#202e43", "#293a54"
	dark.Colors.Primary, dark.Colors.Text, dark.Colors.TextMuted, dark.Colors.Border = "#87acff", "#e7edf8", "#a4b3ca", "#32435c"
	dark.Colors.ScrollbarTrack, dark.Colors.ScrollbarThumb, dark.Colors.ScrollbarThumbHover = "#172234", "#32435c", "#87acff"
	m.themes[dark.ID] = &dark

	light := dark
	light.ID, light.Name, light.Type = "default-light", "Default Light", "light"
	light.Description = "White surfaces with slate labels and cobalt controls"
	light.Colors = ThemeColors{
		Background: "#f7f9fc", BackgroundDark: "#ecf0f6",
		Surface: "#ffffff", SurfaceLight: "#f1f4f9", SurfaceHover: "#eaf1ff",
		Primary: "#244ed0", Text: "#192439", TextMuted: "#53647f", Border: "#d6dfed",
		Success: "#197755", SuccessDark: "#125139", Error: "#b62a37", ErrorDark: "#942434",
		Warning: "#93580e", WarningDark: "#794604", RedOrange: "#b34212", RedOrangeDark: "#933712",
		ScrollbarTrack: "#f7f9fc", ScrollbarThumb: "#c3cede", ScrollbarThumbHover: "#8798b5",
		Gray50: "#101a30", Gray100: "#17233b", Gray200: "#22304a", Gray300: "#3d4f6e",
		Gray400: "#52627c", Gray500: "#62718b", Gray600: "#93a3bf", Gray700: "#c4cfe1",
		Gray800: "#e7ecf5", Gray900: "#f3f6fb", Gray950: "#ffffff",
	}
	m.themes[light.ID] = &light

	// Solarized Dark theme - Ethan Schoonover's palette
	m.themes["solarized-dark"] = &Theme{
		ID:          "solarized-dark",
		Name:        "Solarized Dark",
		Type:        "dark",
		Version:     "1.0.0",
		Author:      "Kubikles",
		Description: "Warm, earthy tones with reduced eye strain based on Solarized by Ethan Schoonover",
		IsBuiltin:   true,
		Colors: ThemeColors{
			Background:          "#002b36", // base03
			BackgroundDark:      "#00212b", // darker than base03
			Surface:             "#073642", // base02
			SurfaceLight:        "#094552", // slightly lighter than base02
			SurfaceHover:        "#0a5264", // hover state
			Primary:             "#268bd2", // blue
			Text:                "#839496", // base0
			TextMuted:           "#586e75", // base01
			Border:              "#073642", // base02
			Success:             "#859900", // green
			SuccessDark:         "#6b7d00",
			Error:               "#dc322f", // red
			ErrorDark:           "#b32825",
			Warning:             "#b58900", // yellow
			WarningDark:         "#906d00",
			RedOrange:           "#cb4b16", // orange
			RedOrangeDark:       "#a33d12",
			ScrollbarTrack:      "#073642",
			ScrollbarThumb:      "#586e75",
			ScrollbarThumbHover: "#268bd2",
		},
		Fonts: ThemeFonts{
			UI:   ThemeFontConfig{Family: "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"},
			Mono: ThemeFontConfig{Family: "'JetBrains Mono', 'Menlo', 'Monaco', 'Consolas', monospace"},
		},
	}

	// Solarized Midnight - deeper, darker variant with brighter text
	m.themes["solarized-midnight"] = &Theme{
		ID:          "solarized-midnight",
		Name:        "Solarized Midnight",
		Type:        "dark",
		Version:     "1.0.0",
		Author:      "Kubikles",
		Description: "A deeper, darker Solarized variant with enhanced contrast and brighter text",
		IsBuiltin:   true,
		Colors: ThemeColors{
			Background:          "#001820", // very deep blue-black
			BackgroundDark:      "#00121a", // even darker
			Surface:             "#002030", // dark surface
			SurfaceLight:        "#002b40", // slightly lighter
			SurfaceHover:        "#003550", // hover state
			Primary:             "#2aa198", // cyan (warmer than blue)
			Text:                "#93a1a1", // base1 (brighter than base0)
			TextMuted:           "#657b83", // base00 (brighter than base01)
			Border:              "#003040", // subtle border
			Success:             "#859900", // green
			SuccessDark:         "#6b7d00",
			Error:               "#dc322f", // red
			ErrorDark:           "#b32825",
			Warning:             "#b58900", // yellow
			WarningDark:         "#906d00",
			RedOrange:           "#cb4b16", // orange
			RedOrangeDark:       "#a33d12",
			ScrollbarTrack:      "#002030",
			ScrollbarThumb:      "#003550",
			ScrollbarThumbHover: "#2aa198",
		},
		Fonts: ThemeFonts{
			UI:   ThemeFontConfig{Family: "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"},
			Mono: ThemeFontConfig{Family: "'JetBrains Mono', 'Menlo', 'Monaco', 'Consolas', monospace"},
		},
	}

	// Phosphor - gentle CRT terminal aesthetic with soft amber and green
	m.themes["phosphor"] = &Theme{
		ID:          "phosphor",
		Name:        "Phosphor",
		Type:        "dark",
		Version:     "1.0.0",
		Author:      "Kubikles",
		Description: "Gentle hacker aesthetic inspired by vintage CRT terminals with soft phosphor glow",
		IsBuiltin:   true,
		Colors: ThemeColors{
			Background:          "#0a0f0a", // very dark with slight green tint
			BackgroundDark:      "#080c08", // even darker
			Surface:             "#0f1610", // dark surface with green undertone
			SurfaceLight:        "#151f17", // slightly lighter
			SurfaceHover:        "#1a2a1c", // hover state
			Primary:             "#d4a056", // soft amber/gold
			Text:                "#7ec87e", // soft phosphor green (not neon)
			TextMuted:           "#4a7a4a", // muted green
			Border:              "#1a2a1c", // subtle green border
			Success:             "#5cb85c", // brighter green for success
			SuccessDark:         "#4a9a4a",
			Error:               "#c9634a", // muted coral/rust (not harsh red)
			ErrorDark:           "#a8523d",
			Warning:             "#d4a056", // amber
			WarningDark:         "#b8883a",
			RedOrange:           "#c97849", // soft orange
			RedOrangeDark:       "#a8623a",
			ScrollbarTrack:      "#0f1610",
			ScrollbarThumb:      "#1a2a1c",
			ScrollbarThumbHover: "#d4a056",
		},
		Fonts: ThemeFonts{
			UI:   ThemeFontConfig{Family: "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"},
			Mono: ThemeFontConfig{Family: "'JetBrains Mono', 'Menlo', 'Monaco', 'Consolas', monospace"},
		},
	}

	// Spring Meadow - warm light theme with sage green primary
	m.themes["spring-meadow"] = &Theme{
		ID:          "spring-meadow",
		Name:        "Spring Meadow",
		Type:        "light",
		Version:     "1.0.0",
		Author:      "Kubikles",
		Description: "A warm, gentle light theme inspired by spring fields with low saturation and harmonious tones",
		IsBuiltin:   true,
		Colors: ThemeColors{
			Background:          "#faf9f7", // warm cream
			BackgroundDark:      "#f3f1ed", // slightly deeper cream (sidebar/titlebar)
			Surface:             "#ffffff", // clean white for cards
			SurfaceLight:        "#f5f3ef", // subtle warm tint
			SurfaceHover:        "#ebe8e2", // warm hover
			Primary:             "#5b8a5e", // sage green
			Text:                "#2d3436", // warm near-black
			TextMuted:           "#6d7a7a", // mossy gray
			Border:              "#ddd8d0", // warm light border
			Success:             "#3d9970", // rich green
			SuccessDark:         "#2d7d58",
			Error:               "#d63031", // clear red
			ErrorDark:           "#b32825",
			Warning:             "#d4851c", // warm amber
			WarningDark:         "#b5701a",
			RedOrange:           "#d35400", // burnt orange
			RedOrangeDark:       "#b24600",
			ScrollbarTrack:      "#f0ede8",
			ScrollbarThumb:      "#ccc7be",
			ScrollbarThumbHover: "#5b8a5e",
			// Gray palette: inverted warm stone scale for light theme.
			// When code uses gray-800 (dark bg in dark theme), it resolves
			// to a light value here (stone-200). Gray-400 (muted text in dark)
			// resolves to stone-600 (readable muted text on white).
			Gray50:  "#0c0a09", // stone-950 (rarely used as bg; gives darkest anchor)
			Gray100: "#1c1917", // stone-900
			Gray200: "#292524", // stone-800
			Gray300: "#44403c", // stone-700
			Gray400: "#57534e", // stone-600 (muted text on white)
			Gray500: "#78716c", // stone-500 (mid gray, similar both themes)
			Gray600: "#a8a29e", // stone-400 (borders on white)
			Gray700: "#d6d3d1", // stone-300 (subtle dividers/bg)
			Gray800: "#e7e5e4", // stone-200 (panel backgrounds)
			Gray900: "#f5f5f4", // stone-100 (very subtle bg)
			Gray950: "#fafaf9", // stone-50  (near-white)
		},
		Fonts: ThemeFonts{
			UI:   ThemeFontConfig{Family: "'DM Sans', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"},
			Mono: ThemeFontConfig{Family: "'JetBrains Mono', 'Menlo', 'Monaco', 'Consolas', monospace"},
		},
	}

	// Briefcase - nostalgic light theme inspired by late-90s desktop computing
	m.themes["briefcase"] = &Theme{
		ID:          "briefcase",
		Name:        "Briefcase",
		Type:        "light",
		Version:     "1.0.0",
		Author:      "Kubikles",
		Description: "A nostalgic light theme that recalls the silver-gray desktops and navy title bars of late-90s computing",
		IsBuiltin:   true,
		Colors: ThemeColors{
			Background:          "#c0c0c0", // the silver
			BackgroundDark:      "#a4a0a0", // slightly darker for sidebar
			Surface:             "#d4d0c8", // that warm window gray
			SurfaceLight:        "#ece9d8", // lighter content area
			SurfaceHover:        "#b5b1a9", // hover
			Primary:             "#1a1a8c", // deep navy blue
			Text:                "#000000", // pure black text, as nature intended
			TextMuted:           "#545454", // dark gray
			Border:              "#808080", // the classic
			Success:             "#008040", // classic green
			SuccessDark:         "#006030",
			Error:               "#cc0000", // classic red
			ErrorDark:           "#a00000",
			Warning:             "#7d7d00", // olive-ish yellow
			WarningDark:         "#5c5c00",
			RedOrange:           "#cc4400",
			RedOrangeDark:       "#a03600",
			ScrollbarTrack:      "#c0c0c0",
			ScrollbarThumb:      "#808080",
			ScrollbarThumbHover: "#1a1a8c",
			// Neutral cool grays (inverted for light theme).
			// Deliberately flat and utilitarian.
			Gray50:  "#0a0a0a",
			Gray100: "#171717",
			Gray200: "#262626",
			Gray300: "#404040",
			Gray400: "#525252", // muted text
			Gray500: "#737373", // mid gray
			Gray600: "#a3a3a3", // borders, subtle UI
			Gray700: "#c0c0c0", // the silver (dividers, subtle bg)
			Gray800: "#d4d4d4", // panel backgrounds
			Gray900: "#e5e5e5", // very subtle bg
			Gray950: "#f5f5f5", // near-white
		},
		Fonts: ThemeFonts{
			UI:   ThemeFontConfig{Family: "'Tahoma', 'Segoe UI', system-ui, sans-serif"},
			Mono: ThemeFontConfig{Family: "'Consolas', 'Courier New', monospace"},
		},
	}
}

// loadUserThemes loads themes from ~/.config/kubikles/themes/
func (m *ThemeManager) loadUserThemes() {
	entries, err := os.ReadDir(m.themesDir)
	if err != nil {
		// Directory doesn't exist or can't be read, that's fine
		return
	}

	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(strings.ToLower(entry.Name()), ".json") {
			continue
		}

		themePath := filepath.Join(m.themesDir, entry.Name())
		data, err := os.ReadFile(themePath)
		if err != nil {
			if m.app != nil {
				m.app.logDebug("Theme: Failed to read theme file %s: %v", themePath, err)
			}
			continue
		}

		var theme Theme
		if err := json.Unmarshal(data, &theme); err != nil {
			if m.app != nil {
				m.app.logDebug("Theme: Failed to parse theme file %s: %v", themePath, err)
			}
			continue
		}

		// Validate required fields
		if theme.ID == "" || theme.Name == "" {
			if m.app != nil {
				m.app.logDebug("Theme: Invalid theme file %s: missing id or name", themePath)
			}
			continue
		}

		theme.IsBuiltin = false
		theme.FilePath = themePath
		m.themes[theme.ID] = &theme

		if m.app != nil {
			m.app.logDebug("Theme: Loaded user theme '%s' from %s", theme.Name, themePath)
		}
	}
}

// loadConfig loads the persisted theme selection
func (m *ThemeManager) loadConfig() {
	data, err := os.ReadFile(m.configPath)
	if err != nil {
		m.currentThemeID = "default-dark"
		return
	}

	var config ThemeConfig
	if err := json.Unmarshal(data, &config); err != nil {
		m.currentThemeID = "default-dark"
		return
	}

	if _, exists := m.themes[config.SelectedTheme]; exists {
		m.currentThemeID = config.SelectedTheme
	} else {
		m.currentThemeID = "default-dark"
	}
}

// saveConfig persists the theme selection
func (m *ThemeManager) saveConfig() error {
	config := ThemeConfig{SelectedTheme: m.currentThemeID}
	data, err := json.MarshalIndent(config, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(m.configPath, data, 0600)
}

// GetThemes returns all available themes (called from frontend)
func (m *ThemeManager) GetThemes() []Theme {
	m.mu.RLock()
	defer m.mu.RUnlock()

	themes := make([]Theme, 0, len(m.themes))
	for _, t := range m.themes {
		themes = append(themes, *t)
	}

	// Sort: builtins first (alphabetically), then user themes (alphabetically)
	sort.Slice(themes, func(i, j int) bool {
		if themes[i].IsBuiltin != themes[j].IsBuiltin {
			return themes[i].IsBuiltin
		}
		return themes[i].Name < themes[j].Name
	})

	return themes
}

// GetCurrentTheme returns the current theme (called from frontend)
func (m *ThemeManager) GetCurrentTheme() *Theme {
	m.mu.RLock()
	defer m.mu.RUnlock()

	if theme, exists := m.themes[m.currentThemeID]; exists {
		return theme
	}
	return m.themes["default-dark"]
}

// GetCurrentThemeID returns the current theme ID
func (m *ThemeManager) GetCurrentThemeID() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.currentThemeID
}

// SetTheme switches to a theme and emits an event (called from menu or frontend)
func (m *ThemeManager) SetTheme(themeID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	theme, exists := m.themes[themeID]
	if !exists {
		return fmt.Errorf("theme '%s' not found", themeID)
	}

	m.currentThemeID = themeID
	if err := m.saveConfig(); err != nil {
		if m.app != nil {
			m.app.logDebug("Theme: Failed to save config: %v", err)
		}
	}

	// Emit event to frontend
	if m.app != nil {
		m.app.emitEvent("theme:changed", theme)
	}

	return nil
}

// ReloadUserThemes reloads themes from disk (for hot-reload)
func (m *ThemeManager) ReloadUserThemes() []Theme {
	m.mu.Lock()
	// Clear non-builtin themes
	for id, theme := range m.themes {
		if !theme.IsBuiltin {
			delete(m.themes, id)
		}
	}
	m.mu.Unlock()

	m.loadUserThemes()

	themes := m.GetThemes()

	// Emit event to frontend
	if m.app != nil {
		m.app.emitEvent("theme:list-changed", themes)
	}

	return themes
}

// GetThemesDir returns the user themes directory path
func (m *ThemeManager) GetThemesDir() string {
	return m.themesDir
}

// OpenThemesDir opens the themes directory in the file manager
func (m *ThemeManager) OpenThemesDir() error {
	// Windows needs file:/// (three slashes) for local paths
	// Unix uses file:// (two slashes)
	var url string
	if goruntime.GOOS == "windows" {
		// Convert backslashes to forward slashes and use file:/// prefix
		url = "file:///" + strings.ReplaceAll(m.themesDir, "\\", "/")
	} else {
		url = "file://" + m.themesDir
	}
	m.app.openBrowserURL(url)
	return nil
}
