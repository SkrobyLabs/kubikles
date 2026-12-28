package app

import "testing"

func TestWorkspaceThemesPersistSelection(t *testing.T) {
	dir := t.TempDir()
	manager := NewThemeManager(nil, dir)
	if got := manager.GetCurrentThemeID(); got != "default-dark" {
		t.Fatalf("initial theme = %q", got)
	}
	for _, id := range []string{"classic-dark", "default-light", "default-dark"} {
		if err := manager.SetTheme(id); err != nil {
			t.Fatal(err)
		}
		manager = NewThemeManager(nil, dir)
		theme := manager.GetCurrentTheme()
		if theme.ID != id || !theme.IsBuiltin || theme.Colors.Text == theme.Colors.Surface {
			t.Errorf("failed to restore %s: %+v", id, theme)
		}
		if id == "default-light" && (theme.Type != "light" || theme.Colors.Gray400 == "") {
			t.Error("light overrides and gray palette must be available on restart")
		}
	}
}
