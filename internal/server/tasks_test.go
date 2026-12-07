package server_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/garrett-buryska/ollin-calendar/internal/calendar"
	"github.com/garrett-buryska/ollin-calendar/internal/core"
	"github.com/garrett-buryska/ollin-calendar/internal/server"
)

func TestTasksCRUDAndTimeBlockScheduling(t *testing.T) {
	pool := openTestDB(t)
	if _, err := pool.Exec(context.Background(), `TRUNCATE TABLE tasks RESTART IDENTITY CASCADE`); err != nil {
		t.Fatalf("truncate tasks: %v", err)
	}
	fc := newFakeCore(t, "test-app-token")
	h := server.New(pool, core.NewClient(fc.server.URL, "test-app-token"))

	aliceHdrs := memberHeaders(aliceID, "alice", "member")
	bobHdrs := memberHeaders(bobID, "bob", "member")

	// Unauthenticated request fails with 401.
	if rec := doRequest(t, h, http.MethodGet, "/api/tasks", nil, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("GET /api/tasks unauth = %d, want 401", rec.Code)
	}

	// Ensure Alice has a calendar to schedule Time Blocks onto.
	calRec := doRequest(t, h, http.MethodPost, "/api/calendars", map[string]any{
		"name":       "Focus",
		"color":      "#0f766e",
		"visibility": "private",
	}, aliceHdrs)
	if calRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/calendars = %d: %s", calRec.Code, calRec.Body.String())
	}
	var calResp struct {
		Calendar calendar.Calendar `json:"calendar"`
	}
	if err := json.Unmarshal(calRec.Body.Bytes(), &calResp); err != nil {
		t.Fatalf("decode calendar: %v", err)
	}

	// Validation: empty title, invalid priority, invalid time block range.
	if rec := doRequest(t, h, http.MethodPost, "/api/tasks", map[string]any{"title": "   "}, aliceHdrs); rec.Code != http.StatusBadRequest {
		t.Fatalf("empty title = %d, want 400", rec.Code)
	}
	if rec := doRequest(t, h, http.MethodPost, "/api/tasks", map[string]any{"title": "Test", "priority": "urgent"}, aliceHdrs); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid priority = %d, want 400", rec.Code)
	}
	if rec := doRequest(t, h, http.MethodPost, "/api/tasks", map[string]any{
		"title":           "Bad block",
		"scheduled_start": "2026-12-07T10:00:00Z",
		"scheduled_end":   "2026-12-07T09:00:00Z",
	}, aliceHdrs); rec.Code != http.StatusBadRequest {
		t.Fatalf("end before start = %d, want 400", rec.Code)
	}

	// Create an unscheduled task.
	due := "2026-12-10"
	createRec := doRequest(t, h, http.MethodPost, "/api/tasks", map[string]any{
		"title":            "Prepare Q4 budget",
		"priority":         "high",
		"due_date":         due,
		"duration_minutes": 45,
	}, aliceHdrs)
	if createRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/tasks = %d: %s", createRec.Code, createRec.Body.String())
	}
	var createdResp struct {
		Task calendar.Task `json:"task"`
	}
	if err := json.Unmarshal(createRec.Body.Bytes(), &createdResp); err != nil {
		t.Fatalf("decode created task: %v", err)
	}
	task := createdResp.Task
	if task.Title != "Prepare Q4 budget" || task.Priority != calendar.TaskPriorityHigh || task.DurationMinutes != 45 || task.Completed {
		t.Fatalf("unexpected created task: %+v", task)
	}
	if task.DueDate == nil || *task.DueDate != due {
		t.Fatalf("due_date = %v, want %q", task.DueDate, due)
	}

	// Bob cannot see Alice's task in list or access it directly.
	bobListRec := doRequest(t, h, http.MethodGet, "/api/tasks", nil, bobHdrs)
	if bobListRec.Code != http.StatusOK {
		t.Fatalf("Bob GET /api/tasks = %d", bobListRec.Code)
	}
	var bobList struct {
		Tasks []calendar.Task `json:"tasks"`
	}
	_ = json.Unmarshal(bobListRec.Body.Bytes(), &bobList)
	if len(bobList.Tasks) != 0 {
		t.Fatalf("expected 0 tasks for Bob, got %d", len(bobList.Tasks))
	}
	if rec := doRequest(t, h, http.MethodPut, "/api/tasks/"+task.ID, map[string]any{"completed": true}, bobHdrs); rec.Code != http.StatusForbidden {
		t.Fatalf("Bob PUT Alice task = %d, want 403", rec.Code)
	}
	if rec := doRequest(t, h, http.MethodDelete, "/api/tasks/"+task.ID, nil, bobHdrs); rec.Code != http.StatusForbidden {
		t.Fatalf("Bob DELETE Alice task = %d, want 403", rec.Code)
	}

	// Schedule the task as a Time Block on Alice's calendar.
	schedStart := time.Date(2026, 12, 7, 14, 0, 0, 0, time.UTC)
	schedEnd := time.Date(2026, 12, 7, 14, 45, 0, 0, time.UTC)
	schedRec := doRequest(t, h, http.MethodPut, "/api/tasks/"+task.ID, map[string]any{
		"calendar_id":     calResp.Calendar.ID,
		"scheduled_start": schedStart.Format(time.RFC3339),
		"scheduled_end":   schedEnd.Format(time.RFC3339),
	}, aliceHdrs)
	if schedRec.Code != http.StatusOK {
		t.Fatalf("PUT schedule task = %d: %s", schedRec.Code, schedRec.Body.String())
	}
	var schedResp struct {
		Task calendar.Task `json:"task"`
	}
	if err := json.Unmarshal(schedRec.Body.Bytes(), &schedResp); err != nil {
		t.Fatalf("decode scheduled task: %v", err)
	}
	if schedResp.Task.CalendarID == nil || *schedResp.Task.CalendarID != calResp.Calendar.ID {
		t.Fatalf("calendar_id = %v, want %q", schedResp.Task.CalendarID, calResp.Calendar.ID)
	}
	if schedResp.Task.CalendarColor != "#0f766e" {
		t.Fatalf("calendar_color = %q, want #0f766e", schedResp.Task.CalendarColor)
	}
	if schedResp.Task.ScheduledStart == nil || !schedResp.Task.ScheduledStart.Equal(schedStart) {
		t.Fatalf("scheduled_start = %v, want %v", schedResp.Task.ScheduledStart, schedStart)
	}
	if schedResp.Task.ScheduledEnd == nil || !schedResp.Task.ScheduledEnd.Equal(schedEnd) {
		t.Fatalf("scheduled_end = %v, want %v", schedResp.Task.ScheduledEnd, schedEnd)
	}

	// Complete the task and verify completed_at is populated, while scheduling stays intact.
	compRec := doRequest(t, h, http.MethodPut, "/api/tasks/"+task.ID, map[string]any{
		"completed": true,
	}, aliceHdrs)
	if compRec.Code != http.StatusOK {
		t.Fatalf("PUT complete task = %d: %s", compRec.Code, compRec.Body.String())
	}
	var compResp struct {
		Task calendar.Task `json:"task"`
	}
	_ = json.Unmarshal(compRec.Body.Bytes(), &compResp)
	if !compResp.Task.Completed || compResp.Task.CompletedAt == nil {
		t.Fatalf("expected completed=true and completed_at set, got %+v", compResp.Task)
	}
	if compResp.Task.ScheduledStart == nil {
		t.Fatalf("expected scheduled_start preserved on completion")
	}

	// Unschedule the Time Block and uncomplete the task.
	unschedRec := doRequest(t, h, http.MethodPut, "/api/tasks/"+task.ID, map[string]any{
		"completed":       false,
		"calendar_id":     nil,
		"scheduled_start": nil,
		"scheduled_end":   nil,
		"due_date":        nil,
	}, aliceHdrs)
	if unschedRec.Code != http.StatusOK {
		t.Fatalf("PUT unschedule task = %d: %s", unschedRec.Code, unschedRec.Body.String())
	}
	var unschedResp struct {
		Task calendar.Task `json:"task"`
	}
	_ = json.Unmarshal(unschedRec.Body.Bytes(), &unschedResp)
	if unschedResp.Task.Completed || unschedResp.Task.CompletedAt != nil {
		t.Fatalf("expected completed=false and completed_at=nil, got %+v", unschedResp.Task)
	}
	if unschedResp.Task.ScheduledStart != nil || unschedResp.Task.ScheduledEnd != nil || unschedResp.Task.CalendarID != nil || unschedResp.Task.DueDate != nil {
		t.Fatalf("expected scheduling & due_date cleared, got %+v", unschedResp.Task)
	}

	// Delete the task.
	delRec := doRequest(t, h, http.MethodDelete, "/api/tasks/"+task.ID, nil, aliceHdrs)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/tasks/{id} = %d: %s", delRec.Code, delRec.Body.String())
	}
	if rec := doRequest(t, h, http.MethodGet, "/api/tasks/"+task.ID, nil, aliceHdrs); rec.Code != http.StatusNotFound {
		t.Fatalf("GET deleted task = %d, want 404", rec.Code)
	}
}
