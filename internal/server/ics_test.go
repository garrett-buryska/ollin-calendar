package server_test

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/garrett-buryska/ollin-calendar/internal/calendar"
	"github.com/garrett-buryska/ollin-calendar/internal/core"
	"github.com/garrett-buryska/ollin-calendar/internal/server"
)

func TestICSExportAndImportRoundTrip(t *testing.T) {
	pool := openTestDB(t)
	fc := newFakeCore(t, "test-app-token")
	h := server.New(pool, core.NewClient(fc.server.URL, "test-app-token"))

	aliceHdrs := memberHeaders(aliceID, "alice", "member")
	bobHdrs := memberHeaders(bobID, "bob", "member")

	// Unauthenticated requests fail with 401.
	if rec := doRequest(t, h, http.MethodGet, "/api/ics/export", nil, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("GET /api/ics/export unauth = %d, want 401", rec.Code)
	}
	if rec := doRequest(t, h, http.MethodPost, "/api/ics/import", map[string]any{"ics": "BEGIN:VCALENDAR\nEND:VCALENDAR"}, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("POST /api/ics/import unauth = %d, want 401", rec.Code)
	}

	// Create source calendar for Alice.
	srcCalRec := doRequest(t, h, http.MethodPost, "/api/calendars", map[string]any{
		"name":       "Work",
		"color":      "#1d4ed8",
		"visibility": "private",
	}, aliceHdrs)
	if srcCalRec.Code != http.StatusCreated {
		t.Fatalf("create source calendar = %d: %s", srcCalRec.Code, srcCalRec.Body.String())
	}
	var srcCalResp struct {
		Calendar calendar.Calendar `json:"calendar"`
	}
	if err := json.Unmarshal(srcCalRec.Body.Bytes(), &srcCalResp); err != nil {
		t.Fatalf("decode source calendar: %v", err)
	}
	srcCalID := srcCalResp.Calendar.ID

	// Create an all-day event.
	allDayRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"calendar_id": srcCalID,
		"title":       "Company Offsite",
		"description": "Quarterly planning, day 1; bring laptop",
		"location":    "Austin, TX",
		"start_at":    "2026-06-10T00:00:00Z",
		"end_at":      "2026-06-10T23:59:59Z",
		"all_day":     true,
		"timezone":    "UTC",
	}, aliceHdrs)
	if allDayRec.Code != http.StatusCreated {
		t.Fatalf("create all-day event = %d: %s", allDayRec.Code, allDayRec.Body.String())
	}

	// Create a recurring event in America/Chicago (CDT = UTC-5 in June).
	// Monday June 1, 2026 09:00 CDT = 14:00Z, 10:00 CDT = 15:00Z.
	// Occurrences: Jun 1 (Mon), Jun 3 (Wed), Jun 8 (Mon), Jun 10 (Wed), Jun 15 (Mon).
	recEvRec := doRequest(t, h, http.MethodPost, "/api/events", map[string]any{
		"calendar_id": srcCalID,
		"title":       "Team Standup",
		"location":    "Room 4B",
		"start_at":    "2026-06-01T14:00:00Z",
		"end_at":      "2026-06-01T15:00:00Z",
		"all_day":     false,
		"timezone":    "America/Chicago",
		"rrule":       "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=5",
	}, aliceHdrs)
	if recEvRec.Code != http.StatusCreated {
		t.Fatalf("create recurring event = %d: %s", recEvRec.Code, recEvRec.Body.String())
	}
	var recEvResp struct {
		Event calendar.Event `json:"event"`
	}
	if err := json.Unmarshal(recEvRec.Body.Bytes(), &recEvResp); err != nil {
		t.Fatalf("decode recurring event: %v", err)
	}
	recEvID := recEvResp.Event.ID

	// Cancel the Jun 3 occurrence (EXDATE).
	cancelRec := doRequest(t, h, http.MethodDelete, "/api/events/"+recEvID+"?scope=this_event&occurrence_at=2026-06-03T14:00:00Z", nil, aliceHdrs)
	if cancelRec.Code != http.StatusOK {
		t.Fatalf("cancel occurrence = %d: %s", cancelRec.Code, cancelRec.Body.String())
	}

	// Modify the Jun 8 occurrence (RECURRENCE-ID).
	modRec := doRequest(t, h, http.MethodPut, "/api/events/"+recEvID, map[string]any{
		"calendar_id":   srcCalID,
		"title":         "Team Standup (Extended)",
		"location":      "Main Hall",
		"start_at":      "2026-06-08T15:00:00Z",
		"end_at":        "2026-06-08T16:30:00Z",
		"all_day":       false,
		"timezone":      "America/Chicago",
		"scope":         "this_event",
		"occurrence_at": "2026-06-08T14:00:00Z",
	}, aliceHdrs)
	if modRec.Code != http.StatusOK {
		t.Fatalf("modify occurrence = %d: %s", modRec.Code, modRec.Body.String())
	}

	// Export single calendar.
	exportRec := doRequest(t, h, http.MethodGet, "/api/ics/export?calendar_id="+srcCalID, nil, aliceHdrs)
	if exportRec.Code != http.StatusOK {
		t.Fatalf("export .ics = %d: %s", exportRec.Code, exportRec.Body.String())
	}
	if ct := exportRec.Header().Get("Content-Type"); !strings.Contains(ct, "text/calendar") {
		t.Fatalf("Content-Type = %q, want text/calendar", ct)
	}
	icsText := exportRec.Body.String()
	for _, want := range []string{
		"BEGIN:VCALENDAR",
		"DTSTART;VALUE=DATE:20260610",
		"DTEND;VALUE=DATE:20260611",
		"RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=5",
		"EXDATE;TZID=America/Chicago:20260603T090000",
		"RECURRENCE-ID;TZID=America/Chicago:20260608T090000",
		"SUMMARY:Team Standup (Extended)",
	} {
		if !strings.Contains(icsText, want) {
			t.Fatalf("exported .ics missing %q\n---\n%s", want, icsText)
		}
	}

	// Bob cannot import into Alice's private calendar.
	forbiddenImport := doRequest(t, h, http.MethodPost, "/api/ics/import", map[string]any{
		"calendar_id": srcCalID,
		"ics":         icsText,
	}, bobHdrs)
	if forbiddenImport.Code != http.StatusForbidden {
		t.Fatalf("Bob import into Alice private calendar = %d, want 403", forbiddenImport.Code)
	}

	// Create a target calendar for Alice and import the exported .ics via multipart/form-data.
	dstCalRec := doRequest(t, h, http.MethodPost, "/api/calendars", map[string]any{
		"name":       "Imported Work",
		"color":      "#059669",
		"visibility": "private",
	}, aliceHdrs)
	if dstCalRec.Code != http.StatusCreated {
		t.Fatalf("create target calendar = %d: %s", dstCalRec.Code, dstCalRec.Body.String())
	}
	var dstCalResp struct {
		Calendar calendar.Calendar `json:"calendar"`
	}
	if err := json.Unmarshal(dstCalRec.Body.Bytes(), &dstCalResp); err != nil {
		t.Fatalf("decode target calendar: %v", err)
	}
	dstCalID := dstCalResp.Calendar.ID

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	if err := mw.WriteField("calendar_id", dstCalID); err != nil {
		t.Fatalf("write calendar_id field: %v", err)
	}
	part, err := mw.CreateFormFile("file", "work.ics")
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	if _, err := part.Write([]byte(icsText)); err != nil {
		t.Fatalf("write ics bytes: %v", err)
	}
	if err := mw.Close(); err != nil {
		t.Fatalf("close multipart writer: %v", err)
	}

	importReq := httptest.NewRequest(http.MethodPost, "/api/ics/import", &body)
	importReq.Header.Set("Content-Type", mw.FormDataContentType())
	for k, v := range aliceHdrs {
		importReq.Header.Set(k, v)
	}
	importRec := httptest.NewRecorder()
	h.ServeHTTP(importRec, importReq)
	if importRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/ics/import = %d: %s", importRec.Code, importRec.Body.String())
	}
	var importResp struct {
		CalendarID         string `json:"calendar_id"`
		ImportedEvents     int    `json:"imported_events"`
		ImportedExceptions int    `json:"imported_exceptions"`
	}
	if err := json.Unmarshal(importRec.Body.Bytes(), &importResp); err != nil {
		t.Fatalf("decode import response: %v", err)
	}
	if importResp.CalendarID != dstCalID || importResp.ImportedEvents != 2 || importResp.ImportedExceptions != 2 {
		t.Fatalf("unexpected import counts: %+v", importResp)
	}

	// Verify imported events and occurrence exceptions on the target calendar.
	listRec := doRequest(t, h, http.MethodGet, "/api/events?calendar_ids="+dstCalID+"&start=2026-06-01T00:00:00Z&end=2026-06-30T23:59:59Z", nil, aliceHdrs)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list imported events = %d: %s", listRec.Code, listRec.Body.String())
	}
	var listResp struct {
		Events []calendar.Event `json:"events"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("decode imported events: %v", err)
	}

	// Expected: 1 all-day event (Jun 10) + 4 remaining occurrences of Team Standup (Jun 1, Jun 8 extended, Jun 10, Jun 15) = 5.
	if len(listResp.Events) != 5 {
		t.Fatalf("got %d imported expanded events, want 5: %+v", len(listResp.Events), listResp.Events)
	}

	var foundAllDay, foundExtended bool
	for _, ev := range listResp.Events {
		if ev.Title == "Company Offsite" {
			foundAllDay = true
			if !ev.AllDay || ev.Location != "Austin, TX" || ev.Description != "Quarterly planning, day 1; bring laptop" {
				t.Fatalf("all-day event mismatch: %+v", ev)
			}
			if ev.StartAt.Format("2006-01-02T15:04:05Z") != "2026-06-10T00:00:00Z" || ev.EndAt.Format("2006-01-02T15:04:05Z") != "2026-06-10T23:59:59Z" {
				t.Fatalf("all-day dates mismatch: start=%s end=%s", ev.StartAt, ev.EndAt)
			}
		}
		if ev.Title == "Team Standup (Extended)" {
			foundExtended = true
			if !ev.IsException || ev.Location != "Main Hall" {
				t.Fatalf("exception event mismatch: %+v", ev)
			}
		}
		if ev.StartAt.Format("2006-06-03T14:00:00Z") == "2026-06-03T14:00:00Z" && ev.Title == "Team Standup" {
			t.Fatalf("cancelled Jun 3 occurrence should not appear: %+v", ev)
		}
	}
	if !foundAllDay || !foundExtended {
		t.Fatalf("missing expected imported events: foundAllDay=%v foundExtended=%v", foundAllDay, foundExtended)
	}

	// Exporting all visible calendars without calendar_id returns both calendars' events.
	allExportRec := doRequest(t, h, http.MethodGet, "/api/ics/export", nil, aliceHdrs)
	if allExportRec.Code != http.StatusOK {
		t.Fatalf("export all visible = %d: %s", allExportRec.Code, allExportRec.Body.String())
	}
	if !strings.Contains(allExportRec.Body.String(), "SUMMARY:Company Offsite") {
		t.Fatalf("all-visible export missing Company Offsite")
	}
}
