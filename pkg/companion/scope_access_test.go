package companion

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	authorizationv1 "k8s.io/api/authorization/v1"
	"k8s.io/client-go/kubernetes/scheme"
)

func TestScopeAccessOnlyReviewsFixedPodPermissionsInRequestedNamespace(t *testing.T) {
	var checks atomic.Int32
	server := newResourceKubeServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method != http.MethodPost || r.URL.Path != "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews" {
			return false
		}
		checks.Add(1)
		raw, err := io.ReadAll(r.Body)
		var review authorizationv1.SelfSubjectAccessReview
		if _, _, decode := scheme.Codecs.UniversalDeserializer().Decode(raw, nil, &review); decode != nil || err != nil {
			t.Errorf("review read failed %v %v", err, decode)
			w.WriteHeader(400)
			return true
		}
		a := review.Spec.ResourceAttributes
		if a == nil || a.Namespace != "team-a" || a.Resource != "pods" || a.Group != "" || a.Name != "" || a.Version != "v1" {
			t.Errorf("unexpected attributes %#v", a)
			w.WriteHeader(400)
			return true
		}
		switch {
		case a.Verb == "list" && a.Subresource == "":
			review.Status.Allowed = true
		case a.Verb == "get" && a.Subresource == "log":
			review.Status.Denied = true
			review.Status.Reason = "private rule"
		case a.Verb == "create" && a.Subresource == "eviction":
			review.Status.EvaluationError = "private error"
		default:
			t.Errorf("unexpected review %#v", a)
		}
		writeKubeJSON(w, review)
		return true
	})
	defer server.Close()
	e, mux, origin := resourceRouteEpoch(t, server.URL)
	cookie, _ := pairForTest(t, e, mux, origin)
	get := func(query string, paired bool) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, origin.String()+companionAPI+"/scope-access?"+query, nil)
		r.Host = origin.Host
		if paired {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	const valid = "context=ctx&namespace=team-a"
	if got := get(valid, false); got.Code != http.StatusUnauthorized {
		t.Fatalf("unpaired %d", got.Code)
	}
	for _, query := range []string{"", "context=ctx&namespace=Bad", "context=ctx&namespace=a.b", valid + "&namespace=again", valid + "&verb=create", valid + "&resource=secrets"} {
		if got := get(query, true); got.Code != http.StatusBadRequest {
			t.Errorf("invalid query %q got %d", query, got.Code)
		}
	}
	got := get(valid, true)
	if got.Code != http.StatusOK || checks.Load() != 3 || strings.TrimSpace(got.Body.String()) != `{"data":{"eviction":"unknown","logs":"denied","pods":"allowed"}}` {
		t.Fatalf("reviews %d response %d %s", checks.Load(), got.Code, got.Body.String())
	}
}
