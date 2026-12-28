package companion

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

// TestCompanionAcceptanceJourney composes the owner routes through the real
// temporary TLS listener. Its Kubernetes servers are deliberately synthetic;
// physical cluster semantics remain recorded in the acceptance runbook.
func TestCompanionAcceptanceJourney(t *testing.T) {
	apiA, serverA := newAcceptanceKube(t, "a")
	defer serverA.Close()
	_, serverB := newAcceptanceKube(t, "b")
	defer serverB.Close()
	service, origin := acceptanceService(t, acceptanceKubeClient(t, serverA.URL, serverB.URL))
	certificate := service.active.config.CertificatePath
	phoneA, phoneB := acceptanceHTTPClient(t, certificate), acceptanceHTTPClient(t, certificate)

	unauthenticated := acceptanceRequest(t, &http.Client{Transport: &http.Transport{TLSClientConfig: phoneA.Transport.(*http.Transport).TLSClientConfig}}, http.MethodGet, origin+"/companion/api/v1/resources?context=ctx-a&group=&version=v1&resource=pods&namespace=", "", "")
	if unauthenticated.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated resource status = %d", unauthenticated.StatusCode)
	}
	_ = unauthenticated.Body.Close()
	presented := publicIdentity(unauthenticated.TLS.PeerCertificates[0])
	status := service.Status()
	if status.ServerFingerprint == "" || status.ServerFingerprint != presented.Fingerprint ||
		status.ServerExpiresAt != presented.ExpiresAt.UTC().Format(time.RFC3339) || status.DesktopContext != "ctx-a" {
		t.Fatalf("advertised identity differs from the running listener: %+v", status)
	}
	apiA.mu.Lock()
	callsBeforePair := apiA.calls
	apiA.mu.Unlock()
	if callsBeforePair != 0 {
		t.Fatalf("unauthenticated request reached Kubernetes: %d", callsBeforePair)
	}

	sessionA := pairAcceptanceClient(t, phoneA, service)
	sessionB := pairAcceptanceClient(t, phoneB, service)
	if sessionA.InitialContext != "ctx-a" || sessionB.InitialContext != "ctx-a" {
		t.Fatalf("pairing context capture A=%q B=%q", sessionA.InitialContext, sessionB.InitialContext)
	}

	assertJSONStatus(t, phoneA, http.MethodGet, origin+"/companion/api/v1/resources?context=ctx-a&group=&version=v1&resource=pods&namespace=", "", "", http.StatusOK, "uid-a")
	assertJSONStatus(t, phoneB, http.MethodGet, origin+"/companion/api/v1/resources?context=ctx-b&group=&version=v1&resource=pods&namespace=", "", "", http.StatusOK, "uid-b")
	assertJSONStatus(t, phoneA, http.MethodGet, origin+"/companion/api/v1/resource?context=ctx-a&group=&version=v1&resource=pods&namespace=ns&name=pod&uid=uid-a", "", "", http.StatusOK, "uid-a")
	assertJSONStatus(t, phoneA, http.MethodGet, origin+"/companion/api/v1/pods/logs?context=ctx-a&namespace=ns&name=pod&uid=uid-a&container=app", "", "", http.StatusOK, "a-log")

	previewResponse := acceptanceRequest(t, phoneA, http.MethodGet, origin+"/companion/api/v1/pods/eviction-preview?context=ctx-a&namespace=ns&name=pod&uid=uid-a", "", "")
	var preview struct {
		Data EvictionPreview `json:"data"`
	}
	if previewResponse.StatusCode != http.StatusOK || json.NewDecoder(previewResponse.Body).Decode(&preview) != nil || preview.Data.PreviewToken == "" {
		t.Fatalf("preview status=%d token=%q", previewResponse.StatusCode, preview.Data.PreviewToken)
	}
	_ = previewResponse.Body.Close()
	requestID := "00000000-0000-4000-8000-000000000009"
	body := `{"previewToken":"` + preview.Data.PreviewToken + `","requestId":"` + requestID + `"}`
	assertJSONStatus(t, phoneA, http.MethodPost, origin+"/companion/api/v1/pods/evictions", body, sessionA.CSRFToken, http.StatusOK, "accepted")
	assertJSONStatus(t, phoneA, http.MethodPost, origin+"/companion/api/v1/pods/evictions", body, sessionA.CSRFToken, http.StatusOK, "accepted")
	apiA.mu.Lock()
	posts := apiA.posts
	apiA.mu.Unlock()
	if posts != 1 {
		t.Fatalf("eviction POSTs = %d, want one", posts)
	}

	followDone := make(chan error, 1)
	go func() {
		response, err := phoneA.Get(origin + "/companion/api/v1/pods/logs?context=ctx-a&namespace=ns&name=pod&uid=uid-a&container=app&follow=true")
		if err == nil {
			_ = response.Body.Close()
		}
		followDone <- err
	}()
	select {
	case <-apiA.started:
	case <-time.After(time.Second):
		t.Fatal("follow request did not reach Kubernetes")
	}
	if err := service.RevokeSession(sessionA.ID); err != nil {
		t.Fatal(err)
	}
	select {
	case <-apiA.cancelled:
	case <-time.After(time.Second):
		t.Fatal("revoke did not cancel the paired log stream")
	}
	select {
	case <-followDone:
	case <-time.After(time.Second):
		t.Fatal("revoked stream did not return")
	}
	assertJSONStatus(t, phoneB, http.MethodGet, origin+"/companion/api/v1/resources?context=ctx-b&group=&version=v1&resource=pods&namespace=", "", "", http.StatusOK, "uid-b")
	revoked := acceptanceRequest(t, phoneA, http.MethodGet, origin+"/companion/api/v1/session", "", "")
	if revoked.StatusCode != http.StatusUnauthorized {
		t.Fatalf("revoked session = %d", revoked.StatusCode)
	}
	_ = revoked.Body.Close()

	if err := service.Disable(context.Background()); err != nil {
		t.Fatal(err)
	}
	if service.Status().Enabled {
		t.Fatal("disable retained the TLS listener")
	}
}

func assertJSONStatus(t *testing.T, client *http.Client, method, endpoint, body, csrf string, status int, want string) {
	t.Helper()
	response := acceptanceRequest(t, client, method, endpoint, body, csrf)
	defer response.Body.Close()
	payload, _ := io.ReadAll(response.Body)
	if response.StatusCode != status || !strings.Contains(string(payload), want) {
		t.Fatalf("status=%d body=%s, want status=%d and %q", response.StatusCode, payload, status, want)
	}
}
