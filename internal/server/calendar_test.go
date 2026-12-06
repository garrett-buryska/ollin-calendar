package server_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/garrett-buryska/ollin-calendar/internal/core"
	"github.com/garrett-buryska/ollin-calendar/internal/db"
	"github.com/garrett-buryska/ollin-calendar/internal/server"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	aliceID = "11111111-1111-1111-1111-111111111111"
	bobID   = "22222222-2222-2222-2222-222222222222"
	adminID = "33333333-3333-3333-3333-333333333333"
)

type recordedAudit struct {
	ActorID       string         `json:"actor_id"`
	ActorUsername string         `json:"actor_username"`
	Category      string         `json:"category"`
	Action        string         `json:"action"`
	TargetType    string         `json:"target_type"`
	TargetID      string         `json:"target_id"`
	TargetLabel   string         `json:"target_label"`
	Visibility    string         `json:"visibility"`
	Metadata      map[string]any `json:"metadata"`
}

type fakeCore struct {
	server *httptest.Server
	token  string

	mu     sync.Mutex
	audits []recordedAudit
}

func newFakeCore(t *testing.T, token string) *fakeCore {
	t.Helper()
	fc := &fakeCore{token: token}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/internal/members", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+fc.token {
			http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"members": []core.Member{
				{ID: adminID, Username: "admin", Role: "admin"},
				{ID: aliceID, Username: "alice", Role: "member"},
				{ID: bobID, Username: "bob", Role: "member"},
			},
		})
	})
	mux.HandleFunc("POST /api/internal/audit", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+fc.token {
			http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
			return
		}
		var entry recordedAudit
		if err := json.NewDecoder(r.Body).Decode(&entry); err != nil {
			http.Error(w, `{"error":"bad json"}`, http.StatusBadRequest)
			return
		}
		fc.mu.Lock()
		fc.audits = append(fc.audits, entry)
		fc.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(map[string]any{"recorded": true})
	})
	fc.server = httptest.NewServer(mux)
	t.Cleanup(fc.server.Close)
	return fc
}

func (f *fakeCore) auditList() []recordedAudit {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]recordedAudit, len(f.audits))
	copy(out, f.audits)
	return out
}

func openTestDB(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		dsn = "postgres://localhost:5432/ollin_calendar_test?sslmode=disable"
	}
	ctx := context.Background()
	pool, err := db.Open(ctx, dsn)
	if err != nil {
		t.Fatalf("open test db: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatalf("migrate test db: %v", err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE TABLE events RESTART IDENTITY CASCADE`); err != nil {
		t.Fatalf("truncate events: %v", err)
	}
	return pool
}

func doRequest(t *testing.T, handler http.Handler, method, path string, body any, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func memberHeaders(id, username, role string) map[string]string {
	return map[string]string{
		"X-Ollin-Member-ID": id,
		"X-Ollin-Username":  username,
		"X-Ollin-Role":      role,
	}
}

func TestHealthAuthAndMembers(t *testing.T) {
	pool := openTestDB(t)
	fc := newFakeCore(t, "test-app-token")
	h := server.New(pool, core.NewClient(fc.server.URL, "test-app-token"))

	// Healthcheck works without auth headers.
	healthRec := doRequest(t, h, http.MethodGet, "/healthz", nil, nil)
	if healthRec.Code != http.StatusOK {
		t.Fatalf("GET /healthz status = %d, want 200", healthRec.Code)
	}

	// Unauthenticated request to /api/me fails with 401.
	unauthRec := doRequest(t, h, http.MethodGet, "/api/me", nil, nil)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("GET /api/me unauth status = %d, want 401", unauthRec.Code)
	}

	// Valid X-Ollin-* headers succeed on /api/me.
	meRec := doRequest(t, h, http.MethodGet, "/api/me", nil, memberHeaders(aliceID, "alice", "member"))
	if meRec.Code != http.StatusOK {
		t.Fatalf("GET /api/me status = %d, want 200: %s", meRec.Code, meRec.Body.String())
	}
	var meResp struct {
		Member struct {
			ID       string `json:"id"`
			Username string `json:"username"`
			Role     string `json:"role"`
		} `json:"member"`
	}
	if err := json.NewDecoder(meRec.Body).Decode(&meResp); err != nil {
		t.Fatalf("decode /api/me: %v", err)
	}
	if meResp.Member.ID != aliceID || meResp.Member.Username != "alice" || meResp.Member.Role != "member" {
		t.Fatalf("unexpected member payload: %+v", meResp.Member)
	}

	// /api/members proxies Household Member directory from Ollin Core.
	membersRec := doRequest(t, h, http.MethodGet, "/api/members", nil, memberHeaders(aliceID, "alice", "member"))
	if membersRec.Code != http.StatusOK {
		t.Fatalf("GET /api/members status = %d, want 200", membersRec.Code)
	}
	var membersResp struct {
		Members []core.Member `json:"members"`
	}
	if err := json.NewDecoder(membersRec.Body).Decode(&membersResp); err != nil {
		t.Fatalf("decode /api/members: %v", err)
	}
	if len(membersResp.Members) != 3 {
		t.Fatalf("len(members) = %d, want 3", len(membersResp.Members))
	}
}

func TestEventsCRUDVisibilityAndAudit(t *testing.T) {
	pool := openTestDB(t)
	fc := newFakeCore(t, "test-app-token")
	h := server.New(pool, core.NewClient(fc.server.URL, "test-app-token"))

	// Unauthenticated request to /api/events fails with 401.
	if rec := doRequest(t, h, http.MethodGet, "/api/events", nil, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth GET /api/events status = %d, want 401", rec.Code)
	}

	// Alice creates a private event (default visibility).
	createRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":       "Dentist",
		"description": "Routine cleaning",
		"start_at":    "2026-06-10T14:00:00Z",
		"end_at":      "2026-06-10T15:00:00Z",
		"timezone":    "America/Chicago",
	}, memberHeaders(aliceID, "alice", "member"))
	if createRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/events status = %d, want 201: %s", createRec.Code, createRec.Body.String())
	}
	var created struct {
		Event struct {
			ID               string `json:"id"`
			OwnerID          string `json:"owner_id"`
			OwnerName        string `json:"owner_name"`
			LastEditedByName string `json:"last_edited_by_name"`
			Visibility       string `json:"visibility"`
			Recurrence       string `json:"recurrence"`
		} `json:"event"`
	}
	if err := json.NewDecoder(createRec.Body).Decode(&created); err != nil {
		t.Fatalf("decode created event: %v", err)
	}
	if created.Event.OwnerID != aliceID || created.Event.OwnerName != "alice" || created.Event.Visibility != "private" || created.Event.Recurrence != "none" {
		t.Fatalf("unexpected created event: %+v", created.Event)
	}
	if len(fc.auditList()) != 0 {
		t.Fatalf("expected 0 audits for private event creation, got %d", len(fc.auditList()))
	}

	// Invalid UUID returns 400 rather than 500.
	if rec := doRequest(t, h, http.MethodGet, "/api/events/not-a-uuid", nil, memberHeaders(bobID, "bob", "member")); rec.Code != http.StatusBadRequest {
		t.Fatalf("GET /api/events/not-a-uuid status = %d, want 400", rec.Code)
	}

	// Bob cannot view or list Alice's private event, and the denial is audited.
	bobGet := doRequest(t, h, http.MethodGet, "/api/events/"+created.Event.ID, nil, memberHeaders(bobID, "bob", "member"))
	if bobGet.Code != http.StatusForbidden {
		t.Fatalf("Bob GET private event status = %d, want 403", bobGet.Code)
	}
	if audits := fc.auditList(); len(audits) != 1 || audits[0].Action != "event.access_denied" {
		t.Fatalf("expected event.access_denied audit, got %+v", audits)
	}
	bobList := doRequest(t, h, http.MethodGet, "/api/events?start=2026-06-01T00:00:00Z&end=2026-06-30T23:59:59Z", nil, memberHeaders(bobID, "bob", "member"))
	if bobList.Code != http.StatusOK {
		t.Fatalf("Bob list status = %d, want 200", bobList.Code)
	}
	var bobEvents struct {
		Events []map[string]any `json:"events"`
	}
	_ = json.NewDecoder(bobList.Body).Decode(&bobEvents)
	if len(bobEvents.Events) != 0 {
		t.Fatalf("Bob should see 0 private events, got %d", len(bobEvents.Events))
	}

	// Alice shares event as household_view -> emits Audit Entry.
	shareRec := doRequest(t, h, http.MethodPut, "/api/events/"+created.Event.ID, map[string]any{
		"title":       "Dentist",
		"description": "Routine cleaning",
		"start_at":    "2026-06-10T14:00:00Z",
		"end_at":      "2026-06-10T15:00:00Z",
		"timezone":    "America/Chicago",
		"visibility":  "household_view",
	}, memberHeaders(aliceID, "alice", "member"))
	if shareRec.Code != http.StatusOK {
		t.Fatalf("Alice share event status = %d, want 200: %s", shareRec.Code, shareRec.Body.String())
	}
	audits := fc.auditList()
	if len(audits) != 2 || audits[1].Category != "event" || audits[1].Action != "event.visibility_changed" || audits[1].Visibility != "household_view" {
		t.Fatalf("unexpected audits after share: %+v", audits)
	}

	// Bob can now view the event, but cannot edit or delete it.
	if rec := doRequest(t, h, http.MethodGet, "/api/events/"+created.Event.ID, nil, memberHeaders(bobID, "bob", "member")); rec.Code != http.StatusOK {
		t.Fatalf("Bob GET household_view event status = %d, want 200", rec.Code)
	}
	if rec := doRequest(t, h, http.MethodPut, "/api/events/"+created.Event.ID, map[string]any{
		"title":    "Hacked",
		"start_at": "2026-06-10T14:00:00Z",
		"end_at":   "2026-06-10T15:00:00Z",
	}, memberHeaders(bobID, "bob", "member")); rec.Code != http.StatusForbidden {
		t.Fatalf("Bob PUT household_view event status = %d, want 403", rec.Code)
	}
	if rec := doRequest(t, h, http.MethodDelete, "/api/events/"+created.Event.ID, nil, memberHeaders(bobID, "bob", "member")); rec.Code != http.StatusForbidden {
		t.Fatalf("Bob DELETE household_view event status = %d, want 403", rec.Code)
	}

	// Alice upgrades to household_edit; Bob can edit title/time but cannot change visibility or delete.
	if rec := doRequest(t, h, http.MethodPut, "/api/events/"+created.Event.ID, map[string]any{
		"title":      "Dentist",
		"start_at":   "2026-06-10T14:00:00Z",
		"end_at":     "2026-06-10T15:00:00Z",
		"visibility": "household_edit",
	}, memberHeaders(aliceID, "alice", "member")); rec.Code != http.StatusOK {
		t.Fatalf("Alice set household_edit status = %d, want 200", rec.Code)
	}
	if rec := doRequest(t, h, http.MethodPut, "/api/events/"+created.Event.ID, map[string]any{
		"title":      "Dentist",
		"start_at":   "2026-06-10T14:00:00Z",
		"end_at":     "2026-06-10T15:00:00Z",
		"visibility": "private",
	}, memberHeaders(bobID, "bob", "member")); rec.Code != http.StatusForbidden {
		t.Fatalf("Bob changing visibility status = %d, want 403", rec.Code)
	}
	bobEdit := doRequest(t, h, http.MethodPut, "/api/events/"+created.Event.ID, map[string]any{
		"title":      "Dentist (Rescheduled)",
		"start_at":   "2026-06-10T15:00:00Z",
		"end_at":     "2026-06-10T16:00:00Z",
		"visibility": "household_edit",
	}, memberHeaders(bobID, "bob", "member"))
	if bobEdit.Code != http.StatusOK {
		t.Fatalf("Bob edit household_edit event status = %d, want 200: %s", bobEdit.Code, bobEdit.Body.String())
	}
	var edited struct {
		Event struct {
			Title            string `json:"title"`
			OwnerName        string `json:"owner_name"`
			LastEditedByName string `json:"last_edited_by_name"`
		} `json:"event"`
	}
	_ = json.NewDecoder(bobEdit.Body).Decode(&edited)
	if edited.Event.Title != "Dentist (Rescheduled)" || edited.Event.OwnerName != "alice" || edited.Event.LastEditedByName != "bob" {
		t.Fatalf("unexpected edited event: %+v", edited.Event)
	}

	// Alice deletes the shared event -> emits Audit Entry.
	if rec := doRequest(t, h, http.MethodDelete, "/api/events/"+created.Event.ID, nil, memberHeaders(aliceID, "alice", "member")); rec.Code != http.StatusOK {
		t.Fatalf("Alice DELETE event status = %d, want 200", rec.Code)
	}
	audits = fc.auditList()
	if audits[len(audits)-1].Action != "event.deleted" {
		t.Fatalf("expected final audit action event.deleted, got %+v", audits[len(audits)-1])
	}
}

func TestRecurringEventsAndMonthEndClamping(t *testing.T) {
	pool := openTestDB(t)
	fc := newFakeCore(t, "test-app-token")
	h := server.New(pool, core.NewClient(fc.server.URL, "test-app-token"))

	// Create a monthly recurring all-day event starting Jan 31, 2026.
	rec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":      "Month-End Sync",
		"start_at":   "2026-01-31T00:00:00Z",
		"end_at":     "2026-01-31T23:59:59Z",
		"all_day":    true,
		"timezone":   "UTC",
		"recurrence": "monthly",
		"visibility": "household_view",
	}, memberHeaders(aliceID, "alice", "member"))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create recurring event status = %d, want 201: %s", rec.Code, rec.Body.String())
	}

	// Query Feb 1 - Apr 30, 2026 -> should expand Feb 28, Mar 31, Apr 30 with series_start_at set.
	listRec := doRequest(t, h, http.MethodGet, "/api/events?start=2026-02-01T00:00:00Z&end=2026-04-30T23:59:59Z", nil, memberHeaders(bobID, "bob", "member"))
	if listRec.Code != http.StatusOK {
		t.Fatalf("list recurring events status = %d, want 200: %s", listRec.Code, listRec.Body.String())
	}
	var listResp struct {
		Events []struct {
			Title         string  `json:"title"`
			StartAt       string  `json:"start_at"`
			SeriesStartAt *string `json:"series_start_at"`
		} `json:"events"`
	}
	if err := json.NewDecoder(listRec.Body).Decode(&listResp); err != nil {
		t.Fatalf("decode recurring list: %v", err)
	}
	if len(listResp.Events) != 3 {
		t.Fatalf("len(events) = %d, want 3: %+v", len(listResp.Events), listResp.Events)
	}
	wantStarts := []string{
		"2026-02-28T00:00:00Z",
		"2026-03-31T00:00:00Z",
		"2026-04-30T00:00:00Z",
	}
	for i, want := range wantStarts {
		if listResp.Events[i].StartAt != want {
			t.Fatalf("occurrence[%d].StartAt = %q, want %q", i, listResp.Events[i].StartAt, want)
		}
		if listResp.Events[i].SeriesStartAt == nil || *listResp.Events[i].SeriesStartAt != "2026-01-31T00:00:00Z" {
			t.Fatalf("occurrence[%d].SeriesStartAt = %v, want 2026-01-31T00:00:00Z", i, listResp.Events[i].SeriesStartAt)
		}
	}
}

func TestManifestAndIcon(t *testing.T) {
	raw, err := os.ReadFile("../../ollin-app.json")
	if err != nil {
		t.Fatalf("read ollin-app.json: %v", err)
	}
	var manifest struct {
		Icon string `json:"icon"`
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatalf("unmarshal ollin-app.json: %v", err)
	}
	if manifest.Icon != "/icon.svg" {
		t.Fatalf("manifest.Icon = %q, want /icon.svg", manifest.Icon)
	}

	h := server.New(nil, nil)
	rec := doRequest(t, h, http.MethodGet, manifest.Icon, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s status = %d, want 200", manifest.Icon, rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "image/svg+xml") {
		t.Fatalf("GET %s Content-Type = %q, want image/svg+xml", manifest.Icon, ct)
	}
	if !strings.Contains(rec.Body.String(), "<svg") {
		t.Fatalf("GET %s body does not contain <svg", manifest.Icon)
	}
}
