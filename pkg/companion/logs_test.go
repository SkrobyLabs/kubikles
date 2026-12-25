package companion

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestPodLogsRouteUsesExplicitTargetAndHistoryOptions(t *testing.T) {
	var logQueries []string
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		switch r.URL.Path {
		case "/api/v1/namespaces/ns/pods/pod":
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod", "namespace": "ns", "uid": "uid"}, "spec": map[string]any{"containers": []any{map[string]any{"name": "app"}}, "initContainers": []any{map[string]any{"name": "init"}}}})
			return true
		case "/api/v1/namespaces/ns/pods/pod/log":
			logQueries = append(logQueries, r.URL.RawQuery)
			_, _ = w.Write([]byte("one\n\ntwo\n"))
			return true
		}
		return false
	})
	defer server.Close()
	e, mux, origin := resourceRouteEpoch(t, server.URL)
	cookie, _ := pairForTest(t, e, mux, origin)
	request := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/pods/logs?context=ctx&namespace=ns&name=pod&uid=uid&container=app", nil)
	request.Host = origin.Host
	request.AddCookie(cookie)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"text":"one`) || len(logQueries) != 1 {
		t.Fatalf("history status=%d body=%s logs=%v", response.Code, response.Body.String(), logQueries)
	}
	query := logQueries[0]
	for _, want := range []string{"container=app", "tailLines=200", "limitBytes=1048576"} {
		if !strings.Contains(query, want) {
			t.Fatalf("history query %q lacks %q", query, want)
		}
	}
	if strings.Contains(query, "follow=true") {
		t.Fatalf("history query follows: %q", query)
	}
	previous := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/pods/logs?context=ctx&namespace=ns&name=pod&uid=uid&container=app&previous=true", nil)
	previous.Host = origin.Host
	previous.AddCookie(cookie)
	previousWriter := httptest.NewRecorder()
	mux.ServeHTTP(previousWriter, previous)
	if previousWriter.Code != http.StatusOK || len(logQueries) != 2 || !strings.Contains(logQueries[1], "previous=true") || strings.Contains(logQueries[1], "follow=true") {
		t.Fatalf("previous status=%d logs=%v", previousWriter.Code, logQueries)
	}
	follow := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/pods/logs?context=ctx&namespace=ns&name=pod&uid=uid&container=app&follow=true", nil)
	follow.Host = origin.Host
	follow.AddCookie(cookie)
	followWriter := &eventRecorder{ResponseRecorder: httptest.NewRecorder(), flushed: make(chan struct{})}
	mux.ServeHTTP(followWriter, follow)
	if !strings.Contains(followWriter.Body.String(), "event: log") || len(logQueries) != 3 || !strings.Contains(logQueries[2], "follow=true") || strings.Contains(logQueries[2], "limitBytes") {
		t.Fatalf("follow body=%s logs=%v", followWriter.Body.String(), logQueries)
	}

	wrong := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/pods/logs?context=ctx&namespace=ns&name=pod&uid=old&container=app", nil)
	wrong.Host = origin.Host
	wrong.AddCookie(cookie)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, wrong)
	if w.Code != http.StatusConflict || len(logQueries) != 3 {
		t.Fatalf("wrong UID status=%d logs=%v", w.Code, logQueries)
	}
}

func TestPodLogsQueryRejectsAmbiguousAndUnsafeModes(t *testing.T) {
	cases := []string{
		"?context=ctx&context=other&namespace=ns&name=pod&uid=uid&container=app",
		"?context=ctx&namespace=ns&name=pod&uid=&container=app",
		"?context=ctx&namespace=ns&name=pod&uid=uid&container=app&previous=true&follow=true",
		"?context=ctx&namespace=ns&name=pod/exec&uid=uid&container=app",
		"?context=ctx&namespace=ns&name=pod&uid=" + strings.Repeat("u", 513) + "&container=app",
	}
	for _, value := range cases {
		t.Run(value[:min(20, len(value))], func(t *testing.T) {
			writer := httptest.NewRecorder()
			if _, ok := podLogsQuery(writer, httptest.NewRequest(http.MethodGet, "/pods/logs"+value, nil)); ok || writer.Code != http.StatusBadRequest {
				t.Fatalf("query %q accepted: %d %s", value, writer.Code, writer.Body.String())
			}
		})
	}
}

func TestPodLogsQueryAllowsBoundedPreviousHistory(t *testing.T) {
	writer := httptest.NewRecorder()
	query, ok := podLogsQuery(writer, httptest.NewRequest(http.MethodGet, "/pods/logs?context=ctx&namespace=ns&name=pod&uid=uid&container=app&previous=true", nil))
	if !ok || !query.previous || query.follow {
		t.Fatalf("query=%#v ok=%v status=%d", query, ok, writer.Code)
	}
}

func TestPodLogsRouteAuthenticatesAndChecksOriginBeforeClientUse(t *testing.T) {
	e, mux, origin := testEpoch(t)
	path := "/companion/api/v1/pods/logs?context=ctx&namespace=ns&name=pod&uid=uid&container=app"
	unauthenticated := httptest.NewRequest(http.MethodGet, origin.String()+path, nil)
	unauthenticated.Host = origin.Host
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, unauthenticated)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated = %d", response.Code)
	}
	cookie, _ := pairForTest(t, e, mux, origin)
	denied := httptest.NewRequest(http.MethodGet, origin.String()+path, nil)
	denied.Host = origin.Host
	denied.Header.Set("Origin", "https://other.example")
	denied.AddCookie(cookie)
	response = httptest.NewRecorder()
	mux.ServeHTTP(response, denied)
	if response.Code != http.StatusForbidden {
		t.Fatalf("origin denied = %d", response.Code)
	}
}

func TestPodLogFollowRevocationCancelsOnlyThatSessionAndReleasesSlot(t *testing.T) {
	started, cancelled := make(chan struct{}), make(chan struct{})
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		switch r.URL.Path {
		case "/api/v1/namespaces/ns/pods/pod":
			writeKubeJSON(w, map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod", "namespace": "ns", "uid": "uid"}, "spec": map[string]any{"containers": []any{map[string]any{"name": "app"}}}})
			return true
		case "/api/v1/namespaces/ns/pods/pod/log":
			close(started)
			<-r.Context().Done()
			close(cancelled)
			return true
		}
		return false
	})
	defer server.Close()
	e, mux, origin := resourceRouteEpoch(t, server.URL)
	cookieA, sessionA := pairForTest(t, e, mux, origin)
	cookieB, _ := pairForTest(t, e, mux, origin)
	request := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/pods/logs?context=ctx&namespace=ns&name=pod&uid=uid&container=app&follow=true", nil)
	request.Host = origin.Host
	request.AddCookie(cookieA)
	writer := &eventRecorder{ResponseRecorder: httptest.NewRecorder(), flushed: make(chan struct{})}
	done := make(chan struct{})
	go func() { mux.ServeHTTP(writer, request); close(done) }()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("follow did not reach Kubernetes")
	}
	before := writer.Body.Len()
	e.registry.revoke(sessionA.ID)
	select {
	case <-cancelled:
	case <-time.After(time.Second):
		t.Fatal("revocation did not cancel log request")
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("revoked log handler did not return")
	}
	if writer.Body.Len() != before {
		t.Fatalf("revocation wrote an additional frame: %q", writer.Body.String())
	}
	revoked := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/pods/logs?context=ctx&namespace=ns&name=pod&uid=uid&container=app", nil)
	revoked.Host = origin.Host
	revoked.AddCookie(cookieA)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, revoked)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("revoked follow re-entry = %d", w.Code)
	}
	sibling := httptest.NewRequest(http.MethodGet, origin.String()+"/companion/api/v1/contexts", nil)
	sibling.Host = origin.Host
	sibling.AddCookie(cookieB)
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, sibling)
	if w.Code != http.StatusOK {
		t.Fatalf("sibling session = %d", w.Code)
	}
}

func TestPodLogsQuerySelectsBoundedHistoryOrFollow(t *testing.T) {
	base := "?context=ctx&namespace=ns&name=pod&uid=uid&container=app"
	for _, test := range []struct {
		suffix string
		follow bool
	}{{"", false}, {"&follow=false", false}, {"&follow=true", true}} {
		writer := httptest.NewRecorder()
		query, ok := podLogsQuery(writer, httptest.NewRequest(http.MethodGet, "/pods/logs"+base+test.suffix, nil))
		if !ok || query.follow != test.follow {
			t.Fatalf("query=%#v ok=%v", query, ok)
		}
	}
}

func TestLogHistoryPreservesLongLinesAndDistinguishesLimits(t *testing.T) {
	long := strings.Repeat("x", logFrameBytes+10) + " end"
	for _, tt := range []struct {
		name, input, want string
		bounded, partial  bool
	}{
		{"one long line", "one\n\n" + long + "\nlast\nfinal\xff", "one\n\n" + long + "\nlast\nfinal�", false, false},
		{"blank line", "\n", "\n", false, false},
		{"line count", strings.Repeat("x\n", 201), strings.Repeat("x\n", 200), true, false},
		{"byte count", strings.Repeat("x", int(logHistoryBytes)+1), strings.Repeat("x", int(logHistoryBytes)), true, true},
		{"whole line at byte limit", strings.Repeat("x", int(logHistoryBytes)-1) + "\n", strings.Repeat("x", int(logHistoryBytes)-1) + "\n", true, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := readLogHistory(strings.NewReader(tt.input))
			if err != nil || got.Text != tt.want || got.Truncated != tt.bounded || got.LastLineTruncated != tt.partial {
				t.Fatalf("length=%d bounded=%v partial=%v err=%v", len(got.Text), got.Truncated, got.LastLineTruncated, err)
			}
		})
	}
}

func TestFollowRetainsLongLinesAndDrainsOnlyOversizedRemainders(t *testing.T) {
	exact := strings.Repeat("a", logFrameBytes)
	oversized := strings.Repeat("b", logLineBytes)
	reader := bufio.NewReaderSize(strings.NewReader(exact+"\n"+oversized+"\n"+oversized+"discard\n\nlast\xff"), logFrameBytes)
	for i, want := range []string{exact, oversized, oversized, "", "last�"} {
		got, truncated, err := readOneLogLine(reader)
		if err != nil || got != want || truncated != (i == 2) {
			t.Fatalf("line %d length=%d truncated=%v err=%v", i, len(got), truncated, err)
		}
	}
	if _, _, err := readOneLogLine(reader); err != io.EOF {
		t.Fatalf("expected EOF, got %v", err)
	}
}

func TestFollowSplitsLongLinesAtUTF8BoundariesWithinSSELimit(t *testing.T) {
	writer := &eventRecorder{ResponseRecorder: httptest.NewRecorder(), flushed: make(chan struct{})}
	line := strings.Repeat("<", logFrameBytes-1) + "😀\x1b[32mend"
	if err := writeLogLine(writer, context.Background(), http.NewResponseController(writer), line, true); err != nil {
		t.Fatal(err)
	}
	frames := strings.Split(strings.TrimSuffix(writer.Body.String(), "\n\n"), "\n\n")
	if len(frames) != 2 {
		t.Fatalf("got %d frames", len(frames))
	}
	var text string
	for i, frame := range frames {
		var data PodLogFrame
		if err := json.Unmarshal([]byte(strings.TrimPrefix(frame, "event: log\ndata: ")), &data); err != nil {
			t.Fatal(err)
		}
		if len(data.Text) > logFrameBytes || data.More != (i == 0) || data.Truncated != (i == 1) {
			t.Fatalf("frame %d length=%d more=%v truncated=%v", i, len(data.Text), data.More, data.Truncated)
		}
		text += data.Text
	}
	if text != line {
		t.Fatal("reassembled text changed")
	}
}

func TestLogSSEEncodingKeepsWorkloadTextInJSON(t *testing.T) {
	writer := &eventRecorder{ResponseRecorder: httptest.NewRecorder(), flushed: make(chan struct{})}
	if err := writeLogEvent(writer, context.Background(), http.NewResponseController(writer), "log", PodLogFrame{Text: "x\n event: error", Truncated: false}); err != nil {
		t.Fatal(err)
	}
	body := writer.Body.String()
	if !strings.Contains(body, `event: log`) || strings.Contains(body, "\nevent: error") || !strings.Contains(body, `\n`) {
		t.Fatalf("unsafe frame %q", body)
	}
}
