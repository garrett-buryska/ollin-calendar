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
			RRule            string `json:"rrule"`
		} `json:"event"`
	}
	if err := json.NewDecoder(createRec.Body).Decode(&created); err != nil {
		t.Fatalf("decode created event: %v", err)
	}
	if created.Event.OwnerID != aliceID || created.Event.OwnerName != "alice" || created.Event.Visibility != "private" || created.Event.RRule != "" {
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
		"rrule":      "FREQ=MONTHLY",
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

func TestRRULEExpansion(t *testing.T) {
	pool := openTestDB(t)
	fc := newFakeCore(t, "test-app-token")
	h := server.New(pool, core.NewClient(fc.server.URL, "test-app-token"))

	// Invalid RRULE is rejected with 400.
	badRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":    "Bad Rule",
		"start_at": "2026-03-02T09:00:00Z",
		"end_at":   "2026-03-02T10:00:00Z",
		"rrule":    "FREQ=HOURLY;BOGUS=1",
	}, memberHeaders(aliceID, "alice", "member"))
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("POST invalid rrule status = %d, want 400", badRec.Code)
	}

	// 1. WEEKLY with INTERVAL=2, BYDAY=MO,WE, COUNT=4 starting Mon 2026-03-02.
	// Expected occurrences: Mar 2 (Mo), Mar 4 (We), Mar 16 (Mo), Mar 18 (We).
	weeklyRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":    "Biweekly Standup",
		"start_at": "2026-03-02T15:00:00Z",
		"end_at":   "2026-03-02T15:30:00Z",
		"timezone": "America/Chicago",
		"rrule":    "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4",
	}, memberHeaders(aliceID, "alice", "member"))
	if weeklyRec.Code != http.StatusCreated {
		t.Fatalf("create weekly rrule status = %d, want 201: %s", weeklyRec.Code, weeklyRec.Body.String())
	}

	// 2. MONTHLY ordinal weekday: 2nd Tuesday (BYDAY=2TU), COUNT=3 starting Tue 2026-03-10.
	// Expected: Mar 10, Apr 14, May 12.
	monthlyRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":    "2nd Tuesday Sync",
		"start_at": "2026-03-10T10:00:00Z",
		"end_at":   "2026-03-10T11:00:00Z",
		"timezone": "UTC",
		"rrule":    "FREQ=MONTHLY;BYDAY=2TU;COUNT=3",
	}, memberHeaders(aliceID, "alice", "member"))
	if monthlyRec.Code != http.StatusCreated {
		t.Fatalf("create monthly ordinal rrule status = %d, want 201: %s", monthlyRec.Code, monthlyRec.Body.String())
	}

	// 3. DAILY with INTERVAL=2, UNTIL=20260306T235959Z starting 2026-03-01.
	// Expected: Mar 1, Mar 3, Mar 5.
	dailyRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":    "Every Other Day",
		"start_at": "2026-03-01T08:00:00Z",
		"end_at":   "2026-03-01T08:30:00Z",
		"timezone": "UTC",
		"rrule":    "FREQ=DAILY;INTERVAL=2;UNTIL=20260306T235959Z",
	}, memberHeaders(aliceID, "alice", "member"))
	if dailyRec.Code != http.StatusCreated {
		t.Fatalf("create daily rrule status = %d, want 201: %s", dailyRec.Code, dailyRec.Body.String())
	}

	// 4. MONTHLY with BYMONTHDAY=15,-1 and COUNT=4 starting 2026-03-15.
	// Expected: Mar 15, Mar 31, Apr 15, Apr 30.
	monthDayRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":    "Mid & End Month",
		"start_at": "2026-03-15T12:00:00Z",
		"end_at":   "2026-03-15T13:00:00Z",
		"timezone": "UTC",
		"rrule":    "FREQ=MONTHLY;BYMONTHDAY=15,-1;COUNT=4",
	}, memberHeaders(aliceID, "alice", "member"))
	if monthDayRec.Code != http.StatusCreated {
		t.Fatalf("create bymonthday rrule status = %d, want 201: %s", monthDayRec.Code, monthDayRec.Body.String())
	}

	// 5. YEARLY with COUNT=2 starting 2026-03-20.
	// Expected: 2026-03-20, 2027-03-20.
	yearlyRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":    "Annual Review",
		"start_at": "2026-03-20T16:00:00Z",
		"end_at":   "2026-03-20T17:00:00Z",
		"timezone": "UTC",
		"rrule":    "FREQ=YEARLY;COUNT=2",
	}, memberHeaders(aliceID, "alice", "member"))
	if yearlyRec.Code != http.StatusCreated {
		t.Fatalf("create yearly rrule status = %d, want 201: %s", yearlyRec.Code, yearlyRec.Body.String())
	}

	listRec := doRequest(t, h, http.MethodGet, "/api/events?start=2026-03-01T00:00:00Z&end=2027-06-01T00:00:00Z", nil, memberHeaders(aliceID, "alice", "member"))
	if listRec.Code != http.StatusOK {
		t.Fatalf("list events status = %d, want 200: %s", listRec.Code, listRec.Body.String())
	}
	var resp struct {
		Events []struct {
			Title   string `json:"title"`
			StartAt string `json:"start_at"`
			RRule   string `json:"rrule"`
		} `json:"events"`
	}
	if err := json.NewDecoder(listRec.Body).Decode(&resp); err != nil {
		t.Fatalf("decode list: %v", err)
	}

	byTitle := map[string][]string{}
	for _, ev := range resp.Events {
		byTitle[ev.Title] = append(byTitle[ev.Title], ev.StartAt)
	}

	// Note: America/Chicago transitions from CST (-06:00) to CDT (-05:00) on 2026-03-08,
	// so 09:00 CST (15:00Z) becomes 09:00 CDT (14:00Z) after DST!
	wantWeekly := []string{
		"2026-03-02T15:00:00Z",
		"2026-03-04T15:00:00Z",
		"2026-03-16T14:00:00Z",
		"2026-03-18T14:00:00Z",
	}
	if got := byTitle["Biweekly Standup"]; len(got) != len(wantWeekly) {
		t.Fatalf("Biweekly Standup occurrences = %v, want %v", got, wantWeekly)
	} else {
		for i := range wantWeekly {
			if got[i] != wantWeekly[i] {
				t.Fatalf("Biweekly Standup[%d] = %s, want %s", i, got[i], wantWeekly[i])
			}
		}
	}

	wantMonthly := []string{
		"2026-03-10T10:00:00Z",
		"2026-04-14T10:00:00Z",
		"2026-05-12T10:00:00Z",
	}
	if got := byTitle["2nd Tuesday Sync"]; len(got) != len(wantMonthly) {
		t.Fatalf("2nd Tuesday Sync occurrences = %v, want %v", got, wantMonthly)
	} else {
		for i := range wantMonthly {
			if got[i] != wantMonthly[i] {
				t.Fatalf("2nd Tuesday Sync[%d] = %s, want %s", i, got[i], wantMonthly[i])
			}
		}
	}

	wantDaily := []string{
		"2026-03-01T08:00:00Z",
		"2026-03-03T08:00:00Z",
		"2026-03-05T08:00:00Z",
	}
	if got := byTitle["Every Other Day"]; len(got) != len(wantDaily) {
		t.Fatalf("Every Other Day occurrences = %v, want %v", got, wantDaily)
	} else {
		for i := range wantDaily {
			if got[i] != wantDaily[i] {
				t.Fatalf("Every Other Day[%d] = %s, want %s", i, got[i], wantDaily[i])
			}
		}
	}

	wantMonthDay := []string{
		"2026-03-15T12:00:00Z",
		"2026-03-31T12:00:00Z",
		"2026-04-15T12:00:00Z",
		"2026-04-30T12:00:00Z",
	}
	if got := byTitle["Mid & End Month"]; len(got) != len(wantMonthDay) {
		t.Fatalf("Mid & End Month occurrences = %v, want %v", got, wantMonthDay)
	} else {
		for i := range wantMonthDay {
			if got[i] != wantMonthDay[i] {
				t.Fatalf("Mid & End Month[%d] = %s, want %s", i, got[i], wantMonthDay[i])
			}
		}
	}

	wantYearly := []string{
		"2026-03-20T16:00:00Z",
		"2027-03-20T16:00:00Z",
	}
	if got := byTitle["Annual Review"]; len(got) != len(wantYearly) {
		t.Fatalf("Annual Review occurrences = %v, want %v", got, wantYearly)
	} else {
		for i := range wantYearly {
			if got[i] != wantYearly[i] {
				t.Fatalf("Annual Review[%d] = %s, want %s", i, got[i], wantYearly[i])
			}
		}
	}
}

func TestSingleOccurrenceExceptions(t *testing.T) {
	pool := openTestDB(t)
	fc := newFakeCore(t, "test-app-token")
	h := server.New(pool, core.NewClient(fc.server.URL, "test-app-token"))

	createRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":      "Weekly Standup",
		"start_at":   "2026-04-06T09:00:00Z",
		"end_at":     "2026-04-06T10:00:00Z",
		"timezone":   "UTC",
		"rrule":      "FREQ=WEEKLY;COUNT=4",
		"visibility": "household_edit",
	}, memberHeaders(aliceID, "alice", "member"))
	if createRec.Code != http.StatusCreated {
		t.Fatalf("create recurring event status = %d, want 201: %s", createRec.Code, createRec.Body.String())
	}
	var created struct {
		Event struct {
			ID string `json:"id"`
		} `json:"event"`
	}
	_ = json.NewDecoder(createRec.Body).Decode(&created)

	// Override 2nd occurrence (2026-04-13) with scope=this_event.
	editRec := doRequest(t, h, http.MethodPut, "/api/events/"+created.Event.ID, map[string]any{
		"title":         "Special Standup",
		"start_at":      "2026-04-13T11:00:00Z",
		"end_at":        "2026-04-13T12:00:00Z",
		"timezone":      "UTC",
		"scope":         "this_event",
		"occurrence_at": "2026-04-13T09:00:00Z",
	}, memberHeaders(aliceID, "alice", "member"))
	if editRec.Code != http.StatusOK {
		t.Fatalf("edit this_event status = %d, want 200: %s", editRec.Code, editRec.Body.String())
	}

	// Cancel 3rd occurrence (2026-04-20) with scope=this_event.
	delRec := doRequest(t, h, http.MethodDelete, "/api/events/"+created.Event.ID+"?scope=this_event&occurrence_at=2026-04-20T09:00:00Z", nil, memberHeaders(aliceID, "alice", "member"))
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete this_event status = %d, want 200: %s", delRec.Code, delRec.Body.String())
	}

	listRec := doRequest(t, h, http.MethodGet, "/api/events?start=2026-04-01T00:00:00Z&end=2026-05-01T00:00:00Z", nil, memberHeaders(aliceID, "alice", "member"))
	if listRec.Code != http.StatusOK {
		t.Fatalf("list events status = %d, want 200: %s", listRec.Code, listRec.Body.String())
	}
	var resp struct {
		Events []struct {
			Title        string  `json:"title"`
			StartAt      string  `json:"start_at"`
			EndAt        string  `json:"end_at"`
			OccurrenceAt *string `json:"occurrence_at"`
			IsException  bool    `json:"is_exception"`
		} `json:"events"`
	}
	_ = json.NewDecoder(listRec.Body).Decode(&resp)

	if len(resp.Events) != 3 {
		t.Fatalf("len(events) = %d, want 3: %+v", len(resp.Events), resp.Events)
	}
	if resp.Events[0].Title != "Weekly Standup" || resp.Events[0].StartAt != "2026-04-06T09:00:00Z" || resp.Events[0].IsException {
		t.Fatalf("event[0] = %+v", resp.Events[0])
	}
	if resp.Events[1].Title != "Special Standup" || resp.Events[1].StartAt != "2026-04-13T11:00:00Z" || !resp.Events[1].IsException {
		t.Fatalf("event[1] = %+v", resp.Events[1])
	}
	if resp.Events[1].OccurrenceAt == nil || *resp.Events[1].OccurrenceAt != "2026-04-13T09:00:00Z" {
		t.Fatalf("event[1].OccurrenceAt = %v, want 2026-04-13T09:00:00Z", resp.Events[1].OccurrenceAt)
	}
	if resp.Events[2].Title != "Weekly Standup" || resp.Events[2].StartAt != "2026-04-27T09:00:00Z" || resp.Events[2].IsException {
		t.Fatalf("event[2] = %+v", resp.Events[2])
	}
}

func TestSeriesSplittingAndAllEvents(t *testing.T) {
	pool := openTestDB(t)
	fc := newFakeCore(t, "test-app-token")
	h := server.New(pool, core.NewClient(fc.server.URL, "test-app-token"))

	createRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"title":    "Old Standup",
		"start_at": "2026-05-04T09:00:00Z",
		"end_at":   "2026-05-04T09:30:00Z",
		"timezone": "UTC",
		"rrule":    "FREQ=WEEKLY;COUNT=5",
	}, memberHeaders(aliceID, "alice", "member"))
	if createRec.Code != http.StatusCreated {
		t.Fatalf("create recurring event status = %d, want 201: %s", createRec.Code, createRec.Body.String())
	}
	var created struct {
		Event struct {
			ID string `json:"id"`
		} `json:"event"`
	}
	_ = json.NewDecoder(createRec.Body).Decode(&created)

	// Split at 3rd occurrence (2026-05-18) with scope=this_and_following.
	splitRec := doRequest(t, h, http.MethodPut, "/api/events/"+created.Event.ID, map[string]any{
		"title":         "New Standup",
		"start_at":      "2026-05-18T10:00:00Z",
		"end_at":        "2026-05-18T11:00:00Z",
		"timezone":      "UTC",
		"rrule":         "FREQ=WEEKLY;COUNT=3",
		"scope":         "this_and_following",
		"occurrence_at": "2026-05-18T09:00:00Z",
	}, memberHeaders(aliceID, "alice", "member"))
	if splitRec.Code != http.StatusOK {
		t.Fatalf("split series status = %d, want 200: %s", splitRec.Code, splitRec.Body.String())
	}
	var splitResp struct {
		Event struct {
			ID string `json:"id"`
		} `json:"event"`
	}
	_ = json.NewDecoder(splitRec.Body).Decode(&splitResp)
	if splitResp.Event.ID == "" || splitResp.Event.ID == created.Event.ID {
		t.Fatalf("expected new series ID after split, got %q (orig %q)", splitResp.Event.ID, created.Event.ID)
	}

	listRec := doRequest(t, h, http.MethodGet, "/api/events?start=2026-05-01T00:00:00Z&end=2026-06-15T00:00:00Z", nil, memberHeaders(aliceID, "alice", "member"))
	var listResp struct {
		Events []struct {
			ID      string `json:"id"`
			Title   string `json:"title"`
			StartAt string `json:"start_at"`
		} `json:"events"`
	}
	_ = json.NewDecoder(listRec.Body).Decode(&listResp)
	if len(listResp.Events) != 5 {
		t.Fatalf("len(events) after split = %d, want 5: %+v", len(listResp.Events), listResp.Events)
	}
	if listResp.Events[0].Title != "Old Standup" || listResp.Events[1].Title != "Old Standup" {
		t.Fatalf("expected first 2 to be Old Standup: %+v", listResp.Events[:2])
	}
	if listResp.Events[2].Title != "New Standup" || listResp.Events[2].StartAt != "2026-05-18T10:00:00Z" ||
		listResp.Events[3].Title != "New Standup" || listResp.Events[4].Title != "New Standup" {
		t.Fatalf("expected last 3 to be New Standup: %+v", listResp.Events[2:])
	}

	// Delete New Standup from 2026-05-25 onwards with scope=this_and_following.
	delFollowRec := doRequest(t, h, http.MethodDelete, "/api/events/"+splitResp.Event.ID+"?scope=this_and_following&occurrence_at=2026-05-25T10:00:00Z", nil, memberHeaders(aliceID, "alice", "member"))
	if delFollowRec.Code != http.StatusOK {
		t.Fatalf("delete this_and_following status = %d, want 200: %s", delFollowRec.Code, delFollowRec.Body.String())
	}

	listAfterDel := doRequest(t, h, http.MethodGet, "/api/events?start=2026-05-01T00:00:00Z&end=2026-06-15T00:00:00Z", nil, memberHeaders(aliceID, "alice", "member"))
	listResp.Events = nil
	_ = json.NewDecoder(listAfterDel.Body).Decode(&listResp)
	if len(listResp.Events) != 3 {
		t.Fatalf("len(events) after this_and_following delete = %d, want 3: %+v", len(listResp.Events), listResp.Events)
	}

	// Edit Old Standup with scope=all_events.
	editAllRec := doRequest(t, h, http.MethodPut, "/api/events/"+created.Event.ID, map[string]any{
		"title":    "Renamed Old Standup",
		"start_at": "2026-05-04T09:00:00Z",
		"end_at":   "2026-05-04T09:30:00Z",
		"timezone": "UTC",
		"scope":    "all_events",
	}, memberHeaders(aliceID, "alice", "member"))
	if editAllRec.Code != http.StatusOK {
		t.Fatalf("edit all_events status = %d, want 200: %s", editAllRec.Code, editAllRec.Body.String())
	}

	listAfterAll := doRequest(t, h, http.MethodGet, "/api/events?start=2026-05-01T00:00:00Z&end=2026-06-15T00:00:00Z", nil, memberHeaders(aliceID, "alice", "member"))
	listResp.Events = nil
	_ = json.NewDecoder(listAfterAll.Body).Decode(&listResp)
	if len(listResp.Events) != 3 || listResp.Events[0].Title != "Renamed Old Standup" || listResp.Events[1].Title != "Renamed Old Standup" {
		t.Fatalf("expected Renamed Old Standup for first 2 events: %+v", listResp.Events)
	}
}
