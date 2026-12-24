package main

import (
	"cmp"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	v1 "k8s.io/api/core/v1"
	quantity "k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

type column struct {
	key   string
	width int
}

func (r row) value(key string) string {
	switch key {
	case "Name":
		return r.name
	case "Namespace":
		return r.ns
	}
	for _, f := range r.fields {
		if f.title == key {
			return f.value
		}
	}
	return "-"
}
func compare(a, b row, key string) int {
	x, y := a.value(key), b.value(key)
	if key == "Age" {
		p, q := a.created(), b.created()
		if !p.IsZero() && !q.IsZero() {
			return q.Compare(p)
		}
	}
	if key == "CPU" || key == "Memory" {
		u, e := quantity.ParseQuantity(x)
		v, f := quantity.ParseQuantity(y)
		if e == nil && f == nil {
			return u.Cmp(v)
		}
	}
	if key != "Name" && key != "Namespace" {
		u, e := strconv.ParseFloat(strings.SplitN(x, "/", 2)[0], 64)
		v, f := strconv.ParseFloat(strings.SplitN(y, "/", 2)[0], 64)
		if e == nil && f == nil {
			return cmp.Compare(u, v)
		}
		if e == nil {
			return -1
		}
		if f == nil {
			return 1
		}
		p, ok := humanDuration(x)
		q, valid := humanDuration(y)
		if ok && valid {
			return cmp.Compare(p, q)
		}
		if ok {
			return -1
		}
		if valid {
			return 1
		}
	}
	return strings.Compare(x, y)
}

func (r row) created() time.Time {
	switch obj := r.object.(type) {
	case *v1.Pod:
		return obj.CreationTimestamp.Time
	case map[string]any:
		return (&unstructured.Unstructured{Object: obj}).GetCreationTimestamp().Time
	}
	return time.Time{}
}

var durationUnits = map[byte]time.Duration{'s': time.Second, 'm': time.Minute, 'h': time.Hour, 'd': 24 * time.Hour, 'y': 365 * 24 * time.Hour}

// Parse the short form that the API server prints, such as 10d or 3h20m.
func humanDuration(s string) (time.Duration, bool) {
	var total time.Duration
	for rest := s; rest != ""; {
		i := strings.IndexFunc(rest, func(r rune) bool { return r < '0' || r > '9' })
		if i < 1 {
			return 0, false
		}
		n, err := strconv.Atoi(rest[:i])
		unit, ok := durationUnits[rest[i]]
		if err != nil || !ok {
			return 0, false
		}
		total += time.Duration(n) * unit
		rest = rest[i+1:]
	}
	return total, s != ""
}
func (m model) columns(w int) []column {
	cols := []column{{"Name", w}}
	if len(m.rows) == 0 {
		return cols
	}
	minName := max(10, min(w/3, 32))
	if w >= 58 && w < 68 {
		minName = 18
	}
	if w < 50 {
		minName = 10
	}
	add := func(key string, size int) {
		if cols[0].width-size >= minName {
			cols[0].width -= size
			cols = append(cols, column{key, size})
		}
	}
	if m.namespace == "*" && m.rows[0].ns != "" {
		add("Namespace", min(18, w/5))
	}
	for _, f := range m.rows[0].fields {
		if m.hidden[m.kind][f.title] {
			continue
		}
		size := min(22, max(8, len(f.title)+2))
		switch f.title {
		case "Ready":
			size = 7
		case "Age", "CPU":
			size = 7
		case "Restarts":
			size = 7
		case "Status":
			size = min(19, max(7, cols[0].width-minName))
		case "Node":
			size = 22
		case "IP":
			size = 17
		default:
			for _, r := range m.rows[:min(40, len(m.rows))] {
				size = max(size, min(22, cells(r.value(f.title))+2))
			}
		}
		add(f.title, size)
	}
	// Share spare space between columns on wide screens. Sample the current
	// viewport as well as the first rows so long namespaces remain readable.
	if len(cols) > 1 && cols[0].width > 48 {
		rows := m.rows[min(m.top, len(m.rows)):min(len(m.rows), m.top+m.capacity())]
		nameWidth := 48
		for _, r := range rows {
			nameWidth = max(nameWidth, len(r.name)+3)
		}
		for i := 1; i < len(cols); i++ {
			if cols[0].width <= nameWidth {
				break
			}
			c := &cols[i]
			want := c.width
			for _, r := range rows {
				want = max(want, min(66, cells(r.value(c.key))+2))
			}
			extra := min(want-c.width, cols[0].width-nameWidth)
			c.width += extra
			cols[0].width -= extra
		}
		if extra := max(0, cols[0].width-nameWidth); extra > 0 {
			for i := 1; i < len(cols); i++ {
				pad := extra / (len(cols) - i)
				cols[i].width += pad
				cols[0].width -= pad
				extra -= pad
			}
		}
	}
	return cols
}
func (m model) renderCells(cols []column, r *row, style string) string {
	var out strings.Builder
	for _, col := range cols {
		s := col.key
		if s == "Restarts" {
			s = "Rest"
		}
		color := style
		if r != nil {
			s = r.value(col.key)
			if col.key == "Status" && m.kind == "Pods" {
				color += ";32"
				if r.unhealthy {
					color = style + ";31"
					if r.status == "Pending" || r.status == "Terminating" {
						color = style + ";33"
					}
				}
			}
		} else if col.key == m.sortCol {
			color = "1;33"
			if m.reverse {
				s += "v"
			} else {
				s += "^"
			}
		}
		out.WriteString(cell(color, " "+s, col.width))
	}
	return out.String()
}
func (m *model) cycleSort() {
	if len(m.rows) == 0 {
		return
	}
	keys := []string{"Name"}
	if m.namespace == "*" {
		keys = append(keys, "Namespace")
	}
	for _, f := range m.rows[0].fields {
		if m.hidden[m.kind][f.title] {
			continue
		}
		keys = append(keys, f.title)
	}
	m.sortCol = keys[(slices.Index(keys, m.sortCol)+1)%len(keys)]
	m.reverse = false
	m.applyFilter()
	m.notice = fmt.Sprintf("Sort by %s  s next column  S reverse", m.sortCol)
}
