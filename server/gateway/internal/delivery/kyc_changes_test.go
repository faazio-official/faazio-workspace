package delivery

// 0249 — front/back Aadhaar + PAN, the admin "request changes" loop and the Super Admin
// notification on submit. The pure cases run without a database; the review loop drives the real
// repo (and the real handler for the HTTP half) against Postgres and skips cleanly when
// TEST_DATABASE_URL is absent.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
)

// ---------------------------------------------------------------- document sets

// TestRequiredDocsCarryBothSides pins the front/back capture set: AADHAAR and PAN keep their
// pre-0249 meaning as the FRONT slot and their _BACK pair is required beside them, so an admin can
// never approve a rider from one side of a card.
func TestRequiredDocsCarryBothSides(t *testing.T) {
	bicycle := requiredDocsFor(VehicleBicycle)
	for _, want := range []string{"AADHAAR", "AADHAAR_BACK", "PAN", "PAN_BACK", "SELFIE"} {
		if !containsString(bicycle, want) {
			t.Fatalf("bicycle docs = %v, missing %q", bicycle, want)
		}
	}
	if len(bicycle) != 5 {
		t.Fatalf("bicycle docs = %v, want the 5-card set", bicycle)
	}

	motor := requiredDocsFor(VehicleTwoWheeler)
	for _, want := range []string{"AADHAAR_BACK", "PAN_BACK", "DL_FRONT", "DL_BACK",
		"RC_FRONT", "RC_BACK", "INSURANCE_FRONT", "INSURANCE_BACK"} {
		if !containsString(motor, want) {
			t.Fatalf("two-wheeler docs = %v, missing %q", motor, want)
		}
	}
	if len(motor) != 11 {
		t.Fatalf("two-wheeler docs = %d, want 11", len(motor))
	}

	for _, dt := range []string{"AADHAAR", "AADHAAR_BACK", "PAN", "PAN_BACK", "SELFIE"} {
		if !validDocTypes[dt] {
			t.Fatalf("validDocTypes is missing %q", dt)
		}
	}
}

// TestValidateApplicationRequiresBothSides proves the intake rejects an application that has the
// front of a card but not its back, and accepts the full set.
func TestValidateApplicationRequiresBothSides(t *testing.T) {
	req := validApplication()
	if msg, ok := validateApplication(&req); !ok {
		t.Fatalf("a complete application was rejected: %s", msg)
	}

	missingBack := validApplication()
	missingBack.Documents = withoutDoc(missingBack.Documents, "AADHAAR_BACK")
	msg, ok := validateApplication(&missingBack)
	if ok {
		t.Fatal("an application without the Aadhaar back was accepted")
	}
	if !strings.Contains(msg, "AADHAAR_BACK") {
		t.Fatalf("message = %q, want it to name AADHAAR_BACK", msg)
	}

	unknown := validApplication()
	unknown.Documents = append(unknown.Documents,
		DocumentInput{DocType: "PASSPORT", FileKey: "private/passport.jpg"})
	if _, ok := validateApplication(&unknown); ok {
		t.Fatal("an unknown document type was accepted")
	}

	dup := validApplication()
	dup.Documents = append(dup.Documents,
		DocumentInput{DocType: "PAN_BACK", FileKey: "private/pan-back-2.jpg"})
	if _, ok := validateApplication(&dup); ok {
		t.Fatal("a duplicate document type was accepted")
	}
}

// ---------------------------------------------------------------- request changes

// TestChangeTargetsNormalizesDocTypes pins the admin payload: upper-cased, de-duplicated, "BANK"
// kept apart from the document list, an empty list meaning "everything not verified yet", and an
// unknown type refused rather than silently dropped.
func TestChangeTargetsNormalizesDocTypes(t *testing.T) {
	docs, bank, ok := changeTargets([]string{" aadhaar_back ", "AADHAAR_BACK", "BANK"})
	if !ok || !bank {
		t.Fatalf("targets = (%v, %v, %v), want the Aadhaar back and the bank", docs, bank, ok)
	}
	if len(docs) != 1 || docs[0] != "AADHAAR_BACK" {
		t.Fatalf("docs = %v, want one de-duplicated AADHAAR_BACK", docs)
	}

	if docs, bank, ok = changeTargets([]string{"BANK"}); !ok || !bank || len(docs) != 0 {
		t.Fatalf("bank-only = (%v, %v, %v), want only the payout account", docs, bank, ok)
	}

	docs, bank, ok = changeTargets(nil)
	if !ok || bank || len(docs) != 0 {
		t.Fatalf("empty = (%v, %v, %v), want every unverified document", docs, bank, ok)
	}

	if _, _, ok = changeTargets([]string{"PASSPORT"}); ok {
		t.Fatal("an unknown document type was accepted")
	}
	if _, _, ok = changeTargets([]string{"  "}); ok {
		t.Fatal("a blank document list was accepted")
	}
}

// ---------------------------------------------------------------- submit notification

// recordingNotifier is a contracts.Notifier double that also carries the admin audience the
// delivery handler asserts for (the same shape the real notifications repo exposes).
type recordingNotifier struct {
	bulk        []recordedBulk
	superIDs    []string
	districtIDs []string
	districts   []string
}

type recordedBulk struct {
	userIDs []string
	kind    string
	title   string
	body    string
	data    map[string]any
}

func (n *recordingNotifier) Enqueue(context.Context, string, string, string, string, map[string]any) error {
	return nil
}

func (n *recordingNotifier) EnqueueMany(context.Context, []string, string, string, string, map[string]any) error {
	return nil
}

func (n *recordingNotifier) EnqueueManyInbox(_ context.Context, userIDs []string, kind, title, body string, data map[string]any) error {
	n.bulk = append(n.bulk, recordedBulk{
		userIDs: append([]string(nil), userIDs...), kind: kind, title: title, body: body, data: data,
	})
	return nil
}

func (n *recordingNotifier) EnqueueSeller(context.Context, []string, string, string, string, map[string]any) error {
	return nil
}

func (n *recordingNotifier) EnqueueSellerAccount(context.Context, string, string, string, string, map[string]any) error {
	return nil
}

func (n *recordingNotifier) ActiveSuperAdminIDs(context.Context) ([]string, error) {
	return n.superIDs, nil
}

func (n *recordingNotifier) ActiveDistrictAdminIDs(_ context.Context, districtCode string) ([]string, error) {
	n.districts = append(n.districts, districtCode)
	return n.districtIDs, nil
}

// TestNotifyApplicationSubmittedReachesAdmins pins the enqueue: the Super Admins and the matching
// district admin each get one in-app row with the rider, zone and district in the payload, the
// recipient list carries no duplicate, and the deep link opens that rider's review dialog.
func TestNotifyApplicationSubmittedReachesAdmins(t *testing.T) {
	notifier := &recordingNotifier{
		superIDs:    []string{"pu-super-1", "pu-super-2"},
		districtIDs: []string{"pu-district-1", "pu-super-1"},
	}
	// A nil pool: the zone name lookup fails closed and the body falls back to the zone code.
	h := NewHandler(New(nil), nil, nil, notifier, nil, nil, 5)
	rider := Rider{
		RiderID:      "rider-0249",
		FullName:     "Asha Rao",
		HubZone:      "TTC",
		DistrictCode: "TTC",
	}

	h.notifyApplicationSubmitted(context.Background(), rider)

	if len(notifier.bulk) != 1 {
		t.Fatalf("enqueued %d notifications, want 1", len(notifier.bulk))
	}
	got := notifier.bulk[0]
	if got.kind != "RIDER_APPLICATION_SUBMITTED" {
		t.Fatalf("kind = %q", got.kind)
	}
	if got.title != "New rider application" {
		t.Fatalf("title = %q, want the review-board title", got.title)
	}
	if got.body != "Asha Rao · TTC" {
		t.Fatalf("body = %q, want the applicant and their zone", got.body)
	}
	wantRecipients := []string{"pu-super-1", "pu-super-2", "pu-district-1"}
	if strings.Join(got.userIDs, ",") != strings.Join(wantRecipients, ",") {
		t.Fatalf("recipients = %v, want %v (super admins then the district admin, no duplicate)",
			got.userIDs, wantRecipients)
	}
	if len(notifier.districts) != 1 || notifier.districts[0] != "TTC" {
		t.Fatalf("district lookups = %v, want exactly the rider's district", notifier.districts)
	}
	if got.data["riderId"] != "rider-0249" || got.data["zoneId"] != "TTC" ||
		got.data["districtCode"] != "TTC" {
		t.Fatalf("payload = %v, want riderId + zoneId + districtCode", got.data)
	}
	if got.data["deepLink"] != "/admin/super/delivery-boys?riderId=rider-0249" {
		t.Fatalf("deepLink = %v", got.data["deepLink"])
	}

	// A rider with no district is Super Admin-only: the district audience is never queried and the
	// Super Admins still get their row.
	notifier.bulk, notifier.districts = nil, nil
	h.notifyApplicationSubmitted(context.Background(), Rider{RiderID: "rider-legacy", FullName: "Legacy"})
	if len(notifier.districts) != 0 {
		t.Fatalf("a district-less rider must not query a district audience: %v", notifier.districts)
	}
	if len(notifier.bulk) != 1 {
		t.Fatalf("a district-less rider notified %d times, want the Super Admins only", len(notifier.bulk))
	}
}

// TestNotifyApplicationSubmittedSkipsWithoutAudience proves a plain test-double notifier (no admin
// audience) is a no-op rather than a panic, and an empty rider id never notifies "rider-".
func TestNotifyApplicationSubmittedSkipsWithoutAudience(t *testing.T) {
	h := NewHandler(New(nil), nil, nil, nil, nil, nil, 5)
	h.notifyApplicationSubmitted(context.Background(), Rider{RiderID: "rider-1", FullName: "Asha"})

	notifier := &recordingNotifier{superIDs: []string{"pu-super-1"}}
	h = NewHandler(New(nil), nil, nil, notifier, nil, nil, 5)
	h.notifyApplicationSubmitted(context.Background(), Rider{FullName: "No id"})
	if len(notifier.bulk) != 0 {
		t.Fatalf("a rider with no id enqueued %d notifications", len(notifier.bulk))
	}
}

// ---------------------------------------------------------------- review loop (DB)

// TestRequestChangesThenResubmit drives the real review loop against Postgres: an admin sends an
// application back (CHANGES_REQUESTED + the flagged document carrying the note), GET /delivery/me
// shows the rider their own flagged document, and a resubmission returns the application to
// PENDING_REVIEW. An ACTIVE rider still cannot re-apply.
func TestRequestChangesThenResubmit(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	phone := "+9198" + sfx[len(sfx)-8:]
	riderID := "rider-0249-" + sfx

	if _, err := pool.Exec(ctx, `
		insert into delivery.delivery_boys
		  (rider_id, user_id, phone, full_name, email, state_code, hub_zone, city, pincode,
		   emergency_contact, vehicle_type, max_capacity, status, dl_number_masked,
		   rc_number_masked)
		values ($1,'user-0249',$2,'Asha Rao','asha.0249@example.in','TN','TTC','Tiruchirappalli',
		        '620001','9876543210','BICYCLE',2,'PENDING_REVIEW','••••1234','••••5678')`,
		riderID, phone); err != nil {
		t.Fatalf("seed rider: %v", err)
	}
	for _, docType := range []string{"AADHAAR", "AADHAAR_BACK", "PAN", "PAN_BACK", "SELFIE"} {
		if _, err := pool.Exec(ctx, `
			insert into delivery.delivery_documents (doc_id, rider_id, doc_type, file_key, asset_id, status)
			values ($1,$2,$3::delivery_doc_type,$4,$5,'PENDING')`,
			"doc-"+sfx+"-"+docType, riderID, docType, "private/kyc/"+docType+".jpg",
			"asset-"+docType); err != nil {
			t.Fatalf("seed %s: %v", docType, err)
		}
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_boys where rider_id=$1`, riderID)
	})

	// The HTTP half: the admin asks for one document back, then the rider reads their record.
	h := NewHandler(repo, nil, nil, nil, nil, nil, 5)
	router := chi.NewRouter()
	router.Use(authtest.Middleware())
	h.Register(router)
	srv := httptest.NewServer(router)
	t.Cleanup(srv.Close)

	do := func(method, path, phoneHeader, role string, body any) (int, map[string]any) {
		t.Helper()
		var buf bytes.Buffer
		if body != nil {
			if err := json.NewEncoder(&buf).Encode(body); err != nil {
				t.Fatalf("encode body: %v", err)
			}
		}
		req, err := http.NewRequestWithContext(ctx, method, srv.URL+path, &buf)
		if err != nil {
			t.Fatalf("build request: %v", err)
		}
		req.Header.Set("Content-Type", "application/json")
		if phoneHeader != "" {
			req.Header.Set("X-Dev-Phone", phoneHeader)
		}
		if role != "" {
			req.Header.Set("X-Dev-Role", role)
		}
		res, err := srv.Client().Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		defer res.Body.Close()
		out := map[string]any{}
		_ = json.NewDecoder(res.Body).Decode(&out)
		return res.StatusCode, out
	}

	code, detail := do("PUT", "/delivery/register/"+riderID+"/reupload-request",
		"", "SUPER_ADMIN", map[string]any{
			"reason":   "The back of the Aadhaar card is cut off.",
			"docTypes": []string{"AADHAAR_BACK"},
		})
	if code != http.StatusOK {
		t.Fatalf("reupload-request: got %d (%v), want 200", code, detail)
	}
	if detail["status"] != StatusChangesRequested {
		t.Fatalf("status = %v, want %s", detail["status"], StatusChangesRequested)
	}
	if detail["rejectionReason"] != "The back of the Aadhaar card is cut off." {
		t.Fatalf("reason = %v, want the admin's note on the rider", detail["rejectionReason"])
	}
	docs, _ := detail["documents"].([]any)
	flagged, untouched := 0, 0
	for _, raw := range docs {
		doc, _ := raw.(map[string]any)
		switch doc["docType"] {
		case "AADHAAR_BACK":
			if doc["status"] != DocReuploadRequested {
				t.Fatalf("AADHAAR_BACK status = %v, want %s", doc["status"], DocReuploadRequested)
			}
			if doc["rejectionReason"] != "The back of the Aadhaar card is cut off." {
				t.Fatalf("AADHAAR_BACK note = %v", doc["rejectionReason"])
			}
			flagged++
		case "AADHAAR":
			if doc["status"] != DocPending {
				t.Fatalf("AADHAAR status = %v, want it untouched as %s", doc["status"], DocPending)
			}
			untouched++
		}
	}
	if flagged != 1 || untouched != 1 {
		t.Fatalf("documents = %v, want one flagged back and one untouched front", docs)
	}

	// The rider's own record: the flagged document and its note are visible so the app can reopen a
	// prefilled form, and the raw credential numbers are never projected.
	code, self := do("GET", "/delivery/me", phone, "", nil)
	if code != http.StatusOK {
		t.Fatalf("delivery/me: got %d (%v), want 200", code, self)
	}
	if self["status"] != StatusChangesRequested {
		t.Fatalf("delivery/me status = %v, want %s", self["status"], StatusChangesRequested)
	}
	if _, ok := self["documents"]; !ok {
		t.Fatalf("delivery/me carries no documents: %v", self)
	}
	// The masked credential tails come along so the form can say what is on file; the raw numbers
	// and their hashes never leave the database.
	if self["dlNumberMasked"] != "••••1234" || self["rcNumberMasked"] != "••••5678" {
		t.Fatalf("delivery/me masked tails = %v / %v", self["dlNumberMasked"], self["rcNumberMasked"])
	}
	if _, leaked := self["dlNumberHash"]; leaked {
		t.Fatalf("delivery/me leaked a credential hash: %v", self)
	}

	// An unknown document type is a 400, a blank reason is a 400.
	if code, _ = do("PUT", "/delivery/register/"+riderID+"/reupload-request", "", "SUPER_ADMIN",
		map[string]any{"reason": "Blurry photo", "docTypes": []string{"PASSPORT"}}); code != http.StatusBadRequest {
		t.Fatalf("unknown docType: got %d, want 400", code)
	}
	if code, _ = do("PUT", "/delivery/register/"+riderID+"/reupload-request", "", "SUPER_ADMIN",
		map[string]any{"reason": "  ", "docTypes": []string{"AADHAAR_BACK"}}); code != http.StatusBadRequest {
		t.Fatalf("blank reason: got %d, want 400", code)
	}

	// The resubmission: the same POST the partner app uses, back to PENDING_REVIEW with the note
	// cleared and a fresh document set.
	resubmit := ApplyRequest{
		FullName: "Asha Rao", Email: "asha.0249@example.in", StateCode: "TN", HubZone: "TTC",
		Address: "12 Perumal Koil Street", City: "Tiruchirappalli", Pincode: "620001",
		EmergencyContact: "9876500000", VehicleType: VehicleBicycle, MaxCapacity: 2,
		Documents: []DocumentInput{
			{DocType: "AADHAAR", FileKey: "private/kyc/aadhaar.jpg", AssetID: "asset-aadhaar"},
			{DocType: "AADHAAR_BACK", FileKey: "private/kyc/aadhaar-back-2.jpg", AssetID: "asset-aadhaar-back"},
			{DocType: "PAN", FileKey: "private/kyc/pan.jpg", AssetID: "asset-pan"},
			{DocType: "PAN_BACK", FileKey: "private/kyc/pan-back.jpg", AssetID: "asset-pan-back"},
			{DocType: "SELFIE", FileKey: "private/kyc/selfie.jpg", AssetID: "asset-selfie"},
		},
		Bank: BankInput{
			AccountName: "Asha Rao", AccountNumber: "1234567890123", IFSC: "HDFC0001234",
		},
	}
	if msg, ok := validateApplication(&resubmit); !ok {
		t.Fatalf("resubmission rejected: %s", msg)
	}
	cred := CredentialHashes{BankHash: "bank-hash-" + sfx, BankMasked: "••••••••0123"}
	rider, err := repo.CreateApplication(ctx, phone, "user-0249", resubmit, cred)
	if err != nil {
		t.Fatalf("resubmit: %v", err)
	}
	if rider.Status != StatusPendingReview {
		t.Fatalf("status after resubmit = %s, want %s", rider.Status, StatusPendingReview)
	}
	if rider.RejectionReason != "" {
		t.Fatalf("rejection reason = %q, want it cleared on resubmit", rider.RejectionReason)
	}
	detailAfter, ok, err := repo.Detail(ctx, riderID)
	if err != nil || !ok {
		t.Fatalf("detail after resubmit: ok=%v err=%v", ok, err)
	}
	for _, doc := range detailAfter.Documents {
		if doc.Status != DocPending {
			t.Fatalf("%s status = %s after resubmit, want %s", doc.DocType, doc.Status, DocPending)
		}
		if doc.RejectionReason != "" {
			t.Fatalf("%s kept the note %q after resubmit", doc.DocType, doc.RejectionReason)
		}
	}

	// A verified rider cannot re-apply through registration, and the admin cannot send an active
	// rider back for changes either.
	if err := repo.SetStatus(ctx, riderID, StatusActive, ""); err != nil {
		t.Fatalf("activate: %v", err)
	}
	if _, err := repo.CreateApplication(ctx, phone, "user-0249", resubmit, cred); !errors.Is(err, ErrConflict) {
		t.Fatalf("ACTIVE re-apply error = %v, want ErrConflict", err)
	}
	if err := repo.RequestChanges(ctx, riderID, []string{"PAN_BACK"}, false, "Needs a clearer photo",
		"admin-1"); !errors.Is(err, ErrConflict) {
		t.Fatalf("ACTIVE request-changes error = %v, want ErrConflict", err)
	}
}

// ---------------------------------------------------------------- helpers

func withoutDoc(docs []DocumentInput, docType string) []DocumentInput {
	out := make([]DocumentInput, 0, len(docs))
	for _, d := range docs {
		if d.DocType != docType {
			out = append(out, d)
		}
	}
	return out
}

// validApplication is a complete bicycle application: the smallest set that satisfies the intake.
func validApplication() ApplyRequest {
	return ApplyRequest{
		FullName: "Asha Rao", Email: "asha.0249@example.in", StateCode: "TN", HubZone: "TTC",
		Address: "12 Perumal Koil Street", City: "Tiruchirappalli", Pincode: "620001",
		EmergencyContact: "9876500000", VehicleType: VehicleBicycle, MaxCapacity: 2,
		Documents: []DocumentInput{
			{DocType: "AADHAAR", FileKey: "private/kyc/aadhaar.jpg"},
			{DocType: "AADHAAR_BACK", FileKey: "private/kyc/aadhaar-back.jpg"},
			{DocType: "PAN", FileKey: "private/kyc/pan.jpg"},
			{DocType: "PAN_BACK", FileKey: "private/kyc/pan-back.jpg"},
			{DocType: "SELFIE", FileKey: "private/kyc/selfie.jpg"},
		},
		Bank: BankInput{
			AccountName: "Asha Rao", AccountNumber: "1234567890123", IFSC: "HDFC0001234",
		},
	}
}
