package companion

import (
	"net/http"
	"time"

	"kubikles/pkg/debug"
)

// Only wraps finite, authenticated resource reads, never streaming responses.
func resourceDiagnostics(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !debug.IsEnabled() {
			next.ServeHTTP(w, r)
			return
		}
		fields := map[string]interface{}{"route": r.URL.Path, "method": r.Method}
		for _, key := range []string{"context", "namespace", "group", "version", "resource", "name"} {
			values := r.URL.Query()[key]
			if len(values) == 1 && len(values[0]) <= 1024 && !invalidQueryTarget(key, values[0]) {
				fields[key] = values[0]
			}
		}
		debug.LogK8s("Companion request started", fields)
		started := time.Now()
		response := &diagnosticResponse{ResponseWriter: w}
		next.ServeHTTP(response, r)
		// Logger consumers may retain maps, so do not mutate the start event.
		completed := make(map[string]interface{}, len(fields)+4)
		for key, value := range fields {
			completed[key] = value
		}
		completed["status"] = response.status
		completed["responseWritten"] = response.status != 0
		completed["durationMs"] = time.Since(started).Milliseconds()
		completed["cancelled"] = r.Context().Err() != nil
		if response.code != "" {
			completed["errorCode"] = response.code
		}
		debug.LogK8s("Companion request completed", completed)
	})
}

type diagnosticResponse struct {
	http.ResponseWriter
	status int
	code   string
}

func (w *diagnosticResponse) WriteHeader(status int) {
	w.status = status
	w.ResponseWriter.WriteHeader(status)
}
func (w *diagnosticResponse) companionError(code string) { w.code = code }

func (w *diagnosticResponse) Write(data []byte) (int, error) {
	if w.status == 0 {
		w.WriteHeader(http.StatusOK)
	}
	return w.ResponseWriter.Write(data)
}
