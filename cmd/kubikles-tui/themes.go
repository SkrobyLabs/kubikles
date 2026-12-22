package main

import "strings"

func (m *model) themeDialog() {
	d := dialog{kind: "theme", title: "Colour theme / session", list: true, items: []option{
		{"Classic   Cyan and blue", ""},
		{"Light     Dark text on bright accents", "Light"},
		{"Contrast  Terminal reverse video for focus", "Contrast"},
	}, accept: "Apply", hint: "Up/down choose   Enter apply   Esc back"}
	for i, o := range d.items {
		if o.value == m.theme {
			d.index = i
		}
	}
	m.push(d)
}

var lightPalette = strings.NewReplacer(
	"\x1b[1;36m", "\x1b[1;34m",
	"\x1b[36m", "\x1b[34m",
	"\x1b[1;37;44m", "\x1b[1;30;106m",
	"\x1b[37;44m", "\x1b[30;47m",
	"\x1b[1;37m", "\x1b[1;30m",
	"\x1b[37m", "\x1b[30m",
	"\x1b[1;30;43m", "\x1b[1;30;103m",
)
var contrastPalette = strings.NewReplacer(
	"\x1b[1;37;44m", "\x1b[1;7m",
	"\x1b[1;30;43m", "\x1b[1;7m",
	"\x1b[1;30;46m", "\x1b[1;7m",
	"\x1b[1;36m", "\x1b[1;4m",
	"\x1b[37;44m", "\x1b[4m",
)

func (m model) applyTheme(s string) string {
	switch m.theme {
	case "Light":
		return lightPalette.Replace(s)
	case "Contrast":
		return contrastPalette.Replace(s)
	default:
		return s
	}
}
