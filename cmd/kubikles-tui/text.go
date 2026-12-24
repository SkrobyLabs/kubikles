package main

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/charmbracelet/x/ansi"
)

// Return the safe form of a source rune and the terminal cells that it uses.
// All layout, drawing and mouse code uses this function, so a rune has the same
// width everywhere. A negative rune means that the screen omits it.
func glyph(r rune) (rune, int) {
	switch {
	case r >= ' ' && r <= '~':
		return r, 1
	case r == '\t' || unicode.Is(unicode.Zs, r):
		return ' ', 1
	case r >= 0xFE00 && r <= 0xFE0F || r >= 0x1F3FB && r <= 0x1F3FF:
		// Terminals disagree about the width of emoji modifiers.
		return -1, 0
	case r == utf8.RuneError || !unicode.IsPrint(r):
		// This includes escape codes and bidirectional overrides.
		return '?', 1
	case unicode.In(r, unicode.Mn, unicode.Me):
		return r, 0
	}
	return r, ansi.StringWidthWc(string(r))
}

// Replace terminal controls in cluster data before styling.
func printable(s string) string {
	return strings.Map(func(r rune) rune {
		r, _ = glyph(r)
		return r
	}, s)
}

// The dependency graph draws on a grid of single bytes.
func ascii(s string) string {
	return strings.Map(func(r rune) rune {
		if r < ' ' || r > '~' {
			return '?'
		}
		return r
	}, s)
}
func cells(s string) int {
	n := 0
	for _, r := range s {
		_, w := glyph(r)
		n += w
	}
	return n
}

// Return the cells from lo up to hi. If a boundary cuts a wide glyph, a space
// replaces the visible half, so that the columns stay aligned.
func cellSlice(s string, lo, hi int) string {
	var out strings.Builder
	x := 0
	for _, r := range s {
		safe, w := glyph(r)
		if x >= hi && (w > 0 || x > hi) {
			break
		}
		if safe >= 0 && x >= lo && x+w <= hi && (w > 0 || x > lo) {
			out.WriteRune(safe)
		} else if overlap := min(x+w, hi) - max(x, lo); overlap > 0 {
			out.WriteString(strings.Repeat(" ", overlap))
		}
		x += w
	}
	return out.String()
}
func pad(s string, w int) string { return s + strings.Repeat(" ", max(0, w-cells(s))) }

// Return the byte position of the rune at cell x.
func byteAt(s string, x int) int {
	n := 0
	for i, r := range s {
		_, w := glyph(r)
		if n+w > x {
			return i
		}
		n += w
	}
	return len(s)
}

// Split printable text into rows of at most w cells.
func wrapCells(s string, w int) []string {
	var rows []string
	start, x := 0, 0
	for i, r := range s {
		_, n := glyph(r)
		if x > 0 && x+n > w {
			rows = append(rows, s[start:i])
			start, x = i, 0
		}
		x += n
	}
	return append(rows, s[start:])
}
