package companion

import (
	"compress/gzip"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/http/httpguts"
)

const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"

func (e *serviceEpoch) registerRoutes(mux *http.ServeMux) {
	// registerRoutes is deliberately package-local. Later companion owners extend
	// this fixed mux only with documented A3 endpoints and protected wrappers.
	mux.HandleFunc("/companion/api/v1/pair", e.handlePair)
	mux.Handle("/companion/api/v1/session", e.authenticated(http.MethodGet, http.HandlerFunc(e.handleSession)))
	mux.Handle("/companion/api/v1/logout", e.authenticated(http.MethodPost, http.HandlerFunc(e.handleLogout)))
	mux.Handle("/companion/api/v1/events", e.authenticated(http.MethodGet, http.HandlerFunc(e.handleEvents)))
	e.registerResourceRoutes(mux)
	e.registerActionRoutes(mux)
	mux.Handle(companionAPI+"/resource-events", e.authenticated(http.MethodGet, resourceDiagnostics(http.HandlerFunc(e.handleResourceEvents))))
	mux.Handle("/companion/api/v1/pods/logs", e.authenticated(http.MethodGet, http.HandlerFunc(e.handlePodLogs)))
	e.registerEvictionRoutes(mux)
	mux.HandleFunc("/companion/api/v1/", e.handleAPINotFound)
	mux.HandleFunc("/assets/", e.handleAsset)
	mux.HandleFunc("/companion/", e.handleShell)
	mux.HandleFunc("/companion", e.handleShell)
}

func (e *serviceEpoch) base(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", csp)
	if r.Host != e.origin.Host {
		writeAPIError(w, http.StatusMisdirectedRequest, "invalid_host", "request host is not available", false)
		return false
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site == "cross-site" || site == "same-site" {
		writeAPIError(w, http.StatusForbidden, "origin_denied", "request origin is not allowed", false)
		return false
	}
	return true
}

func (e *serviceEpoch) handlePair(w http.ResponseWriter, r *http.Request) {
	if !e.base(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		methodNotAllowed(w, http.MethodPost)
		return
	}
	if !e.exactOrigin(r, true) {
		writeAPIError(w, http.StatusForbidden, "origin_denied", "request origin is not allowed", false)
		return
	}
	if token, present, valid := companionCookie(r, cookieName); !valid {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request credentials are ambiguous", false)
		return
	} else if present && e.registry.authenticate(token) != nil {
		writeAPIError(w, http.StatusConflict, "already_paired", "browser already has a companion session", false)
		return
	}
	if err := e.registry.admitPair(r.RemoteAddr); err != nil {
		if errors.Is(err, errRateLimit) {
			w.Header().Set("Retry-After", "60")
			writeAPIError(w, http.StatusTooManyRequests, "rate_limited", "too many pairing attempts", true)
		} else {
			writeAPIError(w, http.StatusTooManyRequests, "capacity", "companion capacity is reached", true)
		}
		return
	}
	var input struct {
		Invitation string
		Label      string
	}
	if !decodePairJSON(w, r, &input) {
		return
	}
	session, credential, err := e.registry.exchange(input.Invitation, input.Label, r.UserAgent())
	if err != nil {
		switch {
		case errors.Is(err, errCapacity):
			writeAPIError(w, http.StatusTooManyRequests, "capacity", "companion capacity is reached", true)
		case errors.Is(err, errEntropy), errors.Is(err, errPairingStorage):
			writeAPIError(w, http.StatusServiceUnavailable, "unavailable", "companion is temporarily unavailable", true)
		default:
			writeAPIError(w, http.StatusGone, "invitation_unavailable", "pairing invitation is unavailable", false)
		}
		return
	}
	setSessionCookie(w, credential, e.registry.now())
	writeJSON(w, r.Context(), http.StatusOK, map[string]SessionInfo{"data": e.sessionInfo(session)})
}

func (e *serviceEpoch) authenticated(allowedMethod string, next http.Handler) http.Handler {
	// authenticated is the only request boundary for session-owned future data
	// routes. It attaches a cancellation-aware, non-secret request scope.
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !e.base(w, r) {
			return
		}
		if r.Method != allowedMethod {
			methodNotAllowed(w, allowedMethod)
			return
		}
		if r.Header.Get("Authorization") != "" {
			writeAPIError(w, http.StatusUnauthorized, "unauthenticated", "session is unavailable", false)
			return
		}
		if !e.exactOrigin(r, isWriteMethod(r.Method)) {
			writeAPIError(w, http.StatusForbidden, "origin_denied", "request origin is not allowed", false)
			return
		}
		token, present, valid := companionCookie(r, cookieName)
		if !present || !valid {
			if r.URL.Path == "/companion/api/v1/logout" {
				clearSessionCookie(w)
			}
			writeAPIError(w, http.StatusUnauthorized, "unauthenticated", "session is unavailable", false)
			return
		}
		session := e.registry.authenticate(token)
		if session == nil {
			if r.URL.Path == "/companion/api/v1/logout" {
				clearSessionCookie(w)
			}
			writeAPIError(w, http.StatusUnauthorized, "unauthenticated", "session is unavailable", false)
			return
		}
		if isWriteMethod(r.Method) && !e.registry.validateCSRF(session, r.Header.Get("X-Companion-CSRF")) {
			writeAPIError(w, http.StatusForbidden, "csrf_denied", "request is not allowed", false)
			return
		}
		// Renew on successful browser session checks only. The desktop registry
		// remains authoritative even if the browser keeps the cookie longer.
		if r.Method == http.MethodGet && r.URL.Path == "/companion/api/v1/session" {
			if renewed := e.registry.renewCookie(session); !renewed.IsZero() {
				setSessionCookie(w, token, renewed)
			}
		}
		ctx, cancel := mergeContexts(r.Context(), session.ctx)
		scope := &requestScope{session: session, ctx: ctx, stop: cancel, registry: e.registry}
		defer cancel()
		next.ServeHTTP(w, r.WithContext(context.WithValue(context.WithValue(ctx, sessionContextKey{}, scope), registryContextKey{}, e.registry)))
	})
}

// Report the same public leaf certificate fingerprint shown in Link phone.
// Keep private trust material and session cookies out of the response.
func (e *serviceEpoch) sessionInfo(session *companionSession) SessionInfo {
	info := e.registry.sessionInfo(session)
	info.ServerFingerprint = e.serverIdentity.Fingerprint
	return info
}

func (e *serviceEpoch) handleSession(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	scope := sessionFromContext(r.Context())
	writeJSON(w, r.Context(), http.StatusOK, map[string]SessionInfo{"data": e.sessionInfo(scope.session)})
}

func (e *serviceEpoch) handleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		methodNotAllowed(w, http.MethodPost)
		return
	}
	var body struct{}
	if !decodeJSON(w, r, &body) {
		return
	}
	scope := sessionFromContext(r.Context())
	if err := e.registry.revoke(scope.ID()); err != nil {
		writeAPIError(w, http.StatusServiceUnavailable, "unavailable", "logout could not be saved. Try again", true)
		return
	}
	clearSessionCookie(w)
	w.WriteHeader(http.StatusNoContent)
}

func (e *serviceEpoch) handleAPINotFound(w http.ResponseWriter, r *http.Request) {
	if !e.base(w, r) {
		return
	}
	writeAPIError(w, http.StatusNotFound, "not_found", "route is not available", false)
}

func (e *serviceEpoch) exactOrigin(r *http.Request, required bool) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return !required
	}
	if origin == "null" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(origin), []byte(e.origin.String())) == 1
}
func isWriteMethod(method string) bool {
	return method != http.MethodGet && method != http.MethodHead && method != http.MethodOptions
}

func mergeContexts(first, second context.Context) (context.Context, func()) {
	ctx, cancel := context.WithCancel(first)
	stop := context.AfterFunc(second, cancel)
	return ctx, func() { stop(); cancel() }
}

func decodeJSON(w http.ResponseWriter, r *http.Request, target any) bool {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeAPIError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "JSON content is required", false)
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBody)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		if strings.Contains(err.Error(), "http: request body too large") {
			writeAPIError(w, http.StatusRequestEntityTooLarge, "payload_too_large", "request is too large", false)
		} else {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request JSON is invalid", false)
		}
		return false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request JSON is invalid", false)
		return false
	}
	return true
}

func decodePairJSON(w http.ResponseWriter, r *http.Request, target *struct {
	Invitation string
	Label      string
}) bool {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeAPIError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "JSON content is required", false)
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBody)
	decoder := json.NewDecoder(r.Body)
	token, err := decoder.Token()
	if err != nil || token != json.Delim('{') {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request JSON is invalid", false)
		return false
	}
	seen := make(map[string]bool, 2)
	for decoder.More() {
		name, tokenErr := decoder.Token()
		if tokenErr != nil {
			err = tokenErr
			break
		}
		field, ok := name.(string)
		if !ok || seen[field] {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request JSON is invalid", false)
			return false
		}
		seen[field] = true
		switch field {
		case "invitation":
			err = decoder.Decode(&target.Invitation)
		case "label":
			err = decoder.Decode(&target.Label)
		default:
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request JSON is invalid", false)
			return false
		}
		if err != nil {
			break
		}
	}
	if err == nil {
		_, err = decoder.Token()
	}
	if err == nil {
		var extra any
		err = decoder.Decode(&extra)
		if errors.Is(err, io.EOF) {
			return true
		}
	}
	if strings.Contains(fmt.Sprint(err), "http: request body too large") {
		writeAPIError(w, http.StatusRequestEntityTooLarge, "payload_too_large", "request is too large", false)
	} else {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request JSON is invalid", false)
	}
	return false
}

func writeJSON(w http.ResponseWriter, ctx context.Context, status int, body any) {
	writeJSONResponse(w, ctx, status, body, false)
}

var collectionWriters = sync.Pool{New: func() any {
	writer, _ := gzip.NewWriterLevel(nil, gzip.BestSpeed)
	return writer
}}

// Only opt in for successful list responses. Credentials, details, actions,
// errors and log streams all keep their existing response encoding.
func writeCollectionJSON(w http.ResponseWriter, r *http.Request, count int, data any) {
	w.Header().Add("Vary", "Accept-Encoding")
	// Browsers advertise the bare token. Fall back to plain JSON for small
	// collections or qualified tokens (including gzip;q=0).
	compress := count >= 16 && httpguts.HeaderValuesContainsToken(r.Header.Values("Accept-Encoding"), "gzip")
	writeJSONResponse(w, r.Context(), http.StatusOK, map[string]any{"data": data}, compress)
}

func writeJSONResponse(w http.ResponseWriter, ctx context.Context, status int, body any, compress bool) {
	select {
	case <-ctx.Done():
		return
	default:
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	controller := http.NewResponseController(w)
	scope := sessionFromContext(ctx)
	registry := registryFromContext(ctx)
	var output *outputFence
	if registry != nil {
		var release func()
		var ok bool
		output, release, ok = registry.beginOutput(scope, controller)
		if !ok {
			return
		}
		defer release()
	}
	_ = controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
	if !outputAllowed(scope, output) {
		return
	}
	if compress {
		w.Header().Set("Content-Encoding", "gzip")
	}
	w.WriteHeader(status)
	if !outputAllowed(scope, output) {
		return
	}
	if !compress {
		_ = json.NewEncoder(w).Encode(body)
		return
	}
	writer := collectionWriters.Get().(*gzip.Writer)
	writer.Reset(w)
	_ = json.NewEncoder(writer).Encode(body)
	if outputAllowed(scope, output) {
		_ = writer.Close()
	}
	writer.Reset(nil)
	collectionWriters.Put(writer)
}

func writeAPIError(w http.ResponseWriter, status int, code, message string, retryable bool) {
	if diagnostic, ok := w.(interface{ companionError(string) }); ok {
		diagnostic.companionError(code)
	}
	writeJSON(w, context.Background(), status, map[string]APIError{"error": {Code: code, Message: message, Retryable: retryable}})
}
func methodNotAllowed(w http.ResponseWriter, allowed string) {
	w.Header().Set("Allow", allowed)
	writeAPIError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method is not allowed", false)
}

func companionCookie(r *http.Request, name string) (value string, present, valid bool) {
	count := 0
	for _, c := range r.Cookies() {
		if c.Name == name {
			value = c.Value
			count++
		}
	}
	if count == 0 {
		return "", false, true
	}
	return value, true, count == 1 && value != ""
}

func setSessionCookie(w http.ResponseWriter, credential string, now time.Time) {
	http.SetCookie(w, &http.Cookie{
		Name: cookieName, Value: credential, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode,
		MaxAge: int(sessionCookieLifetime / time.Second), Expires: now.UTC().Add(sessionCookieLifetime),
	})
}

func clearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: "", Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: -1, Expires: time.Unix(1, 0)})
}
