package server_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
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

type fakeCore struct {
	server *httptest.Server
	token  string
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
	fc.server = httptest.NewServer(mux)
	t.Cleanup(fc.server.Close)
	return fc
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
	if _, err := pool.Exec(ctx, `TRUNCATE TABLE event_rsvps, events, calendars, appearance_profiles RESTART IDENTITY CASCADE`); err != nil {
		t.Fatalf("truncate tables: %v", err)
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

func TestEventsCRUDAndVisibility(t *testing.T) {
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

	// Invalid UUID returns 400 rather than 500.
	if rec := doRequest(t, h, http.MethodGet, "/api/events/not-a-uuid", nil, memberHeaders(bobID, "bob", "member")); rec.Code != http.StatusBadRequest {
		t.Fatalf("GET /api/events/not-a-uuid status = %d, want 400", rec.Code)
	}

	// Bob cannot view or list Alice's private event.
	bobGet := doRequest(t, h, http.MethodGet, "/api/events/"+created.Event.ID, nil, memberHeaders(bobID, "bob", "member"))
	if bobGet.Code != http.StatusForbidden {
		t.Fatalf("Bob GET private event status = %d, want 403", bobGet.Code)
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

	// Alice shares event as household_view.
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

	// Alice deletes the shared event.
	if rec := doRequest(t, h, http.MethodDelete, "/api/events/"+created.Event.ID, nil, memberHeaders(aliceID, "alice", "member")); rec.Code != http.StatusOK {
		t.Fatalf("Alice DELETE event status = %d, want 200", rec.Code)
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

func TestCalendarsCRUDReorderingAndVisibilityInheritance(t *testing.T) {
	pool := openTestDB(t)
	fc := newFakeCore(t, "test-app-token")
	h := server.New(pool, core.NewClient(fc.server.URL, "test-app-token"))

	// Unauthenticated request to /api/calendars fails with 401.
	if rec := doRequest(t, h, http.MethodGet, "/api/calendars", nil, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth GET /api/calendars status = %d, want 401", rec.Code)
	}

	// First GET /api/calendars auto-creates a default Personal calendar for Alice.
	listRec := doRequest(t, h, http.MethodGet, "/api/calendars", nil, memberHeaders(aliceID, "alice", "member"))
	if listRec.Code != http.StatusOK {
		t.Fatalf("GET /api/calendars status = %d, want 200: %s", listRec.Code, listRec.Body.String())
	}
	var calList struct {
		Calendars []struct {
			ID         string `json:"id"`
			OwnerID    string `json:"owner_id"`
			Name       string `json:"name"`
			Color      string `json:"color"`
			Visibility string `json:"visibility"`
			SortOrder  int    `json:"sort_order"`
			IsVisible  bool   `json:"is_visible"`
		} `json:"calendars"`
	}
	if err := json.NewDecoder(listRec.Body).Decode(&calList); err != nil {
		t.Fatalf("decode /api/calendars: %v", err)
	}
	if len(calList.Calendars) != 1 || calList.Calendars[0].Name != "Personal" || calList.Calendars[0].Visibility != "private" || !calList.Calendars[0].IsVisible {
		t.Fatalf("unexpected default calendars: %+v", calList.Calendars)
	}
	personalID := calList.Calendars[0].ID

	// Alice creates a shared "Family" calendar with household_view visibility.
	createCalRec := doRequest(t, h, http.MethodPost, "/api/calendars", map[string]any{
		"name":       "Family",
		"color":      "#0f766e",
		"visibility": "household_view",
	}, memberHeaders(aliceID, "alice", "member"))
	if createCalRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/calendars status = %d, want 201: %s", createCalRec.Code, createCalRec.Body.String())
	}
	var createdCal struct {
		Calendar struct {
			ID         string `json:"id"`
			Name       string `json:"name"`
			Color      string `json:"color"`
			Visibility string `json:"visibility"`
			SortOrder  int    `json:"sort_order"`
			IsVisible  bool   `json:"is_visible"`
		} `json:"calendar"`
	}
	if err := json.NewDecoder(createCalRec.Body).Decode(&createdCal); err != nil {
		t.Fatalf("decode created calendar: %v", err)
	}
	familyID := createdCal.Calendar.ID
	if createdCal.Calendar.Name != "Family" || createdCal.Calendar.Color != "#0f766e" || createdCal.Calendar.Visibility != "household_view" {
		t.Fatalf("unexpected created calendar: %+v", createdCal.Calendar)
	}

	// Bob sees his own auto-created Personal calendar AND Alice's shared Family calendar (not Alice's private Personal).
	bobListRec := doRequest(t, h, http.MethodGet, "/api/calendars", nil, memberHeaders(bobID, "bob", "member"))
	if bobListRec.Code != http.StatusOK {
		t.Fatalf("Bob GET /api/calendars status = %d, want 200", bobListRec.Code)
	}
	var bobCalList struct {
		Calendars []struct {
			ID      string `json:"id"`
			OwnerID string `json:"owner_id"`
			Name    string `json:"name"`
		} `json:"calendars"`
	}
	_ = json.NewDecoder(bobListRec.Body).Decode(&bobCalList)
	if len(bobCalList.Calendars) != 2 {
		t.Fatalf("Bob should see 2 calendars (own Personal + Alice's Family), got %d: %+v", len(bobCalList.Calendars), bobCalList.Calendars)
	}

	// Bob cannot rename or delete Alice's Family calendar.
	if rec := doRequest(t, h, http.MethodPut, "/api/calendars/"+familyID, map[string]any{
		"name": "Bob's Family",
	}, memberHeaders(bobID, "bob", "member")); rec.Code != http.StatusForbidden {
		t.Fatalf("Bob PUT Alice's calendar status = %d, want 403", rec.Code)
	}
	if rec := doRequest(t, h, http.MethodDelete, "/api/calendars/"+familyID, nil, memberHeaders(bobID, "bob", "member")); rec.Code != http.StatusForbidden {
		t.Fatalf("Bob DELETE Alice's calendar status = %d, want 403", rec.Code)
	}

	// Alice renames, recolors, and toggles visibility of her Family calendar.
	updateCalRec := doRequest(t, h, http.MethodPut, "/api/calendars/"+familyID, map[string]any{
		"name":       "Household",
		"color":      "#b45309",
		"is_visible": false,
	}, memberHeaders(aliceID, "alice", "member"))
	if updateCalRec.Code != http.StatusOK {
		t.Fatalf("Alice PUT calendar status = %d, want 200: %s", updateCalRec.Code, updateCalRec.Body.String())
	}
	var updatedCal struct {
		Calendar struct {
			Name      string `json:"name"`
			Color     string `json:"color"`
			IsVisible bool   `json:"is_visible"`
		} `json:"calendar"`
	}
	_ = json.NewDecoder(updateCalRec.Body).Decode(&updatedCal)
	if updatedCal.Calendar.Name != "Household" || updatedCal.Calendar.Color != "#b45309" || updatedCal.Calendar.IsVisible {
		t.Fatalf("unexpected updated calendar: %+v", updatedCal.Calendar)
	}

	// Alice reorders her calendars (Household before Personal).
	reorderRec := doRequest(t, h, http.MethodPut, "/api/calendars/reorder", map[string]any{
		"calendar_ids": []string{familyID, personalID},
	}, memberHeaders(aliceID, "alice", "member"))
	if reorderRec.Code != http.StatusOK {
		t.Fatalf("PUT /api/calendars/reorder status = %d, want 200: %s", reorderRec.Code, reorderRec.Body.String())
	}

	// Alice creates an Event on Household calendar without specifying visibility -> inherits household_view.
	inheritedEvRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"calendar_id": familyID,
		"title":       "Sunday Brunch",
		"start_at":    "2026-06-14T10:00:00Z",
		"end_at":      "2026-06-14T11:30:00Z",
	}, memberHeaders(aliceID, "alice", "member"))
	if inheritedEvRec.Code != http.StatusCreated {
		t.Fatalf("POST inherited event status = %d, want 201: %s", inheritedEvRec.Code, inheritedEvRec.Body.String())
	}
	var inheritedEv struct {
		Event struct {
			ID                 string  `json:"id"`
			CalendarID         string  `json:"calendar_id"`
			CalendarName       string  `json:"calendar_name"`
			CalendarColor      string  `json:"calendar_color"`
			Visibility         string  `json:"visibility"`
			VisibilityOverride *string `json:"visibility_override"`
		} `json:"event"`
	}
	_ = json.NewDecoder(inheritedEvRec.Body).Decode(&inheritedEv)
	if inheritedEv.Event.CalendarID != familyID || inheritedEv.Event.Visibility != "household_view" || inheritedEv.Event.VisibilityOverride != nil {
		t.Fatalf("expected inherited household_view event, got %+v", inheritedEv.Event)
	}

	// Bob can see Sunday Brunch because it inherits household_view.
	if rec := doRequest(t, h, http.MethodGet, "/api/events/"+inheritedEv.Event.ID, nil, memberHeaders(bobID, "bob", "member")); rec.Code != http.StatusOK {
		t.Fatalf("Bob GET inherited event status = %d, want 200", rec.Code)
	}

	// Alice creates a second Event on Household calendar with visibility_override = "private".
	privateEvRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"calendar_id":         familyID,
		"title":               "Surprise Gift Pickup",
		"start_at":            "2026-06-15T17:00:00Z",
		"end_at":              "2026-06-15T18:00:00Z",
		"visibility_override": "private",
	}, memberHeaders(aliceID, "alice", "member"))
	if privateEvRec.Code != http.StatusCreated {
		t.Fatalf("POST private override event status = %d, want 201: %s", privateEvRec.Code, privateEvRec.Body.String())
	}
	var privateEv struct {
		Event struct {
			ID                 string  `json:"id"`
			Visibility         string  `json:"visibility"`
			VisibilityOverride *string `json:"visibility_override"`
		} `json:"event"`
	}
	_ = json.NewDecoder(privateEvRec.Body).Decode(&privateEv)
	if privateEv.Event.Visibility != "private" || privateEv.Event.VisibilityOverride == nil || *privateEv.Event.VisibilityOverride != "private" {
		t.Fatalf("expected private override event, got %+v", privateEv.Event)
	}

	// Bob cannot see Surprise Gift Pickup even though it's on a shared calendar.
	if rec := doRequest(t, h, http.MethodGet, "/api/events/"+privateEv.Event.ID, nil, memberHeaders(bobID, "bob", "member")); rec.Code != http.StatusForbidden {
		t.Fatalf("Bob GET private-override event status = %d, want 403", rec.Code)
	}

	// Alice deletes her Household calendar -> cascades and deletes its events.
	if rec := doRequest(t, h, http.MethodDelete, "/api/calendars/"+familyID, nil, memberHeaders(aliceID, "alice", "member")); rec.Code != http.StatusOK {
		t.Fatalf("Alice DELETE calendar status = %d, want 200", rec.Code)
	}
	if rec := doRequest(t, h, http.MethodGet, "/api/events/"+inheritedEv.Event.ID, nil, memberHeaders(aliceID, "alice", "member")); rec.Code != http.StatusNotFound {
		t.Fatalf("GET event after calendar delete status = %d, want 404", rec.Code)
	}
}

func TestEventRichFieldsAndValidation(t *testing.T) {
	pool := openTestDB(t)
	fc := newFakeCore(t, "test-app-token")
	h := server.New(pool, core.NewClient(fc.server.URL, "test-app-token"))

	// Create event with location, meeting_url, and custom color override.
	createRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":       "Design Sync",
		"start_at":    "2026-06-15T14:00:00Z",
		"end_at":      "2026-06-15T15:00:00Z",
		"location":    "Studio A",
		"meeting_url": "https://meet.example.com/design-sync",
		"color":       "#0f766e",
	}, memberHeaders(aliceID, "alice", "member"))
	if createRec.Code != http.StatusCreated {
		t.Fatalf("POST event status = %d, want 201: %s", createRec.Code, createRec.Body.String())
	}

	var created struct {
		Event struct {
			ID         string `json:"id"`
			Location   string `json:"location"`
			MeetingURL string `json:"meeting_url"`
			Color      string `json:"color"`
		} `json:"event"`
	}
	_ = json.NewDecoder(createRec.Body).Decode(&created)
	if created.Event.Location != "Studio A" || created.Event.MeetingURL != "https://meet.example.com/design-sync" || created.Event.Color != "#0f766e" {
		t.Fatalf("expected rich fields on created event, got %+v", created.Event)
	}

	// Update event (e.g. drag-move + edit rich fields).
	updateRec := doRequest(t, h, http.MethodPut, "/api/events/"+created.Event.ID, map[string]any{
		"title":       "Design Sync",
		"start_at":    "2026-06-15T16:00:00Z",
		"end_at":      "2026-06-15T17:30:00Z",
		"location":    "Room 204",
		"meeting_url": "https://meet.example.com/updated",
		"color":       "",
	}, memberHeaders(aliceID, "alice", "member"))
	if updateRec.Code != http.StatusOK {
		t.Fatalf("PUT event status = %d, want 200: %s", updateRec.Code, updateRec.Body.String())
	}

	var updated struct {
		Event struct {
			Location   string `json:"location"`
			MeetingURL string `json:"meeting_url"`
			Color      string `json:"color"`
			StartAt    string `json:"start_at"`
			EndAt      string `json:"end_at"`
		} `json:"event"`
	}
	_ = json.NewDecoder(updateRec.Body).Decode(&updated)
	if updated.Event.Location != "Room 204" || updated.Event.MeetingURL != "https://meet.example.com/updated" || updated.Event.Color != "" {
		t.Fatalf("expected updated rich fields, got %+v", updated.Event)
	}
	if !strings.HasPrefix(updated.Event.StartAt, "2026-06-15T16:00:00") || !strings.HasPrefix(updated.Event.EndAt, "2026-06-15T17:30:00") {
		t.Fatalf("expected updated start/end times, got %s - %s", updated.Event.StartAt, updated.Event.EndAt)
	}

	// Invalid meeting_url scheme is rejected.
	badURLRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":       "Bad URL",
		"start_at":    "2026-06-15T14:00:00Z",
		"end_at":      "2026-06-15T15:00:00Z",
		"meeting_url": "javascript:alert(1)",
	}, memberHeaders(aliceID, "alice", "member"))
	if badURLRec.Code != http.StatusBadRequest {
		t.Fatalf("POST invalid meeting_url status = %d, want 400", badURLRec.Code)
	}

	// Invalid hex color is rejected.
	badColorRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":    "Bad Color",
		"start_at": "2026-06-15T14:00:00Z",
		"end_at":   "2026-06-15T15:00:00Z",
		"color":    "not-a-hex",
	}, memberHeaders(aliceID, "alice", "member"))
	if badColorRec.Code != http.StatusBadRequest {
		t.Fatalf("POST invalid color status = %d, want 400", badColorRec.Code)
	}
}
