package calendar

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/garrett-buryska/ollin-calendar/internal/auth"
	"github.com/garrett-buryska/ollin-calendar/internal/httpx"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// TaskPriority represents the priority level of a Task.
type TaskPriority string

const (
	TaskPriorityLow    TaskPriority = "low"
	TaskPriorityMedium TaskPriority = "medium"
	TaskPriorityHigh   TaskPriority = "high"
)

func (p TaskPriority) isValid() bool {
	switch p {
	case TaskPriorityLow, TaskPriorityMedium, TaskPriorityHigh:
		return true
	default:
		return false
	}
}

const taskSelectColumns = `t.id::text, t.owner_id::text, t.title, t.priority,
	TO_CHAR(t.due_date, 'YYYY-MM-DD'), t.duration_minutes, t.completed, t.completed_at,
	t.calendar_id::text, COALESCE(c.name, ''), COALESCE(c.color, ''),
	t.scheduled_start, t.scheduled_end, t.created_at, t.updated_at`

// Task represents an actionable to-do item owned by a Member with optional Time Block scheduling.
type Task struct {
	ID              string       `json:"id"`
	OwnerID         string       `json:"owner_id"`
	Title           string       `json:"title"`
	Priority        TaskPriority `json:"priority"`
	DueDate         *string      `json:"due_date"`
	DurationMinutes int          `json:"duration_minutes"`
	Completed       bool         `json:"completed"`
	CompletedAt     *time.Time   `json:"completed_at"`
	CalendarID      *string      `json:"calendar_id"`
	CalendarName    string       `json:"calendar_name,omitempty"`
	CalendarColor   string       `json:"calendar_color,omitempty"`
	ScheduledStart  *time.Time   `json:"scheduled_start"`
	ScheduledEnd    *time.Time   `json:"scheduled_end"`
	CreatedAt       time.Time    `json:"created_at"`
	UpdatedAt       time.Time    `json:"updated_at"`
}

type nullableString struct {
	Set   bool
	Value *string
}

func (n *nullableString) UnmarshalJSON(data []byte) error {
	n.Set = true
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "null" {
		n.Value = nil
		return nil
	}
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	n.Value = &s
	return nil
}

type taskPayload struct {
	Title           *string        `json:"title"`
	Priority        *string        `json:"priority"`
	DueDate         nullableString `json:"due_date"`
	DurationMinutes *int           `json:"duration_minutes"`
	Completed       *bool          `json:"completed"`
	CalendarID      nullableString `json:"calendar_id"`
	ScheduledStart  nullableString `json:"scheduled_start"`
	ScheduledEnd    nullableString `json:"scheduled_end"`
}

func scanTask(row pgx.Row) (Task, error) {
	var t Task
	var priority string
	err := row.Scan(
		&t.ID,
		&t.OwnerID,
		&t.Title,
		&priority,
		&t.DueDate,
		&t.DurationMinutes,
		&t.Completed,
		&t.CompletedAt,
		&t.CalendarID,
		&t.CalendarName,
		&t.CalendarColor,
		&t.ScheduledStart,
		&t.ScheduledEnd,
		&t.CreatedAt,
		&t.UpdatedAt,
	)
	t.Priority = TaskPriority(priority)
	return t, err
}

func (h *Handler) fetchTaskByID(ctx context.Context, id string) (Task, error) {
	return scanTask(h.pool.QueryRow(ctx, `
		SELECT `+taskSelectColumns+`
		FROM tasks t
		LEFT JOIN calendars c ON c.id = t.calendar_id
		WHERE t.id = $1`, id))
}

func (h *Handler) loadOwnedTask(w http.ResponseWriter, r *http.Request, member auth.Member, id string) (Task, bool) {
	if _, err := uuid.Parse(id); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid task id")
		return Task{}, false
	}
	t, err := h.fetchTaskByID(r.Context(), id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, http.StatusNotFound, "task not found")
			return Task{}, false
		}
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return Task{}, false
	}
	if t.OwnerID != member.ID {
		httpx.WriteError(w, http.StatusForbidden, "only the owner can access this task")
		return Task{}, false
	}
	return t, true
}

func parseOptionalDueDate(raw *string) (*time.Time, error) {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return nil, nil
	}
	parsed, err := time.Parse("2006-01-02", strings.TrimSpace(*raw))
	if err != nil {
		return nil, err
	}
	return &parsed, nil
}

func parseOptionalTimestamp(raw *string) (*time.Time, error) {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return nil, nil
	}
	parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(*raw))
	if err != nil {
		return nil, err
	}
	return &parsed, nil
}

func (h *Handler) validateCalendarForTask(ctx context.Context, memberID, calID string) error {
	if _, err := uuid.Parse(calID); err != nil {
		return errors.New("invalid calendar_id")
	}
	var allowed bool
	err := h.pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM calendars
			WHERE id = $1 AND (owner_id = $2 OR visibility = 'household_edit')
		)`, calID, memberID).Scan(&allowed)
	if err != nil {
		return err
	}
	if !allowed {
		return errors.New("calendar not found or not editable")
	}
	return nil
}

// ListTasks handles GET /api/tasks.
func (h *Handler) ListTasks(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	rows, err := h.pool.Query(r.Context(), `
		SELECT `+taskSelectColumns+`
		FROM tasks t
		LEFT JOIN calendars c ON c.id = t.calendar_id
		WHERE t.owner_id = $1
		ORDER BY t.completed ASC,
			CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END ASC,
			t.due_date ASC NULLS LAST,
			t.created_at DESC`,
		member.ID,
	)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	defer rows.Close()

	tasks := make([]Task, 0)
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		tasks = append(tasks, t)
	}
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"tasks": tasks})
}

// GetTask handles GET /api/tasks/{id}.
func (h *Handler) GetTask(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}
	t, ok := h.loadOwnedTask(w, r, member, r.PathValue("id"))
	if !ok {
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"task": t})
}

// CreateTask handles POST /api/tasks.
func (h *Handler) CreateTask(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	var req taskPayload
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	title := ""
	if req.Title != nil {
		title = strings.TrimSpace(*req.Title)
	}
	if title == "" {
		httpx.WriteError(w, http.StatusBadRequest, "title is required")
		return
	}

	priority := TaskPriorityMedium
	if req.Priority != nil && strings.TrimSpace(*req.Priority) != "" {
		priority = TaskPriority(strings.TrimSpace(*req.Priority))
		if !priority.isValid() {
			httpx.WriteError(w, http.StatusBadRequest, "invalid priority")
			return
		}
	}

	duration := 30
	if req.DurationMinutes != nil {
		if *req.DurationMinutes <= 0 || *req.DurationMinutes > 1440 {
			httpx.WriteError(w, http.StatusBadRequest, "duration_minutes must be between 1 and 1440")
			return
		}
		duration = *req.DurationMinutes
	}

	dueDate, err := parseOptionalDueDate(req.DueDate.Value)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid due_date, expected YYYY-MM-DD")
		return
	}

	schedStart, err := parseOptionalTimestamp(req.ScheduledStart.Value)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid scheduled_start")
		return
	}
	schedEnd, err := parseOptionalTimestamp(req.ScheduledEnd.Value)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid scheduled_end")
		return
	}
	if (schedStart == nil) != (schedEnd == nil) {
		httpx.WriteError(w, http.StatusBadRequest, "scheduled_start and scheduled_end must both be set")
		return
	}
	if schedStart != nil && !schedEnd.After(*schedStart) {
		httpx.WriteError(w, http.StatusBadRequest, "scheduled_end must be after scheduled_start")
		return
	}

	var calID *string
	if req.CalendarID.Set && req.CalendarID.Value != nil && strings.TrimSpace(*req.CalendarID.Value) != "" {
		trimmedCal := strings.TrimSpace(*req.CalendarID.Value)
		if err := h.validateCalendarForTask(r.Context(), member.ID, trimmedCal); err != nil {
			httpx.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}
		calID = &trimmedCal
	} else if schedStart != nil {
		defCal, err := h.ensureDefaultCalendar(r.Context(), member.ID)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		calID = &defCal.ID
	}

	completed := req.Completed != nil && *req.Completed
	var completedAt *time.Time
	if completed {
		now := time.Now().UTC()
		completedAt = &now
	}

	var createdID string
	err = h.pool.QueryRow(r.Context(), `
		INSERT INTO tasks (owner_id, title, priority, due_date, duration_minutes, completed, completed_at, calendar_id, scheduled_start, scheduled_end)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		RETURNING id::text`,
		member.ID, title, string(priority), dueDate, duration, completed, completedAt, calID, schedStart, schedEnd,
	).Scan(&createdID)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	created, err := h.fetchTaskByID(r.Context(), createdID)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"task": created})
}

// UpdateTask handles PUT /api/tasks/{id}.
func (h *Handler) UpdateTask(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	existing, ok := h.loadOwnedTask(w, r, member, r.PathValue("id"))
	if !ok {
		return
	}

	var req taskPayload
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	title := existing.Title
	if req.Title != nil {
		title = strings.TrimSpace(*req.Title)
		if title == "" {
			httpx.WriteError(w, http.StatusBadRequest, "title is required")
			return
		}
	}

	priority := existing.Priority
	if req.Priority != nil {
		priority = TaskPriority(strings.TrimSpace(*req.Priority))
		if !priority.isValid() {
			httpx.WriteError(w, http.StatusBadRequest, "invalid priority")
			return
		}
	}

	duration := existing.DurationMinutes
	if req.DurationMinutes != nil {
		if *req.DurationMinutes <= 0 || *req.DurationMinutes > 1440 {
			httpx.WriteError(w, http.StatusBadRequest, "duration_minutes must be between 1 and 1440")
			return
		}
		duration = *req.DurationMinutes
	}

	var dueDate *time.Time
	if req.DueDate.Set {
		parsed, err := parseOptionalDueDate(req.DueDate.Value)
		if err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "invalid due_date, expected YYYY-MM-DD")
			return
		}
		dueDate = parsed
	} else if existing.DueDate != nil {
		parsed, err := parseOptionalDueDate(existing.DueDate)
		if err == nil {
			dueDate = parsed
		}
	}

	completed := existing.Completed
	completedAt := existing.CompletedAt
	if req.Completed != nil && *req.Completed != existing.Completed {
		completed = *req.Completed
		if completed {
			now := time.Now().UTC()
			completedAt = &now
		} else {
			completedAt = nil
		}
	}

	schedStart := existing.ScheduledStart
	if req.ScheduledStart.Set {
		parsed, err := parseOptionalTimestamp(req.ScheduledStart.Value)
		if err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "invalid scheduled_start")
			return
		}
		schedStart = parsed
	}

	schedEnd := existing.ScheduledEnd
	if req.ScheduledEnd.Set {
		parsed, err := parseOptionalTimestamp(req.ScheduledEnd.Value)
		if err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "invalid scheduled_end")
			return
		}
		schedEnd = parsed
	}

	if (schedStart == nil) != (schedEnd == nil) {
		httpx.WriteError(w, http.StatusBadRequest, "scheduled_start and scheduled_end must both be set")
		return
	}
	if schedStart != nil && !schedEnd.After(*schedStart) {
		httpx.WriteError(w, http.StatusBadRequest, "scheduled_end must be after scheduled_start")
		return
	}

	calID := existing.CalendarID
	if req.CalendarID.Set {
		if req.CalendarID.Value == nil || strings.TrimSpace(*req.CalendarID.Value) == "" {
			calID = nil
		} else {
			trimmedCal := strings.TrimSpace(*req.CalendarID.Value)
			if err := h.validateCalendarForTask(r.Context(), member.ID, trimmedCal); err != nil {
				httpx.WriteError(w, http.StatusBadRequest, err.Error())
				return
			}
			calID = &trimmedCal
		}
	}
	if schedStart == nil {
		calID = nil
	} else if calID == nil {
		defCal, err := h.ensureDefaultCalendar(r.Context(), member.ID)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		calID = &defCal.ID
	}

	_, err := h.pool.Exec(r.Context(), `
		UPDATE tasks
		SET title = $1,
		    priority = $2,
		    due_date = $3,
		    duration_minutes = $4,
		    completed = $5,
		    completed_at = $6,
		    calendar_id = $7,
		    scheduled_start = $8,
		    scheduled_end = $9,
		    updated_at = now()
		WHERE id = $10`,
		title, string(priority), dueDate, duration, completed, completedAt, calID, schedStart, schedEnd, existing.ID,
	)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	updated, err := h.fetchTaskByID(r.Context(), existing.ID)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"task": updated})
}

// DeleteTask handles DELETE /api/tasks/{id}.
func (h *Handler) DeleteTask(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}
	existing, ok := h.loadOwnedTask(w, r, member, r.PathValue("id"))
	if !ok {
		return
	}
	if _, err := h.pool.Exec(r.Context(), `DELETE FROM tasks WHERE id = $1`, existing.ID); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true})
}
