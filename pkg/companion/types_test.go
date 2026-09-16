package companion

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

type contractFixture struct {
	ResourceIdentity ResourceIdentity `json:"resourceIdentity"`
	ResourceKind     ResourceKind     `json:"resourceKind"`
	ResourceSummary  ResourceSummary  `json:"resourceSummary"`
	ResourceDetail   ResourceDetail   `json:"resourceDetail"`
	APIError         APIError         `json:"apiError"`
	SessionInfo      SessionInfo      `json:"sessionInfo"`
}

func TestContractFixtureRoundTrip(t *testing.T) {
	contents, err := os.ReadFile(filepath.Join("testdata", "contract.json"))
	if err != nil {
		t.Fatal(err)
	}

	var fixture contractFixture
	if err := json.Unmarshal(contents, &fixture); err != nil {
		t.Fatal(err)
	}
	if fixture.ResourceIdentity.Context != "production-eu" || fixture.ResourceIdentity.UID == "" || fixture.ResourceIdentity.ResourceVersion == "" {
		t.Fatalf("identity lost required fields: %+v", fixture.ResourceIdentity)
	}
	if fixture.ResourceSummary.Ready == nil || fixture.ResourceSummary.Ready.Ready != 3 || fixture.ResourceSummary.Restarts == nil || *fixture.ResourceSummary.Restarts != 2 {
		t.Fatalf("summary lost optional fields: %+v", fixture.ResourceSummary)
	}
	if fixture.ResourceDetail.Identity != fixture.ResourceIdentity || fixture.ResourceDetail.Metadata.Name != "ledger-api" || fixture.ResourceDetail.Object["apiVersion"] != "apps/v1" {
		t.Fatalf("detail lost identity or generic fields: %+v", fixture.ResourceDetail)
	}
	if fixture.APIError.Code == "" || fixture.SessionInfo.ID == "" || fixture.SessionInfo.InitialContext == "" {
		t.Fatalf("error or session shape is incomplete: %+v %+v", fixture.APIError, fixture.SessionInfo)
	}

	roundTripped, err := json.Marshal(fixture)
	if err != nil {
		t.Fatal(err)
	}
	var decoded contractFixture
	if err := json.Unmarshal(roundTripped, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.ResourceIdentity != fixture.ResourceIdentity || decoded.ResourceKind != fixture.ResourceKind || decoded.APIError != fixture.APIError || decoded.SessionInfo != fixture.SessionInfo || decoded.ResourceDetail.Identity != fixture.ResourceDetail.Identity {
		t.Fatalf("contract changed after round trip: %+v", decoded)
	}
}
