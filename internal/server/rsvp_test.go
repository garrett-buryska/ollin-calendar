package server_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/garrett-buryska/ollin-calendar/internal/core"
	"github.com/garrett-buryska/ollin-calendar/internal/server"
)

func TestHouseholdInvitesAndPrivateEventRSVPAccess(t *testing.T) {
	pool := openTestDB(t)
	fc := newFakeCore(t, "test-app-token")
	h := server.New(pool, core.NewClient(fc.server.URL, "test-app-token"))

	aliceHdrs := memberHeaders(aliceID, "alice", "member")
	bobHdrs := memberHeaders(bobID, "bob", "member")
	adminHdrs := memberHeaders(adminID, "admin", "admin")

	// Alice creates a private Calendar and a private Event on it.
	calRec := doRequest(t, h, http.MethodPost, "/api/calendars", map[string]any{
		"name":       "Alice Private",
		"color":      "#1d4ed8",
		"visibility": "private",
	}, aliceHdrs)
	if calRec.Code != http.StatusCreated {
		t.Fatalf("create private calendar status = %d, want 201: %s", calRec.Code, calRec.Body.String())
	}
	var calResp struct {
		Calendar struct {
			ID string `json:"id"`
		} `json:"calendar"`
	}
	if err := json.Unmarshal(calRec.Body.Bytes(), &calResp); err != nil {
		t.Fatalf("decode calendar: %v", err)
	}

	evRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"calendar_id": calResp.Calendar.ID,
		"title":       "Secret Birthday Party",
		"description": "At the park",
		"start_at":    "2026-06-15T18:00:00Z",
		"end_at":      "2026-06-15T20:00:00Z",
		"timezone":    "UTC",
	}, aliceHdrs)
	if evRec.Code != http.StatusCreated {
		t.Fatalf("create private event status = %d, want 201: %s", evRec.Code, evRec.Body.String())
	}
	var evResp struct {
		Event struct {
			ID string `json:"id"`
		} `json:"event"`
	}
	if err := json.Unmarshal(evRec.Body.Bytes(), &evResp); err != nil {
		t.Fatalf("decode event: %v", err)
	}
	eventID := evResp.Event.ID

	// Before being invited, Bob cannot view or RSVP to Alice's private Event.
	if rec := doRequest(t, h, http.MethodGet, "/api/events/"+eventID, nil, bobHdrs); rec.Code != http.StatusForbidden {
		t.Fatalf("uninvited bob GET private event status = %d, want 403", rec.Code)
	}
	if rec := doRequest(t, h, http.MethodPut, "/api/events/"+eventID+"/rsvp", map[string]any{"status": "going"}, bobHdrs); rec.Code != http.StatusForbidden {
		t.Fatalf("uninvited bob PUT rsvp status = %d, want 403", rec.Code)
	}

	// Non-owner/non-editor cannot invite others.
	if rec := doRequest(t, h, http.MethodPost, "/api/events/"+eventID+"/rsvps", map[string]any{"member_ids": []string{adminID}}, bobHdrs); rec.Code != http.StatusForbidden {
		t.Fatalf("non-owner bob invite status = %d, want 403", rec.Code)
	}

	// Alice invites Bob.
	invRec := doRequest(t, h, http.MethodPost, "/api/events/"+eventID+"/rsvps", map[string]any{
		"member_ids": []string{bobID},
	}, aliceHdrs)
	if invRec.Code != http.StatusOK {
		t.Fatalf("invite bob status = %d, want 200: %s", invRec.Code, invRec.Body.String())
	}
	var invResp struct {
		RSVPs []struct {
			MemberID   string `json:"member_id"`
			MemberName string `json:"member_name"`
			Status     string `json:"status"`
		} `json:"rsvps"`
	}
	if err := json.Unmarshal(invRec.Body.Bytes(), &invResp); err != nil {
		t.Fatalf("decode invite response: %v", err)
	}
	if len(invResp.RSVPs) != 1 || invResp.RSVPs[0].MemberID != bobID || invResp.RSVPs[0].MemberName != "bob" || invResp.RSVPs[0].Status != "pending" {
		t.Fatalf("unexpected rsvps after invite: %+v", invResp.RSVPs)
	}

	// Bob can now view the private Event in GET /api/events/{id} and GET /api/events.
	bobGetRec := doRequest(t, h, http.MethodGet, "/api/events/"+eventID, nil, bobHdrs)
	if bobGetRec.Code != http.StatusOK {
		t.Fatalf("invited bob GET private event status = %d, want 200: %s", bobGetRec.Code, bobGetRec.Body.String())
	}
	var bobGetResp struct {
		Event struct {
			ID         string `json:"id"`
			RSVPStatus string `json:"rsvp_status"`
		} `json:"event"`
	}
	if err := json.Unmarshal(bobGetRec.Body.Bytes(), &bobGetResp); err != nil {
		t.Fatalf("decode bob get event: %v", err)
	}
	if bobGetResp.Event.RSVPStatus != "pending" {
		t.Fatalf("bob rsvp_status = %q, want pending", bobGetResp.Event.RSVPStatus)
	}

	bobListRec := doRequest(t, h, http.MethodGet, "/api/events?start=2026-06-01T00:00:00Z&end=2026-06-30T23:59:59Z", nil, bobHdrs)
	if bobListRec.Code != http.StatusOK {
		t.Fatalf("bob list events status = %d, want 200", bobListRec.Code)
	}
	var bobListResp struct {
		Events []struct {
			ID         string `json:"id"`
			RSVPStatus string `json:"rsvp_status"`
		} `json:"events"`
	}
	if err := json.Unmarshal(bobListRec.Body.Bytes(), &bobListResp); err != nil {
		t.Fatalf("decode bob list: %v", err)
	}
	if len(bobListResp.Events) != 1 || bobListResp.Events[0].ID != eventID || bobListResp.Events[0].RSVPStatus != "pending" {
		t.Fatalf("bob list events = %+v, want private invited event with pending status", bobListResp.Events)
	}

	// Admin (still uninvited) still cannot view the private Event.
	if rec := doRequest(t, h, http.MethodGet, "/api/events/"+eventID, nil, adminHdrs); rec.Code != http.StatusForbidden {
		t.Fatalf("uninvited admin GET private event status = %d, want 403", rec.Code)
	}

	// Bob updates his RSVP through going -> maybe -> declined -> invalid.
	for _, status := range []string{"going", "maybe", "declined"} {
		rsvpRec := doRequest(t, h, http.MethodPut, "/api/events/"+eventID+"/rsvp", map[string]any{
			"status": status,
		}, bobHdrs)
		if rsvpRec.Code != http.StatusOK {
			t.Fatalf("bob PUT rsvp %q status = %d, want 200: %s", status, rsvpRec.Code, rsvpRec.Body.String())
		}
	}
	if rec := doRequest(t, h, http.MethodPut, "/api/events/"+eventID+"/rsvp", map[string]any{"status": "bogus"}, bobHdrs); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid rsvp status = %d, want 400", rec.Code)
	}

	// Alice uninvites Bob; Bob loses access again.
	uninvRec := doRequest(t, h, http.MethodDelete, "/api/events/"+eventID+"/rsvps/"+bobID, nil, aliceHdrs)
	if uninvRec.Code != http.StatusOK {
		t.Fatalf("uninvite bob status = %d, want 200: %s", uninvRec.Code, uninvRec.Body.String())
	}
	if rec := doRequest(t, h, http.MethodGet, "/api/events/"+eventID, nil, bobHdrs); rec.Code != http.StatusForbidden {
		t.Fatalf("uninvited bob GET private event status = %d, want 403", rec.Code)
	}
}

func TestHouseholdFreeBusyAvailabilityAnonymized(t *testing.T) {
	pool := openTestDB(t)
	fc := newFakeCore(t, "test-app-token")
	h := server.New(pool, core.NewClient(fc.server.URL, "test-app-token"))

	aliceHdrs := memberHeaders(aliceID, "alice", "member")
	bobHdrs := memberHeaders(bobID, "bob", "member")

	// Bob creates a private Calendar with a one-off private Event and a weekly recurring private Event.
	bobCalRec := doRequest(t, h, http.MethodPost, "/api/calendars", map[string]any{
		"name":       "Bob Private",
		"color":      "#0f766e",
		"visibility": "private",
	}, bobHdrs)
	if bobCalRec.Code != http.StatusCreated {
		t.Fatalf("create bob calendar status = %d, want 201", bobCalRec.Code)
	}
	var bobCalResp struct {
		Calendar struct {
			ID string `json:"id"`
		} `json:"calendar"`
	}
	_ = json.Unmarshal(bobCalRec.Body.Bytes(), &bobCalResp)

	if rec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"calendar_id": bobCalResp.Calendar.ID,
		"title":       "Secret Doctor Appointment",
		"description": "Very private medical notes",
		"start_at":    "2026-06-15T14:00:00Z",
		"end_at":      "2026-06-15T15:00:00Z",
		"timezone":    "UTC",
	}, bobHdrs); rec.Code != http.StatusCreated {
		t.Fatalf("create bob private event status = %d, want 201", rec.Code)
	}

	if rec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"calendar_id": bobCalResp.Calendar.ID,
		"title":       "Private Therapy",
		"description": "Weekly session",
		"start_at":    "2026-06-09T10:00:00Z",
		"end_at":      "2026-06-09T11:00:00Z",
		"timezone":    "UTC",
		"rrule":       "FREQ=WEEKLY",
	}, bobHdrs); rec.Code != http.StatusCreated {
		t.Fatalf("create bob recurring private event status = %d, want 201", rec.Code)
	}

	// Alice creates two events and invites Bob; Bob accepts one ("going") and declines the other ("declined").
	aliceCalRec := doRequest(t, h, http.MethodPost, "/api/calendars", map[string]any{
		"name":       "Alice Shared",
		"color":      "#1d4ed8",
		"visibility": "household_view",
	}, aliceHdrs)
	var aliceCalResp struct {
		Calendar struct {
			ID string `json:"id"`
		} `json:"calendar"`
	}
	_ = json.Unmarshal(aliceCalRec.Body.Bytes(), &aliceCalResp)

	goingEvRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"calendar_id": aliceCalResp.Calendar.ID,
		"title":       "Dinner Prep",
		"start_at":    "2026-06-16T17:00:00Z",
		"end_at":      "2026-06-16T18:00:00Z",
		"timezone":    "UTC",
	}, aliceHdrs)
	var goingEvResp struct {
		Event struct {
			ID string `json:"id"`
		} `json:"event"`
	}
	_ = json.Unmarshal(goingEvRec.Body.Bytes(), &goingEvResp)
	_ = doRequest(t, h, http.MethodPost, "/api/events/"+goingEvResp.Event.ID+"/rsvps", map[string]any{"member_ids": []string{bobID}}, aliceHdrs)
	_ = doRequest(t, h, http.MethodPut, "/api/events/"+goingEvResp.Event.ID+"/rsvp", map[string]any{"status": "going"}, bobHdrs)

	declinedEvRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"calendar_id": aliceCalResp.Calendar.ID,
		"title":       "Optional Errand",
		"start_at":    "2026-06-17T09:00:00Z",
		"end_at":      "2026-06-17T10:00:00Z",
		"timezone":    "UTC",
	}, aliceHdrs)
	var declinedEvResp struct {
		Event struct {
			ID string `json:"id"`
		} `json:"event"`
	}
	_ = json.Unmarshal(declinedEvRec.Body.Bytes(), &declinedEvResp)
	_ = doRequest(t, h, http.MethodPost, "/api/events/"+declinedEvResp.Event.ID+"/rsvps", map[string]any{"member_ids": []string{bobID}}, aliceHdrs)
	_ = doRequest(t, h, http.MethodPut, "/api/events/"+declinedEvResp.Event.ID+"/rsvp", map[string]any{"status": "declined"}, bobHdrs)

	// Invalid requests return 400.
	if rec := doRequest(t, h, http.MethodGet, "/api/availability", nil, aliceHdrs); rec.Code != http.StatusBadRequest {
		t.Fatalf("missing start/end status = %d, want 400", rec.Code)
	}
	if rec := doRequest(t, h, http.MethodGet, "/api/availability?start=2026-06-15T00:00:00Z&end=2026-06-15T01:00:00Z&member_ids=not-a-uuid", nil, aliceHdrs); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid member_ids status = %d, want 400", rec.Code)
	}

	// Alice queries Bob's availability for 2026-06-15..2026-06-18.
	availRec := doRequest(t, h, http.MethodGet, "/api/availability?start=2026-06-15T00:00:00Z&end=2026-06-18T23:59:59Z&member_ids="+bobID, nil, aliceHdrs)
	if availRec.Code != http.StatusOK {
		t.Fatalf("GET /api/availability status = %d, want 200: %s", availRec.Code, availRec.Body.String())
	}

	rawBody := availRec.Body.String()
	for _, secret := range []string{"Secret Doctor Appointment", "Very private medical notes", "Private Therapy", "Weekly session", "Dinner Prep", "Optional Errand"} {
		if strings.Contains(rawBody, secret) {
			t.Fatalf("availability response leaked private event detail %q: %s", secret, rawBody)
		}
	}

	var availResp struct {
		Busy []struct {
			MemberID   string `json:"member_id"`
			MemberName string `json:"member_name"`
			StartAt    string `json:"start_at"`
			EndAt      string `json:"end_at"`
			AllDay     bool   `json:"all_day"`
		} `json:"busy"`
	}
	if err := json.Unmarshal(availRec.Body.Bytes(), &availResp); err != nil {
		t.Fatalf("decode availability: %v", err)
	}

	// Expect 3 busy blocks:
	// 1. Bob's private event on 2026-06-15T14:00:00Z..15:00:00Z
	// 2. Bob's recurring private event on 2026-06-16T10:00:00Z..11:00:00Z
	// 3. Alice's event Bob accepted on 2026-06-16T17:00:00Z..18:00:00Z
	// (Declined event on 2026-06-17 is excluded!)
	if len(availResp.Busy) != 3 {
		t.Fatalf("busy block count = %d, want 3: %+v", len(availResp.Busy), availResp.Busy)
	}
	if availResp.Busy[0].StartAt != "2026-06-15T14:00:00Z" || availResp.Busy[0].MemberName != "bob" {
		t.Fatalf("unexpected busy[0]: %+v", availResp.Busy[0])
	}
	if availResp.Busy[1].StartAt != "2026-06-16T10:00:00Z" {
		t.Fatalf("unexpected busy[1]: %+v", availResp.Busy[1])
	}
	if availResp.Busy[2].StartAt != "2026-06-16T17:00:00Z" {
		t.Fatalf("unexpected busy[2]: %+v", availResp.Busy[2])
	}
}
