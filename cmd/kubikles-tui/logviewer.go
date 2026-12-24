package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"regexp"

	"strings"
	"time"
	"unicode"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
	"kubikles/pkg/k8s"
)

type logView struct {
	plain, pretty, hold, older bool
	include, exclude           *regexp.Regexp
	zone                       string
	raw, copyText              string
	styled                     []string
	live                       *feed
}
type feed struct {
	cancel  context.CancelFunc
	lines   chan string
	done    chan error
	request int
}
type batch struct {
	source *feed
	lines  []string
	end    bool
	err    error
}
type olderLines struct {
	id   int
	text string
	err  error
}
type feedback string

func (m model) inLogs() bool { return strings.HasPrefix(m.page, "Logs /") }
func (m *model) stopFeed() {
	if f := m.logView.live; f != nil {
		f.cancel()
		m.logView.live = nil
	}
}
func (f *feed) next() tea.Msg {
	b := batch{source: f}
	line, ok := <-f.lines
	if !ok {
		b.end = true
		b.err = <-f.done
		return b
	}
	b.lines = append(b.lines, line)
	timer := time.NewTimer(80 * time.Millisecond)
	defer timer.Stop()
	for len(b.lines) < 512 {
		select {
		case line, ok := <-f.lines:
			if !ok {
				b.end = true
				b.err = <-f.done
				return b
			}
			b.lines = append(b.lines, line)
		case <-timer.C:
			return b
		}
	}
	return b
}

func (m model) targets() ([]k8s.PodContainerPair, error) {
	current := m.rows[m.selected]
	var pairs []k8s.PodContainerPair
	for _, r := range m.all {
		if !m.marked[r.id()] {
			continue
		}
		if r.ns != current.ns {
			return nil, fmt.Errorf("choose pods in one namespace for merged logs")
		}
		if len(r.containers) > 0 {
			pairs = append(pairs, k8s.PodContainerPair{PodName: r.name, ContainerNames: []string{r.containers[0]}})
		}
	}
	if len(pairs) != len(m.marked) {
		return nil, fmt.Errorf("marked pods unavailable, clear marks and retry")
	}
	if len(pairs) > 12 {
		return nil, fmt.Errorf("select up to 12 pods for merged logs")
	}
	return pairs, nil
}

func (m *model) startFeed() tea.Cmd {
	if m.previous {
		m.notice = "Previous logs are snapshots"
		return nil
	}
	r := m.rows[m.selected]
	if len(r.containers) == 0 {
		return nil
	}
	pairs, err := m.targets()
	if err != nil {
		m.notice = err.Error()
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	m.request++
	f := &feed{cancel: cancel, lines: make(chan string, 512), done: make(chan error, 1), request: m.request}
	m.logView.live = f
	m.logView.hold = false
	m.logView.raw, m.logView.copyText, m.logView.styled, m.logView.older = "", "", nil, false
	m.body = "Connecting..."
	c, container := m.client, r.containers[m.container]
	return func() tea.Msg {
		go func() {
			defer close(f.lines)
			emit := func(line string) {
				select {
				case f.lines <- strings.TrimSuffix(line, "\n"):
				case <-ctx.Done():
				}
			}
			var err error
			switch {
			case c == nil:
				ticker := time.NewTicker(time.Second)
				defer ticker.Stop()
				for i := 0; ; i++ {
					emit(fmt.Sprintf("%s \x1b[32mINFO\x1b[0m %s request %d", time.Now().UTC().Format(time.RFC3339Nano), container, i))
					select {
					case <-ctx.Done():
						f.done <- nil
						return
					case <-ticker.C:
					}
				}
			case len(pairs) > 0:
				err = c.StreamAllPodsLogs(ctx, r.ns, pairs, false, true, 200, emit)
			default:
				err = c.StreamPodLogs(ctx, r.ns, r.name, container, true, 200, emit)
			}
			f.done <- err
		}()
		return f.next()
	}
}
func (m *model) receive(b batch) tea.Cmd {
	v := &m.logView
	if v.live != b.source || m.request != b.source.request {
		return nil
	}
	if len(b.lines) > 0 {
		lines := b.lines
		if v.raw != "" {
			lines = append(strings.Split(v.raw, "\n"), lines...)
		}
		if len(lines) > 3000 {
			lines = lines[len(lines)-3000:]
		}
		v.raw = strings.Join(lines, "\n")
		if len(v.raw) > 4<<20 {
			v.raw = v.raw[len(v.raw)-(4<<20):]
		}
		if !v.hold && len(m.dialogs) == 0 {
			m.formatLog()
			m.offset = 1 << 30
		}
	}
	if b.end {
		m.stopFeed()
		m.notice = "Stream ended"
		if b.err != nil {
			m.notice = b.err.Error()
		}
		return nil
	}
	return b.source.next
}

func (m *model) historyPage() tea.Cmd {
	v := &m.logView
	if m.client == nil || v.older || v.live != nil || v.raw == "" {
		return nil
	}
	before, _, _ := strings.Cut(v.raw, " ")
	if _, err := time.Parse(time.RFC3339Nano, before); err != nil {
		return nil
	}
	r := m.rows[m.selected]
	pairs, err := m.targets()
	if err != nil {
		m.notice = err.Error()
		return nil
	}
	v.older = true
	id, c, prev, name := m.request, m.client, m.previous, r.containers[m.container]
	return func() tea.Msg {
		var data string
		var err error
		if len(pairs) > 0 {
			data, _, err = c.GetAllPodsLogsBefore(r.ns, pairs, false, true, prev, before, 200)
		} else {
			data, _, err = c.GetPodLogsBefore(r.ns, r.name, name, true, prev, before, 200)
		}
		return olderLines{id, data, err}
	}
}

// Only numeric SGR sequences can reach the terminal. Strip cursor movement,
// OSC clipboard commands and other controls, even when a log contains colour.
var sgr = regexp.MustCompile("\x1b\\[[0-9;]{0,64}m")

func cleanLog(s string) string {
	text := ansi.Strip(s)
	return strings.Map(func(r rune) rune {
		if r == '\t' {
			return ' '
		}
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, text)
}
func colouredLog(s string) string {
	var out strings.Builder
	last := 0
	for _, p := range sgr.FindAllStringIndex(s, -1) {
		out.WriteString(printable(cleanLog(s[last:p[0]])))
		out.WriteString(s[p[0]:p[1]])
		last = p[1]
	}
	out.WriteString(printable(cleanLog(s[last:])))
	return out.String()
}

// Cut a coloured line by cells. Keep every colour code, so that a style that
// starts on an earlier row also applies to this row.
func cutStyled(s string, lo, hi int) string {
	var out strings.Builder
	x, last := 0, 0
	text := func(part string) {
		out.WriteString(cellSlice(part, lo-x, hi-x))
		x += cells(part)
	}
	for _, p := range sgr.FindAllStringIndex(s, -1) {
		text(s[last:p[0]])
		out.WriteString(s[p[0]:p[1]])
		last = p[1]
	}
	text(s[last:])
	return out.String()
}

func (m *model) formatLog() {
	v := &m.logView
	var plain []string
	v.styled = nil
	m.wrapped = nil
	width := max(51, m.width-3)
	for _, line := range strings.Split(strings.TrimSuffix(v.raw, "\n"), "\n") {
		prefix := ""
		if first, tail, ok := strings.Cut(line, " "); ok {
			if ts, err := time.Parse(time.RFC3339Nano, first); err == nil {
				line = tail
				if !m.noTime {
					if v.zone == "Local" {
						ts = ts.Local()
					} else {
						ts = ts.UTC()
					}
					prefix = ts.Format("2006-01-02 15:04:05.000 MST") + " "
				}
			}
		}
		text := cleanLog(line)
		if v.include != nil && !v.include.MatchString(text) || v.exclude != nil && v.exclude.MatchString(text) {
			continue
		}
		if v.pretty {
			var buf bytes.Buffer
			if json.Indent(&buf, []byte(text), "", "  ") == nil {
				text = buf.String()
				line = text
			}
		}
		plain = append(plain, prefix+text)
		for j, part := range strings.Split(line, "\n") {
			if j > 0 {
				prefix = ""
			}
			display := prefix + printable(cleanLog(part))
			styled := display
			if !v.plain {
				if sgr.MatchString(part) {
					styled = prefix + colouredLog(part)
				} else {
					upper := strings.ToUpper(display)
					switch {
					case strings.Contains(upper, "ERROR") || strings.Contains(upper, "FATAL"):
						styled = "\x1b[31m" + display
					case strings.Contains(upper, "WARN"):
						styled = "\x1b[33m" + display
					case strings.Contains(upper, "INFO"):
						styled = "\x1b[36m" + display
					}
				}
			}
			start, rows := 0, wrapCells(display, width)
			for _, row := range rows {
				m.wrapped = append(m.wrapped, row)
				chunk := styled
				if len(display) > 8192 {
					chunk = row
				} else if len(rows) > 1 {
					end := start + cells(row)
					chunk = cutStyled(styled, start, end)
					start = end
				}
				v.styled = append(v.styled, " "+chunk+"\x1b[0m")
			}
		}
	}
	v.copyText = strings.Join(plain, "\n")
	m.body = v.copyText
	if m.body == "" {
		m.body = "No matching log lines"
		m.wrapped = []string{m.body}
		v.styled = nil
	}
}

func (m *model) logKey(key string, delta int) (bool, tea.Cmd) {
	v := &m.logView
	switch key {
	case "F":
		if v.live != nil {
			m.stopFeed()
			m.notice = "Stream stopped"
			return true, nil
		}
		return true, m.startFeed()
	case "x":
		v.plain = !v.plain
		m.formatLog()
	case "g":
		pattern := func(re *regexp.Regexp) string {
			if re == nil {
				return ""
			}
			return re.String()
		}
		zone := v.zone
		if zone == "" {
			zone = "UTC"
		}
		m.push(dialog{kind: "logFilter", title: "Log display", fields: []control{entry("Include RE", pattern(v.include)), entry("Exclude RE", pattern(v.exclude)), toggle("Plain text", v.plain), toggle("Pretty JSON", v.pretty), {label: "Time zone", text: zone, choices: []option{{"UTC", "UTC"}, {"Local", "Local"}}}}, hint: "Regular expressions   Ctrl+U clears a filter"})
	case "ctrl+y":
		return true, copyText(v.copyText, "Copied filtered logs without colour codes")
	case "end":
		v.hold = false
		m.formatLog()
		m.offset = 1 << 30
	case "home", "up", "pgup", "k":
		v.hold = true
		if m.offset == 0 {
			return true, m.historyPage()
		}
		return false, nil
	default:
		return false, nil
	}
	return true, nil
}

func (m *model) submitLogFilter(d *dialog) tea.Cmd {
	var patterns [2]*regexp.Regexp
	for i := range patterns {
		if s := d.fields[i].text; s != "" {
			re, err := regexp.Compile(s)
			if err != nil {
				d.problem = err.Error()
				d.focus = i
				return nil
			}
			patterns[i] = re
		}
	}
	v := &m.logView
	v.include, v.exclude = patterns[0], patterns[1]
	v.plain = d.fields[2].text == "On"
	v.pretty = d.fields[3].text == "On"
	v.zone = d.fields[4].text
	m.dialogs = nil
	m.formatLog()
	return nil
}
