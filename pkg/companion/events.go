package companion

import (
	"context"
	"fmt"
	"net/http"
	"time"
)

func (e *serviceEpoch) handleEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	release, err := acquireStream(r.Context())
	if err != nil {
		writeAPIError(w, http.StatusTooManyRequests, "capacity", "stream capacity is reached", true)
		return
	}
	defer release()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Connection", "keep-alive")
	controller := http.NewResponseController(w)
	if err := writeSSE(w, r.Context(), controller, ": connected\n\n"); err != nil {
		return
	}
	e.changeEventStreams(1)
	defer e.changeEventStreams(-1)
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-ticker.C:
			e.registry.touch(sessionFromContext(r.Context()).session)
			if err := writeSSE(w, r.Context(), controller, fmt.Sprintf(": heartbeat %d\n\n", time.Now().Unix())); err != nil {
				return
			}
		}
	}
}

// Each visible Companion tab opens one event stream. Notify the desktop only
// on the first connection and last disconnect, ignoring retired listeners.
func (e *serviceEpoch) changeEventStreams(delta int) {
	s := e.service
	s.mu.Lock()
	connected := e.eventStreams > 0
	e.eventStreams += delta
	notify := s.statusChanged
	changed := s.active == e && connected != (e.eventStreams > 0)
	s.mu.Unlock()
	if changed && notify != nil {
		notify()
	}
}

// writeSSE writes one bounded session-owned SSE frame and refuses output after
// cancellation. Route owners use it for future event and log streams.
func writeSSE(w http.ResponseWriter, ctx context.Context, controller *http.ResponseController, frame string) error {
	if scope := sessionFromContext(ctx); scope != nil && !scope.alive() {
		return context.Canceled
	}
	// A 64KiB log fragment can expand while JSON escaping. LOG's parser caps the
	// corresponding complete frame at 512KiB before it reaches the browser.
	if len(frame) > 512<<10 {
		return fmt.Errorf("SSE frame exceeds limit")
	}
	scope := sessionFromContext(ctx)
	var output *outputFence
	if registry := registryFromContext(ctx); registry != nil {
		var release func()
		var ok bool
		output, release, ok = registry.beginOutput(scope, controller)
		if !ok {
			return context.Canceled
		}
		defer release()
	}
	if err := controller.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
		return err
	}
	if !outputAllowed(scope, output) {
		return context.Canceled
	}
	if _, err := fmt.Fprint(w, frame); err != nil {
		return err
	}
	return controller.Flush()
}
