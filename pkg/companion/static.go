package companion

import (
	"bytes"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"
)

func (e *serviceEpoch) handleShell(w http.ResponseWriter, r *http.Request) {
	if !e.base(w, r) {
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		methodNotAllowed(w, "GET, HEAD")
		return
	}
	if r.URL.Path == "/companion" {
		http.Redirect(w, r, "/companion/", http.StatusPermanentRedirect)
		return
	}
	if unsafeStaticPath(r) {
		writeAPIError(w, http.StatusNotFound, "not_found", "route is not available", false)
		return
	}
	if r.URL.Path == "/companion/preview" {
		http.Redirect(w, r, "/companion/preview/", http.StatusPermanentRedirect)
		return
	}
	if r.URL.Path == "/companion/preview/" {
		e.serveAsset(w, r, "companion/preview/index.html", "text/html; charset=utf-8")
		return
	}
	if r.URL.Path == "/companion/api" || r.URL.Path == "/companion/api/v1" || strings.HasPrefix(r.URL.Path, "/companion/api/") {
		writeAPIError(w, http.StatusNotFound, "not_found", "route is not available", false)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/companion/")
	if name != "" && strings.Contains(path.Base(name), ".") {
		writeAPIError(w, http.StatusNotFound, "not_found", "route is not available", false)
		return
	}
	e.serveAsset(sameOriginShellWriter{w}, r, "companion/index.html", "text/html; charset=utf-8")
}

// Only the app document can be framed by its same-origin desktop preview.
// Failed responses retain the strict policy installed by base.
type sameOriginShellWriter struct{ http.ResponseWriter }

func (w sameOriginShellWriter) WriteHeader(status int) {
	if status >= 200 && status < 300 {
		w.Header().Set("Content-Security-Policy", strings.Replace(csp, "frame-ancestors 'none'", "frame-ancestors 'self'", 1))
	}
	w.ResponseWriter.WriteHeader(status)
}

func (e *serviceEpoch) handleAsset(w http.ResponseWriter, r *http.Request) {
	if !e.base(w, r) {
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		methodNotAllowed(w, "GET, HEAD")
		return
	}
	if unsafeStaticPath(r) {
		writeAPIError(w, http.StatusNotFound, "not_found", "asset is not available", false)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/")
	if !validAssetName(name) {
		writeAPIError(w, http.StatusNotFound, "not_found", "asset is not available", false)
		return
	}
	e.serveAsset(w, r, name, "")
}

func validAssetName(name string) bool {
	if !strings.HasPrefix(name, "assets/") || strings.Contains(name, "\\") || strings.Contains(strings.ToLower(name), "%2f") || strings.HasSuffix(name, ".map") {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if part == "" || part == "." || part == ".." || strings.HasPrefix(part, ".") {
			return false
		}
	}
	return true
}

func unsafeStaticPath(r *http.Request) bool {
	escaped := strings.ToLower(r.URL.EscapedPath())
	return strings.Contains(escaped, "%2f") || strings.Contains(escaped, "%5c") || strings.Contains(r.URL.Path, "\\")
}

func (e *serviceEpoch) serveAsset(w http.ResponseWriter, r *http.Request, name, contentType string) {
	contents, encoded, err := readCompanionAsset(e.service.assets, name)
	if err != nil {
		writeAPIError(w, http.StatusNotFound, "not_found", "asset is not available", false)
		return
	}
	if contentType == "" {
		// Windows can supply per-machine file associations. With nosniff
		// enabled, a text/plain association prevents the app from booting.
		switch ext := path.Ext(name); ext {
		case ".js", ".mjs":
			contentType = "text/javascript; charset=utf-8"
		case ".css":
			contentType = "text/css; charset=utf-8"
		default:
			contentType = mime.TypeByExtension(ext)
			if contentType == "" {
				contentType = "application/octet-stream"
			}
		}
	}
	w.Header().Set("Content-Type", contentType)
	if encoded {
		w.Header().Set("Content-Encoding", "gzip")
	}
	http.ServeContent(w, r, path.Base(name), time.Time{}, bytes.NewReader(contents))
}

func readCompanionAsset(assets fs.FS, name string) ([]byte, bool, error) {
	for _, prefix := range []string{"", "frontend/dist/"} {
		if contents, err := fs.ReadFile(assets, prefix+name); err == nil {
			return contents, false, nil
		}
		if contents, err := fs.ReadFile(assets, prefix+name+".gz"); err == nil {
			return contents, true, nil
		}
	}
	return nil, false, fs.ErrNotExist
}
