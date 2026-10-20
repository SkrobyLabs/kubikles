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
	logLineBytes          = 64 << 10
	logReaderBuffer       = 64 << 10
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
	lines, truncated, err := readLogLines(body, logHistoryBytes, logTailLines)
	if err != nil {
		writeLogError(w, r.Context(), err)
		return
	}
	// A final identity check detects a replacement observed while history was read.
	if err := checkLogTarget(r.Context(), clients, query); err != nil {
		writeLogTargetError(w, r.Context(), err)
		return
	}
	writeJSON(w, r.Context(), http.StatusOK, map[string]PodLogHistory{"data": {Text: strings.Join(lines, "\n"), Truncated: truncated}})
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
	reader := bufio.NewReaderSize(body, logReaderBuffer)
	for {
		line, complete, ended, _, err := readOneLogLine(reader)
		if err != nil {
			if errors.Is(err, io.EOF) {
				_ = writeLogEvent(w, r.Context(), controller, "status", PodLogStatus{State: "ended", Message: "The log stream ended."})
				return
			}
			_ = writeLogEvent(w, r.Context(), controller, "error", APIError{Code: "cluster_unavailable", Message: "log stream is unavailable", Retryable: true})
			return
		}
		if ended {
			_ = writeLogEvent(w, r.Context(), controller, "status", PodLogStatus{State: "ended", Message: "The log stream ended."})
			return
		}
		if err := writeLogEvent(w, r.Context(), controller, "log", PodLogFrame{Text: line, Truncated: !complete}); err != nil {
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

func readLogLines(body io.Reader, byteLimit int64, lineLimit int64) ([]string, bool, error) {
	reader := bufio.NewReaderSize(body, logReaderBuffer)
	lines := make([]string, 0, lineLimit)
	var raw int64
	truncated := false
	for int64(len(lines)) < lineLimit {
		line, complete, ended, rawBytes, err := readOneLogLine(reader)
		if err != nil && !errors.Is(err, io.EOF) {
			return nil, false, err
		}
		if ended && errors.Is(err, io.EOF) && rawBytes == 0 {
			return lines, truncated, nil
		}
		raw += rawBytes
		if raw > byteLimit {
			return lines, true, nil
		}
		lines = append(lines, line)
		truncated = truncated || !complete
		if ended {
			return lines, truncated, nil
		}
	}
	return lines, true, nil
}

// readOneLogLine never retains more than logLineBytes of a logical line. It
// drains the rest through the newline so a hostile line cannot grow memory.
func readOneLogLine(reader *bufio.Reader) (string, bool, bool, int64, error) {
	var kept []byte
	complete := true
	var raw int64
	for {
		part, err := reader.ReadSlice('\n')
		raw += int64(len(part))
		if len(part) > 0 {
			if len(kept) < logLineBytes {
				remaining := logLineBytes - len(kept)
				if len(part) > remaining {
					kept = append(kept, part[:remaining]...)
					complete = false
				} else {
					kept = append(kept, part...)
				}
			} else {
				complete = false
			}
		}
		switch {
		case err == nil:
			return strings.TrimSuffix(strings.ToValidUTF8(string(kept), "�"), "\n"), complete, false, raw, nil
		case errors.Is(err, bufio.ErrBufferFull):
			complete = false
			continue
		case errors.Is(err, io.EOF):
			if len(kept) == 0 {
				return "", complete, true, raw, io.EOF
			}
			return strings.ToValidUTF8(string(kept), "�"), complete, true, raw, nil
		default:
			return "", complete, true, raw, err
		}
	}
}

func writeLogEvent(w http.ResponseWriter, ctx context.Context, controller *http.ResponseController, event string, payload any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return writeSSE(w, ctx, controller, fmt.Sprintf("event: %s\ndata: %s\n\n", event, data))
}

func ptr(value int64) *int64 { return &value }
