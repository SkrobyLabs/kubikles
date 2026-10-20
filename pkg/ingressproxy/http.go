package ingressproxy

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httputil"
)

func (e *Engine) serveHTTP(w http.ResponseWriter, request *http.Request) {
	host := requestHostname(request.Host)
	state := e.table.Load().lookup(host)
	if state == nil {
		http.Error(w, "No ingress forwarding route for this hostname", http.StatusNotFound)
		return
	}
	if state.route.HTTPBackend == "" {
		http.Error(w, "HTTP forwarding is unavailable for this hostname", http.StatusBadGateway)
		return
	}
	if !state.backendAvailable(state.route.HTTPBackend) {
		http.Error(w, "Ingress forwarding backend is not ready", http.StatusServiceUnavailable)
		return
	}
	if conn, ok := request.Context().Value(clientConnectionKey{}).(net.Conn); ok {
		if !state.connections.add(conn) {
			http.Error(w, "Ingress forwarding stopped", http.StatusServiceUnavailable)
			return
		}
		defer state.connections.remove(conn)
	}
	ctx, cancel := context.WithCancel(request.Context())
	stop := context.AfterFunc(state.ctx, cancel)
	defer stop()
	defer cancel()
	proxy := &httputil.ReverseProxy{
		Director: func(out *http.Request) {
			out.URL.Scheme = "http"
			out.URL.Host = state.route.HTTPBackend
			// Keep the original Host for the ingress controller's own routing.
			out.Host = request.Host
		},
		Transport: state.transport,
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			if errors.Is(err, errBackendUnavailable) {
				http.Error(w, "Ingress forwarding backend is not ready", http.StatusServiceUnavailable)
				return
			}
			http.Error(w, "Ingress forwarding backend is unavailable", http.StatusBadGateway)
		},
	}
	proxy.ServeHTTP(w, request.WithContext(ctx))
}
