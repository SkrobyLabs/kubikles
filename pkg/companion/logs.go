package companion

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"unicode/utf8"

	"kubikles/pkg/k8s"

	v1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	validation "k8s.io/apimachinery/pkg/util/validation"
)

const (
	logTailLines    int64 = 200
	logHistoryBytes int64 = 1 << 20
	logLineBytes          = 1 << 20
	logFrameBytes         = 64 << 10
)

type podLogQuery struct {
	context, namespace, name, uid, container string
	follow                                   bool
	previous                                 bool
}

func (e *serviceEpoch) handlePodLogs(w http.ResponseWriter, r *http.Request) {
	query, ok := podLogsQuery(w, r)
	if !ok {
		return
	}
	var release func()
	if query.follow {
		var err error
		release, err = acquireStream(r.Context())
		if err != nil {
			writeAPIError(w, http.StatusTooManyRequests, "capacity", "stream capacity is reached", true)
			return
		}
		defer release()
	}
	clients, ctx, cancel, ok := e.routeClient(w, r, query.context)
	if !ok {
		return
	}
	defer cancel()
	if query.follow {
		e.streamPodLogs(w, r.WithContext(ctx), clients, query)
		return
	}
	e.historyPodLogs(w, r.WithContext(ctx), clients, query)
}

func podLogsQuery(w http.ResponseWriter, r *http.Request) (podLogQuery, bool) {
	q := r.URL.Query()
	allowed := map[string]bool{"context": true, "namespace": true, "name": true, "uid": true, "container": true, "previous": true, "follow": true}
	for key, values := range q {
		if !allowed[key] || len(values) != 1 {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
			return podLogQuery{}, false
		}
	}
	get := func(key string, max int) (string, bool) {
		value, present := q[key]
		if !present || value[0] == "" || len(value[0]) > max || invalidQueryTarget(key, value[0]) {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
			return "", false
		}
		return value[0], true
	}
	contextName, ok := get("context", 1024)
	if !ok || validateContext(contextName) != nil {
		if ok {
			writeAPIError(w, http.StatusBadRequest, "unsupported_context", "context is not available", false)
		}
		return podLogQuery{}, false
	}
	namespace, ok := get("namespace", 253)
	if !ok || len(validation.IsDNS1123Label(namespace)) != 0 {
		if ok {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		}
		return podLogQuery{}, false
	}
	name, ok := get("name", 253)
	if !ok || len(validation.IsDNS1123Subdomain(name)) != 0 {
		if ok {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		}
		return podLogQuery{}, false
	}
	uid, ok := get("uid", 512)
	if !ok {
		return podLogQuery{}, false
	}
	container, ok := get("container", 253)
	if !ok || len(validation.IsDNS1123Label(container)) != 0 {
		if ok {
			writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		}
		return podLogQuery{}, false
	}
	previous := q.Get("previous")
	if previous != "" && previous != "false" && previous != "true" {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		return podLogQuery{}, false
	}
	follow := q.Get("follow")
	if follow != "" && follow != "false" && follow != "true" {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "request parameters are invalid", false)
		return podLogQuery{}, false
	}
	if previous == "true" && follow == "true" {
		writeAPIError(w, http.StatusBadRequest, "invalid_input", "previous logs cannot be followed", false)
		return podLogQuery{}, false
	}
	return podLogQuery{context: contextName, namespace: namespace, name: name, uid: uid, container: container, follow: follow == "true", previous: previous == "true"}, true
}

func (e *serviceEpoch) historyPodLogs(w http.ResponseWriter, r *http.Request, clients *k8s.CompanionClients, query podLogQuery) {
	body, ok := openCheckedLogStream(w, r.Context(), clients, query)
	if !ok {
		return
	}
	defer body.Close()
	history, err := readLogHistory(body)
	if err != nil {
		writeLogError(w, r.Context(), err)
		return
	}
	// A final identity check detects a replacement observed while history was read.
	if err := checkLogTarget(r.Context(), clients, query); err != nil {
		writeLogTargetError(w, r.Context(), err)
		return
	}
	writeJSON(w, r.Context(), http.StatusOK, map[string]PodLogHistory{"data": history})
}

func (e *serviceEpoch) streamPodLogs(w http.ResponseWriter, r *http.Request, clients *k8s.CompanionClients, query podLogQuery) {
	body, ok := openCheckedLogStream(w, r.Context(), clients, query)
	if !ok {
		return
	}
	defer body.Close()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Connection", "keep-alive")
	controller := http.NewResponseController(w)
	if err := writeLogEvent(w, r.Context(), controller, "status", PodLogStatus{State: "streaming", Message: "Showing recent logs; reconnects may contain gaps or overlap."}); err != nil {
		return
	}
	reader := bufio.NewReaderSize(body, logFrameBytes)
	for {
		line, truncated, err := readOneLogLine(reader)
		if err != nil {
			if errors.Is(err, io.EOF) {
				_ = writeLogEvent(w, r.Context(), controller, "status", PodLogStatus{State: "ended", Message: "The log stream ended."})
				return
			}
			_ = writeLogEvent(w, r.Context(), controller, "error", APIError{Code: "cluster_unavailable", Message: "log stream is unavailable", Retryable: true})
			return
		}
		if err := writeLogLine(w, r.Context(), controller, line, truncated); err != nil {
			return
		}
	}
}

func openCheckedLogStream(w http.ResponseWriter, ctx context.Context, clients *k8s.CompanionClients, query podLogQuery) (io.ReadCloser, bool) {
	if err := checkLogTarget(ctx, clients, query); err != nil {
		writeLogTargetError(w, ctx, err)
		return nil, false
	}
	options := &v1.PodLogOptions{Container: query.container, TailLines: ptr(logTailLines), Follow: query.follow, Previous: query.previous, Timestamps: false}
	if !query.follow {
		options.LimitBytes = ptr(logHistoryBytes)
	}
	body, err := clients.Typed.CoreV1().Pods(query.namespace).GetLogs(query.name, options).Stream(ctx)
	if err != nil {
		writeLogError(w, ctx, err)
		return nil, false
	}
	if err := checkLogTarget(ctx, clients, query); err != nil {
		_ = body.Close()
		writeLogTargetError(w, ctx, err)
		return nil, false
	}
	return body, true
}

var (
	errStaleLogTarget   = errors.New("stale log target")
	errInvalidContainer = errors.New("invalid log container")
)

func checkLogTarget(ctx context.Context, clients *k8s.CompanionClients, query podLogQuery) error {
	pod, err := clients.Typed.CoreV1().Pods(query.namespace).Get(ctx, query.name, metav1.GetOptions{})
	if err != nil {
		return err
	}
	if pod.UID != types.UID(query.uid) {
		return errStaleLogTarget
	}
	for _, container := range append(append([]v1.Container{}, pod.Spec.Containers...), pod.Spec.InitContainers...) {
		if container.Name == query.container {
			return nil
		}
	}
	return errInvalidContainer
}

func writeLogTargetError(w http.ResponseWriter, ctx context.Context, err error) {
	if errors.Is(err, errStaleLogTarget) {
		writeAPIError(w, http.StatusConflict, "stale_resource", "resource has changed", false)
		return
	}
	if errors.Is(err, errInvalidContainer) {
		writeAPIError(w, http.StatusBadRequest, "invalid_container", "container is not available for this pod", false)
		return
	}
	writeLogError(w, ctx, err)
}

func writeLogError(w http.ResponseWriter, ctx context.Context, err error) {
	if ctx.Err() != nil {
		return
	}
	if apierrors.IsNotFound(err) {
		writeAPIError(w, http.StatusNotFound, "resource_not_found", "resource was not found", false)
		return
	}
	if apierrors.IsForbidden(err) || apierrors.IsUnauthorized(err) {
		writeAPIError(w, http.StatusForbidden, "cluster_forbidden", "cluster access is denied", false)
		return
	}
	if apierrors.IsTooManyRequests(err) {
		writeAPIError(w, http.StatusTooManyRequests, "cluster_throttled", "cluster is temporarily busy", true)
		return
	}
	if apierrors.IsBadRequest(err) {
		writeAPIError(w, http.StatusConflict, "container_unavailable", "container logs are unavailable", false)
		return
	}
	writeAPIError(w, http.StatusServiceUnavailable, "cluster_unavailable", "cluster is unavailable", true)
}

// A full history window says nothing about whether individual lines were cut.
// Keep the original line endings so even a final blank line survives the trip.
func readLogHistory(body io.Reader) (PodLogHistory, error) {
	reader := bufio.NewReaderSize(io.LimitReader(body, logHistoryBytes), logFrameBytes)
	var text strings.Builder
	var lines int64
	for lines < logTailLines {
		part, err := reader.ReadSlice('\n')
		text.Write(part)
		if err == nil {
			lines++
		} else if errors.Is(err, io.EOF) {
			break
		} else if !errors.Is(err, bufio.ErrBufferFull) {
			return PodLogHistory{}, err
		}
	}
	atLimit := int64(text.Len()) == logHistoryBytes
	return PodLogHistory{
		Text:              strings.ToValidUTF8(text.String(), "�"),
		Truncated:         lines == logTailLines || atLimit,
		LastLineTruncated: atLimit && !strings.HasSuffix(text.String(), "\n"),
	}, nil
}

// Drain oversized lines through the newline to keep the next line intact.
// A full read buffer by itself does not mean any text has been lost.
func readOneLogLine(reader *bufio.Reader) (string, bool, error) {
	var kept strings.Builder
	truncated := false
	for {
		part, err := reader.ReadSlice('\n')
		if err == nil {
			part = part[:len(part)-1]
		}
		if remaining := logLineBytes - kept.Len(); len(part) > remaining {
			part = part[:remaining]
			truncated = true
		}
		kept.Write(part)
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		if err != nil && !(errors.Is(err, io.EOF) && kept.Len() > 0) {
			return "", false, err
		}
		text := strings.ToValidUTF8(kept.String(), "�")
		// Replacing invalid input can increase its UTF-8 byte count.
		if len(text) > logLineBytes {
			return text[:logSplitIndex(text, logLineBytes)], true, nil
		}
		return text, truncated, nil
	}
}

// The caller has already normalized text to UTF-8 and checked len(text) > limit.
func logSplitIndex(text string, limit int) int {
	for !utf8.RuneStart(text[limit]) {
		limit--
	}
	return limit
}

// Keep each JSON-escaped SSE event within the existing frame limit. The phone
// joins fragments before applying terminal colors or rendering a line.
func writeLogLine(w http.ResponseWriter, ctx context.Context, controller *http.ResponseController, text string, truncated bool) error {
	for len(text) > logFrameBytes {
		end := logSplitIndex(text, logFrameBytes)
		if err := writeLogEvent(w, ctx, controller, "log", PodLogFrame{Text: text[:end], More: true}); err != nil {
			return err
		}
		text = text[end:]
	}
	return writeLogEvent(w, ctx, controller, "log", PodLogFrame{Text: text, Truncated: truncated})
}

func writeLogEvent(w http.ResponseWriter, ctx context.Context, controller *http.ResponseController, event string, payload any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return writeSSE(w, ctx, controller, fmt.Sprintf("event: %s\ndata: %s\n\n", event, data))
}

func ptr(value int64) *int64 { return &value }
