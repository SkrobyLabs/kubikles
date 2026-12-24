package main

import (
	"math/rand"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
)

const mixed = "caf\u00e9 \u4e16\u754c\tr\u0301e \U0001F680 end "

func TestPrintableKeepsTextAndBlocksControls(t *testing.T) {
	if got := printable("caf\u00e9 \u4e16\u754c\tx"); got != "caf\u00e9 \u4e16\u754c x" {
		t.Fatalf("%q", got)
	}
	for _, unsafe := range []string{"\x1b", "\x07", "\r", "\n", "\u009b", "\u202e", "\u200d", "\xff"} {
		if got := printable("a" + unsafe + "b"); got != "a?b" {
			t.Errorf("%q became %q", unsafe, got)
		}
	}
}

// Drawing, selection and values wrap the same source separately. They must
// agree, or the mouse selects different text from the text on the screen.
func TestLayoutsAgreeOnWidth(t *testing.T) {
	alphabet := []rune("ab \t\u00e9\u4e16\u0301\ufe0f\U0001F680\u202e\n")
	random := rand.New(rand.NewSource(1))
	for range 500 {
		var b strings.Builder
		for range random.Intn(80) {
			b.WriteRune(alphabet[random.Intn(len(alphabet))])
		}
		body := b.String() + "x"
		const width = 9
		rows := wrapText(body, width)
		var s textSelection
		s.layout(body, width)
		if len(rows) != len(s.rows) {
			t.Fatalf("%q: %d rows, %d selection rows", body, len(rows), len(s.rows))
		}
		v := valueSelection{fields: []valueRange{{0, len(body)}}}
		v.layout(body, width)
		used := map[int]int{}
		for _, p := range v.parts[0] {
			used[p.line] = p.right
		}
		for i, r := range s.rows {
			if printable(body[r.start:r.end]) != rows[i] || cells(rows[i]) > width || used[i] != cells(rows[i]) {
				t.Fatalf("%q row %d: %q, %q, value end %d", body, i, rows[i], body[r.start:r.end], used[i])
			}
			if w := ansi.StringWidthWc(rows[i]); w != cells(rows[i]) {
				t.Fatalf("%q uses %d cells, expected %d", rows[i], w, cells(rows[i]))
			}
		}
	}
}

func TestCellSliceKeepsColumns(t *testing.T) {
	s := "a\u4e16b"
	for _, tc := range []struct {
		lo, hi int
		want   string
	}{{0, 2, "a "}, {2, 4, " b"}, {1, 3, "\u4e16"}, {0, 9, s}} {
		if got := cellSlice(s, tc.lo, tc.hi); got != tc.want {
			t.Errorf("%d-%d: %q", tc.lo, tc.hi, got)
		}
	}
	if got := ansi.Strip(cell("0", "\u4e16\u754c\u4e16\u754c", 6)); got != "\u4e16 ..." && cells(got) != 6 {
		t.Errorf("%q", got)
	}
}

func TestUnicodeScreensKeepWidth(t *testing.T) {
	m := demoModel()
	m.rows[0].object = map[string]any{"data": map[string]any{"note": strings.Repeat(mixed, 12)}}
	check := func(name string) {
		t.Helper()
		rows := strings.Split(ansi.Strip(m.View()), "\n")
		if len(rows) != m.height {
			t.Fatalf("%s: height %d", name, len(rows))
		}
		for _, row := range rows {
			if cells(row) >= m.width {
				t.Fatalf("%s: %d cells in %q", name, cells(row), row)
			}
		}
	}
	keys(m, "y")
	if !strings.Contains(m.View(), "\u4e16\u754c") {
		t.Fatal("wide text missing")
	}
	check("YAML")
	send(m, tea.MouseMsg{Action: tea.MouseActionPress, Button: tea.MouseButtonLeft, X: 5, Y: 3})
	send(m, tea.MouseMsg{Action: tea.MouseActionMotion, Button: tea.MouseButtonLeft, X: 40, Y: 5})
	check("selection")
	keys(m, "m")
	check("menu")
	keys(m, "esc", "esc", "esc", "l")
	m.logView.raw = strings.Repeat(mixed, 20) + "\n\x1b[32m" + strings.Repeat(mixed, 20) + "\x1b[0m"
	m.formatLog()
	m.offset = 0
	check("logs")
	if got, want := ansi.Strip(strings.Join(m.logView.styled, "\n")), " "+strings.Join(m.wrapped, "\n "); got != want {
		t.Fatalf("styled log differs\n%q\n%q", got, want)
	}
}

func TestSelectWideTextWithMouse(t *testing.T) {
	path := captureClipboard(t)
	m := demoModel()
	m.rows[0].object = map[string]any{"a": "\u4e16\u754c end"}
	keys(m, "y")
	// The row is "a: XXYY end". Both cells of a wide character select it.
	send(m, tea.MouseMsg{Action: tea.MouseActionPress, Button: tea.MouseButtonLeft, X: 5, Y: 2})
	send(m, tea.MouseMsg{Action: tea.MouseActionMotion, Button: tea.MouseButtonLeft, X: 7, Y: 2})
	send(m, tea.KeyMsg{Type: tea.KeyCtrlY})
	if got, _ := os.ReadFile(path); string(got) != "\u4e16\u754c" {
		t.Fatalf("%q", got)
	}
}

func TestFieldEditsWholeCharacters(t *testing.T) {
	m := demoModel()
	m.rows[0].name, m.all[0].name = "caf\u00e9", "caf\u00e9"
	keys(m, "/", "\u00e9")
	c := &m.topDialog().fields[0]
	for _, k := range []tea.KeyType{tea.KeyLeft, tea.KeyDelete} {
		c.edit(tea.KeyMsg{Type: k})
	}
	if c.text != "" || c.pos != 0 {
		t.Fatalf("%q %d", c.text, c.pos)
	}
	keys(m, "\u4e16", "\u00e9")
	c.edit(tea.KeyMsg{Type: tea.KeyBackspace})
	if c.text != "\u4e16" || c.pos != len(c.text) {
		t.Fatalf("%q %d", c.text, c.pos)
	}
	c.edit(tea.KeyMsg{Type: tea.KeyCtrlU})
	keys(m, "\u00e9", "enter")
	if len(m.rows) != 1 || m.rows[0].name != "caf\u00e9" {
		t.Fatal("filter did not match")
	}
}

func TestEditorArguments(t *testing.T) {
	vars := map[string]string{}
	env := func(k string) string { return vars[k] }
	lookup := func(bin string) (string, error) {
		if bin == "C:/Program Files/Editor.exe" {
			return bin, nil
		}
		return "", os.ErrNotExist
	}
	for _, tc := range []struct {
		platform, value string
		want            []string
	}{
		{"windows", "", []string{"notepad.exe"}},
		{"linux", "", []string{"vi"}},
		{"linux", "code --wait", []string{"code", "--wait"}},
		{"windows", "C:/Program Files/Editor.exe", []string{"C:/Program Files/Editor.exe"}},
		{"windows", `"C:\Program Files\Code\code.exe" --wait`, []string{`C:\Program Files\Code\code.exe`, "--wait"}},
		{"linux", `/opt/my\ editor -c 'set ft=yaml' ""`, []string{"/opt/my editor", "-c", "set ft=yaml", ""}},
		{"linux", "vi; $(touch x)", []string{"vi;", "$(touch", "x)"}},
		{"linux", `vi "open`, nil},
	} {
		vars["EDITOR"] = tc.value
		got, err := editor(tc.platform, env, lookup)
		if !slices.Equal(got, tc.want) || (err != nil) != (tc.want == nil) {
			t.Errorf("%s %q: %q %v", tc.platform, tc.value, got, err)
		}
	}
}

func TestRemoteClipboard(t *testing.T) {
	found := func(bin string) (string, error) { return bin, nil }
	for _, tc := range []struct {
		platform string
		vars     map[string]string
		want     string
	}{
		{"darwin", map[string]string{"SSH_TTY": "x"}, ""},
		{"windows", map[string]string{"SSH_CONNECTION": "x"}, ""},
		{"linux", map[string]string{"SSH_TTY": "x"}, ""},
		{"linux", map[string]string{"SSH_TTY": "x", "WAYLAND_DISPLAY": "w"}, ""},
		{"linux", map[string]string{"SSH_TTY": "x", "DISPLAY": "localhost:10"}, "xclip"},
		{"linux", map[string]string{"SSH_TTY": "x", "TMUX": "x"}, "tmux"},
	} {
		got := clipboardCommand(tc.platform, func(k string) string { return tc.vars[k] }, found)
		if tc.want == "" && got != nil || tc.want != "" && (len(got) == 0 || got[0] != tc.want) {
			t.Errorf("%s %v: %v", tc.platform, tc.vars, got)
		}
	}
	var out strings.Builder
	if err := terminalCopy(&out, "caf\u00e9\x1b]52;c;x\a"); err != nil || !regexp.MustCompile("^\x1b]52;c;[A-Za-z0-9+/=]+\a$").MatchString(out.String()) {
		t.Fatalf("%q %v", out.String(), err)
	}
	out.Reset()
	if terminalCopy(&out, strings.Repeat("x", terminalLimit+1)) == nil || out.Len() != 0 {
		t.Fatal("oversized text must not reach the terminal")
	}
}

func TestBlockedPortStopsRetry(t *testing.T) {
	m := liveModel(t, nil)
	out := forwardFixture(t, m, "blocked")
	cmd, err := m.startForward(forward{Cluster: m.cluster, Namespace: "team", Target: "services/api", Remote: "80", Local: "8080", Retry: true})
	if err != nil {
		t.Fatal(err)
	}
	exit := cmd().(tunnelExit)
	calls, _ := os.ReadFile(out)
	if exit.err == nil || !strings.Contains(exit.err.Error(), "unable to listen") || string(calls) != "try\n" {
		t.Fatalf("%v after %q", exit.err, calls)
	}
}
