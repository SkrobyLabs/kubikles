package ingressnet

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"kubikles/pkg/ingressproxy"
)

type resolverChange struct {
	path    string
	before  []byte
	existed bool
	after   []byte // nil removes the file
}

// Plan only files bearing this user's exact marker. A foreign resolver or
// symlink is a conflict, never something to back up, overwrite, or later delete.
func planResolvers(dir, marker string, domains []string, port int) ([]resolverChange, error) {
	normalized, err := ingressproxy.NormalizeDomains(domains)
	if len(domains) > 0 && err != nil {
		return nil, err
	}
	if len(domains) > 0 && (port < 1 || port > 65535) {
		return nil, fmt.Errorf("invalid local DNS port")
	}
	if info, err := os.Lstat(dir); err == nil && (!info.IsDir() || info.Mode()&os.ModeSymlink != 0) {
		return nil, fmt.Errorf("resolver directory must be a real directory: %s", dir)
	} else if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	wanted := make(map[string][]byte)
	for _, domain := range normalized {
		wanted[domain] = []byte(fmt.Sprintf("%snameserver 127.0.0.1\nport %d\ntimeout 1\n", marker, port))
	}
	files, err := os.ReadDir(dir)
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	changes := make(map[string]resolverChange)
	for _, file := range files {
		path := filepath.Join(dir, file.Name())
		_, desired := wanted[file.Name()]
		if file.Type()&os.ModeSymlink != 0 || file.IsDir() {
			if desired {
				return nil, fmt.Errorf("resolver already exists and is not a regular file: %s", path)
			}
			continue
		}
		info, err := file.Info()
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			if desired {
				return nil, fmt.Errorf("resolver is not a regular file: %s", path)
			}
			continue
		}
		before, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		owned := strings.HasPrefix(string(before), marker)
		if desired && !owned {
			return nil, fmt.Errorf("DNS resolver %s is owned by another application; choose a different domain or resolve the conflict first", path)
		}
		if owned {
			after := wanted[file.Name()]
			if string(after) != string(before) {
				changes[file.Name()] = resolverChange{path, before, true, after}
			}
		}
		delete(wanted, file.Name())
	}
	for name, after := range wanted {
		changes[name] = resolverChange{path: filepath.Join(dir, name), after: after}
	}
	names := make([]string, 0, len(changes))
	for name := range changes {
		names = append(names, name)
	}
	sort.Strings(names)
	result := make([]resolverChange, 0, len(names))
	for _, name := range names {
		result = append(result, changes[name])
	}
	return result, nil
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'"
}

// resolverScript is self-contained: no privileged process executes code from a
// user-writable script file. Every existing file is compared to the inspected
// snapshot before any mutation. A failed transaction restores completed writes.
func resolverScript(dir string, changes []resolverChange) string {
	if len(changes) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("set -eu\n")
	fmt.Fprintf(&b, "test ! -L %s\nmkdir -p %s\ntest -d %s\n", shellQuote(dir), shellQuote(dir), shellQuote(dir))
	b.WriteString("txn=$(mktemp -d \"${TMPDIR:-/tmp}/kubikles-dns.XXXXXXXX\")\n")
	for i := range changes {
		fmt.Fprintf(&b, "changed%d=0\n", i)
	}
	b.WriteString("rollback() {\n  set +e\n")
	for i := len(changes) - 1; i >= 0; i-- {
		c := changes[i]
		fmt.Fprintf(&b, "  if [ \"$changed%d\" = 1 ]; then\n", i)
		if c.existed {
			fmt.Fprintf(&b, "    mv -f \"$txn/backup%d\" %s\n", i, shellQuote(c.path))
		} else {
			fmt.Fprintf(&b, "    rm -f %s\n", shellQuote(c.path))
		}
		b.WriteString("  fi\n")
	}
	b.WriteString("  rm -rf \"$txn\"\n}\ntrap 'rollback' EXIT\ntrap 'exit 1' HUP INT TERM\n")
	for i, c := range changes {
		fmt.Fprintf(&b, "test ! -L %s\n", shellQuote(c.path))
		if c.existed {
			fmt.Fprintf(&b, "printf '%%s' %s > \"$txn/expected%d\"\ntest -f %s\ncmp -s %s \"$txn/expected%d\"\ncp -p %s \"$txn/backup%d\"\n",
				shellQuote(string(c.before)), i, shellQuote(c.path), shellQuote(c.path), i, shellQuote(c.path), i)
		} else {
			fmt.Fprintf(&b, "test ! -e %s\n", shellQuote(c.path))
		}
		if c.after != nil {
			fmt.Fprintf(&b, "printf '%%s' %s > \"$txn/new%d\"\nchmod 644 \"$txn/new%d\"\n", shellQuote(string(c.after)), i, i)
		}
	}
	for i, c := range changes {
		if c.after == nil {
			fmt.Fprintf(&b, "rm -f %s\n", shellQuote(c.path))
		} else {
			fmt.Fprintf(&b, "mv -f \"$txn/new%d\" %s\n", i, shellQuote(c.path))
		}
		fmt.Fprintf(&b, "changed%d=1\n", i)
	}
	b.WriteString("trap - EXIT HUP INT TERM\nrm -rf \"$txn\"\n")
	return b.String()
}
