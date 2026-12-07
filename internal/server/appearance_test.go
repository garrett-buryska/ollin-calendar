package server_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/garrett-buryska/ollin-calendar/internal/core"
	"github.com/garrett-buryska/ollin-calendar/internal/server"
)

type appearanceResponse struct {
	Appearance struct {
		MemberID           string `json:"member_id"`
		Theme              string `json:"theme"`
		AccentColor        string `json:"accent_color"`
		Density            string `json:"density"`
		ClockFormat        string `json:"clock_format"`
		WeekStartDay       string `json:"week_start_day"`
		WorkingHoursStart  string `json:"working_hours_start"`
		WorkingHoursEnd    string `json:"working_hours_end"`
		DimWeekends        bool   `json:"dim_weekends"`
		ShowDeclinedEvents bool   `json:"show_declined_events"`
	} `json:"appearance"`
}

func TestAppearanceProfilePersistenceAndValidation(t *testing.T) {
	pool := openTestDB(t)
	if _, err := pool.Exec(context.Background(), `TRUNCATE TABLE appearance_profiles RESTART IDENTITY CASCADE`); err != nil {
		t.Fatalf("truncate appearance_profiles: %v", err)
	}
	fc := newFakeCore(t, "test-token")
	coreClient := core.NewClient(fc.server.URL, "test-token")
	handler := server.New(pool, coreClient)

	// Unauthenticated requests are rejected.
	unauth := doRequest(t, handler, http.MethodGet, "/api/appearance", nil, nil)
	if unauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated GET /api/appearance, got %d", unauth.Code)
	}

	// GET returns default Appearance Profile for Alice.
	getRes := doRequest(t, handler, http.MethodGet, "/api/appearance", nil, memberHeaders(aliceID, "alice", "member"))
	if getRes.Code != http.StatusOK {
		t.Fatalf("expected 200 for GET /api/appearance, got %d: %s", getRes.Code, getRes.Body.String())
	}
	var initial appearanceResponse
	if err := json.Unmarshal(getRes.Body.Bytes(), &initial); err != nil {
		t.Fatalf("decode initial appearance: %v", err)
	}
	if initial.Appearance.Theme != "chrono-editorial" {
		t.Fatalf("expected default theme chrono-editorial, got %q", initial.Appearance.Theme)
	}
	if initial.Appearance.Density != "comfortable" {
		t.Fatalf("expected default density comfortable, got %q", initial.Appearance.Density)
	}
	if initial.Appearance.ClockFormat != "12h" {
		t.Fatalf("expected default clock_format 12h, got %q", initial.Appearance.ClockFormat)
	}
	if initial.Appearance.WeekStartDay != "sunday" {
		t.Fatalf("expected default week_start_day sunday, got %q", initial.Appearance.WeekStartDay)
	}

	// PUT updates Alice's Appearance Profile and persists across subsequent GETs.
	putBody := map[string]any{
		"theme":                "midnight-obsidian",
		"accent_color":         "#38bdf8",
		"density":              "compact",
		"clock_format":         "24h",
		"week_start_day":       "monday",
		"working_hours_start":  "08:30",
		"working_hours_end":    "18:00",
		"dim_weekends":         false,
		"show_declined_events": false,
	}
	putRes := doRequest(t, handler, http.MethodPut, "/api/appearance", putBody, memberHeaders(aliceID, "alice", "member"))
	if putRes.Code != http.StatusOK {
		t.Fatalf("expected 200 for PUT /api/appearance, got %d: %s", putRes.Code, putRes.Body.String())
	}
	var updated appearanceResponse
	if err := json.Unmarshal(putRes.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode updated appearance: %v", err)
	}
	if updated.Appearance.Theme != "midnight-obsidian" ||
		updated.Appearance.AccentColor != "#38bdf8" ||
		updated.Appearance.Density != "compact" ||
		updated.Appearance.ClockFormat != "24h" ||
		updated.Appearance.WeekStartDay != "monday" ||
		updated.Appearance.WorkingHoursStart != "08:30" ||
		updated.Appearance.WorkingHoursEnd != "18:00" ||
		updated.Appearance.DimWeekends ||
		updated.Appearance.ShowDeclinedEvents {
		t.Fatalf("unexpected updated appearance payload: %+v", updated.Appearance)
	}

	// Reload via GET confirms Postgres persistence.
	reloadRes := doRequest(t, handler, http.MethodGet, "/api/appearance", nil, memberHeaders(aliceID, "alice", "member"))
	if reloadRes.Code != http.StatusOK {
		t.Fatalf("expected 200 on reload GET /api/appearance, got %d", reloadRes.Code)
	}
	var reloaded appearanceResponse
	if err := json.Unmarshal(reloadRes.Body.Bytes(), &reloaded); err != nil {
		t.Fatalf("decode reloaded appearance: %v", err)
	}
	if reloaded.Appearance != updated.Appearance {
		t.Fatalf("reloaded appearance mismatch: got %+v, want %+v", reloaded.Appearance, updated.Appearance)
	}

	// Bob's profile remains independent from Alice's.
	bobRes := doRequest(t, handler, http.MethodGet, "/api/appearance", nil, memberHeaders(bobID, "bob", "member"))
	if bobRes.Code != http.StatusOK {
		t.Fatalf("expected 200 for Bob GET /api/appearance, got %d", bobRes.Code)
	}
	var bobProfile appearanceResponse
	if err := json.Unmarshal(bobRes.Body.Bytes(), &bobProfile); err != nil {
		t.Fatalf("decode bob appearance: %v", err)
	}
	if bobProfile.Appearance.Theme != "chrono-editorial" {
		t.Fatalf("expected Bob to have default theme chrono-editorial, got %q", bobProfile.Appearance.Theme)
	}

	// Invalid theme, accent color, or working hours are rejected with 400.
	invalidPayloads := []map[string]any{
		{"theme": "unknown-theme"},
		{"theme": "nordic-mist", "accent_color": "not-a-hex"},
		{"theme": "nordic-mist", "density": "ultra"},
		{"theme": "nordic-mist", "clock_format": "99h"},
		{"theme": "nordic-mist", "week_start_day": "wednesday"},
		{"theme": "nordic-mist", "working_hours_start": "18:00", "working_hours_end": "09:00"},
	}
	for _, payload := range invalidPayloads {
		badRes := doRequest(t, handler, http.MethodPut, "/api/appearance", payload, memberHeaders(aliceID, "alice", "member"))
		if badRes.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for invalid payload %v, got %d: %s", payload, badRes.Code, badRes.Body.String())
		}
	}
}
