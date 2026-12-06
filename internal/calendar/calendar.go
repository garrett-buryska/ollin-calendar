package calendar

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/garrett-buryska/ollin-calendar/internal/auth"
	"github.com/garrett-buryska/ollin-calendar/internal/core"
	"github.com/garrett-buryska/ollin-calendar/internal/httpx"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Visibility controls who in the Household can view or edit an Event.
type Visibility string

const (
	VisibilityPrivate       Visibility = "private"
	VisibilityHouseholdView Visibility = "household_view"
	VisibilityHouseholdEdit Visibility = "household_edit"
)

func (v Visibility) isValid() bool {
	switch v {
	case VisibilityPrivate, VisibilityHouseholdView, VisibilityHouseholdEdit:
		return true
	default:
		return false
	}
}

// RecurrenceRule controls how often a Calendar Event repeats.
type RecurrenceRule string

const (
	RecurrenceNone    RecurrenceRule = "none"
	RecurrenceDaily   RecurrenceRule = "daily"
	RecurrenceWeekly  RecurrenceRule = "weekly"
	RecurrenceMonthly RecurrenceRule = "monthly"
	RecurrenceYearly  RecurrenceRule = "yearly"
)

func (r RecurrenceRule) isValid() bool {
	switch r {
	case RecurrenceNone, RecurrenceDaily, RecurrenceWeekly, RecurrenceMonthly, RecurrenceYearly:
		return true
	default:
		return false
	}
}

const eventSelectColumns = `id::text, owner_id::text, COALESCE(last_edited_by::text, ''), title, description,
	start_at, end_at, all_day, timezone, visibility, recurrence, created_at, updated_at`

// Event represents a scheduled Calendar Event owned by a Member.
type Event struct {
	ID               string         `json:"id"`
	OwnerID          string         `json:"owner_id"`
	OwnerName        string         `json:"owner_name,omitempty"`
	LastEditedBy     string         `json:"last_edited_by,omitempty"`
	LastEditedByName string         `json:"last_edited_by_name,omitempty"`
	Title            string         `json:"title"`
	Description      string         `json:"description"`
	StartAt          time.Time      `json:"start_at"`
	EndAt            time.Time      `json:"end_at"`
	SeriesStartAt    *time.Time     `json:"series_start_at,omitempty"`
	SeriesEndAt      *time.Time     `json:"series_end_at,omitempty"`
	AllDay           bool           `json:"all_day"`
	Timezone         string         `json:"timezone"`
	Visibility       Visibility     `json:"visibility"`
	Recurrence       RecurrenceRule `json:"recurrence"`
	CreatedAt        time.Time      `json:"created_at"`
	UpdatedAt        time.Time      `json:"updated_at"`
}

// Handler serves HTTP endpoints for Calendar Events.
type Handler struct {
	pool *pgxpool.Pool
	core *core.Client
}

// NewHandler creates a calendar Handler.
func NewHandler(pool *pgxpool.Pool, coreClient *core.Client) *Handler {
	return &Handler{pool: pool, core: coreClient}
}

type eventInput struct {
	Title       string         `json:"title"`
	Description string         `json:"description"`
	StartAt     time.Time      `json:"start_at"`
	EndAt       time.Time      `json:"end_at"`
	AllDay      bool           `json:"all_day"`
	Timezone    string         `json:"timezone"`
	Visibility  Visibility     `json:"visibility"`
	Recurrence  RecurrenceRule `json:"recurrence"`
}

func decodeEventInput(w http.ResponseWriter, r *http.Request, defaultVisibility Visibility, defaultRecurrence RecurrenceRule) (eventInput, bool) {
	var req eventInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid request body")
		return eventInput{}, false
	}

	req.Title = strings.TrimSpace(req.Title)
	if req.Title == "" {
		httpx.WriteError(w, http.StatusBadRequest, "title is required")
		return eventInput{}, false
	}

	if req.StartAt.IsZero() || req.EndAt.IsZero() {
		httpx.WriteError(w, http.StatusBadRequest, "start_at and end_at are required")
		return eventInput{}, false
	}
	if req.EndAt.Before(req.StartAt) {
		httpx.WriteError(w, http.StatusBadRequest, "end_at must not be before start_at")
		return eventInput{}, false
	}

	req.Timezone = strings.TrimSpace(req.Timezone)
	if req.Timezone == "" {
		req.Timezone = "UTC"
	} else if _, err := time.LoadLocation(req.Timezone); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid timezone")
		return eventInput{}, false
	}

	if req.Visibility == "" {
		req.Visibility = defaultVisibility
	}
	if !req.Visibility.isValid() {
		httpx.WriteError(w, http.StatusBadRequest, "invalid visibility")
		return eventInput{}, false
	}

	if req.Recurrence == "" {
		req.Recurrence = defaultRecurrence
	}
	if !req.Recurrence.isValid() {
		httpx.WriteError(w, http.StatusBadRequest, "invalid recurrence")
		return eventInput{}, false
	}

	return req, true
}

func scanEvent(row pgx.Row) (Event, error) {
	var ev Event
	var vis, rec string
	err := row.Scan(
		&ev.ID,
		&ev.OwnerID,
		&ev.LastEditedBy,
		&ev.Title,
		&ev.Description,
		&ev.StartAt,
		&ev.EndAt,
		&ev.AllDay,
		&ev.Timezone,
		&vis,
		&rec,
		&ev.CreatedAt,
		&ev.UpdatedAt,
	)
	ev.Visibility = Visibility(vis)
	ev.Recurrence = RecurrenceRule(rec)
	ev.StartAt = ev.StartAt.UTC()
	ev.EndAt = ev.EndAt.UTC()
	return ev, err
}

func (h *Handler) populateMemberNames(ctx context.Context, member auth.Member, events ...*Event) {
	names := h.core.MemberUsernames(ctx)
	names[member.ID] = member.Username
	for _, ev := range events {
		if name, ok := names[ev.OwnerID]; ok && name != "" {
			ev.OwnerName = name
		}
		if ev.LastEditedBy != "" {
			if name, ok := names[ev.LastEditedBy]; ok && name != "" {
				ev.LastEditedByName = name
			}
		}
	}
}

func (h *Handler) emitAudit(ctx context.Context, member auth.Member, action, targetID, targetLabel string, vis Visibility, meta map[string]any) {
	if !h.core.Enabled() {
		return
	}
	if err := h.core.RecordAudit(ctx, core.AuditInput{
		ActorID:       member.ID,
		ActorUsername: member.Username,
		Category:      "event",
		Action:        action,
		TargetType:    "event",
		TargetID:      targetID,
		TargetLabel:   targetLabel,
		Visibility:    string(vis),
		Metadata:      meta,
	}); err != nil {
		log.Printf("ollin-calendar: failed to record audit %s for event %s: %v", action, targetID, err)
	}
}

// List handles GET /api/events.
func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	var rangeStart, rangeEnd time.Time
	var hasStart, hasEnd bool
	if raw := strings.TrimSpace(r.URL.Query().Get("start")); raw != "" {
		t, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "invalid start timestamp")
			return
		}
		rangeStart = t
		hasStart = true
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("end")); raw != "" {
		t, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "invalid end timestamp")
			return
		}
		rangeEnd = t
		hasEnd = true
	}

	query := `
		SELECT ` + eventSelectColumns + `
		FROM events
		WHERE (owner_id = $1 OR visibility IN ('household_view', 'household_edit'))`
	args := []any{member.ID}
	if hasStart {
		args = append(args, rangeStart)
		query += fmt.Sprintf(` AND (end_at >= $%d OR recurrence <> 'none')`, len(args))
	}
	if hasEnd {
		args = append(args, rangeEnd)
		query += fmt.Sprintf(` AND start_at <= $%d`, len(args))
	}
	query += ` ORDER BY start_at ASC, id ASC`

	rows, err := h.pool.Query(r.Context(), query, args...)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	defer rows.Close()

	events := make([]Event, 0)
	for rows.Next() {
		ev, err := scanEvent(rows)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		if ev.Recurrence != RecurrenceNone && hasStart && hasEnd {
			events = append(events, expandRecurringEvent(ev, rangeStart, rangeEnd)...)
		} else {
			events = append(events, ev)
		}
	}
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	sort.Slice(events, func(i, j int) bool {
		if !events[i].StartAt.Equal(events[j].StartAt) {
			return events[i].StartAt.Before(events[j].StartAt)
		}
		return events[i].ID < events[j].ID
	})

	ptrs := make([]*Event, len(events))
	for i := range events {
		ptrs[i] = &events[i]
	}
	h.populateMemberNames(r.Context(), member, ptrs...)

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"events": events})
}

// Create handles POST /api/events.
func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	req, ok := decodeEventInput(w, r, VisibilityPrivate, RecurrenceNone)
	if !ok {
		return
	}

	row := h.pool.QueryRow(r.Context(), `
		INSERT INTO events (owner_id, last_edited_by, title, description, start_at, end_at, all_day, timezone, visibility, recurrence)
		VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9)
		RETURNING `+eventSelectColumns,
		member.ID, req.Title, req.Description, req.StartAt, req.EndAt, req.AllDay, req.Timezone, string(req.Visibility), string(req.Recurrence),
	)
	ev, err := scanEvent(row)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	h.populateMemberNames(r.Context(), member, &ev)

	if ev.Visibility != VisibilityPrivate {
		h.emitAudit(r.Context(), member, "event.created", ev.ID, ev.Title, ev.Visibility, map[string]any{
			"visibility": string(ev.Visibility),
			"recurrence": string(ev.Recurrence),
		})
	}

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"event": ev})
}

func (h *Handler) loadEventByID(w http.ResponseWriter, r *http.Request, id string) (Event, bool) {
	if _, err := uuid.Parse(id); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid event id")
		return Event{}, false
	}
	ev, err := scanEvent(h.pool.QueryRow(r.Context(), `SELECT `+eventSelectColumns+` FROM events WHERE id = $1`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, http.StatusNotFound, "event not found")
			return Event{}, false
		}
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return Event{}, false
	}
	return ev, true
}

// Get handles GET /api/events/{id}.
func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	ev, ok := h.loadEventByID(w, r, r.PathValue("id"))
	if !ok {
		return
	}

	if ev.OwnerID != member.ID && ev.Visibility == VisibilityPrivate {
		h.emitAudit(r.Context(), member, "event.access_denied", ev.ID, ev.Title, ev.Visibility, map[string]any{
			"operation": "get",
		})
		httpx.WriteError(w, http.StatusForbidden, "forbidden")
		return
	}

	h.populateMemberNames(r.Context(), member, &ev)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"event": ev})
}

// Update handles PUT /api/events/{id}.
func (h *Handler) Update(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	id := r.PathValue("id")
	existing, ok := h.loadEventByID(w, r, id)
	if !ok {
		return
	}

	if existing.OwnerID != member.ID && existing.Visibility != VisibilityHouseholdEdit {
		h.emitAudit(r.Context(), member, "event.access_denied", existing.ID, existing.Title, existing.Visibility, map[string]any{
			"operation": "update",
		})
		httpx.WriteError(w, http.StatusForbidden, "forbidden")
		return
	}

	req, ok := decodeEventInput(w, r, existing.Visibility, existing.Recurrence)
	if !ok {
		return
	}

	if existing.OwnerID != member.ID && req.Visibility != existing.Visibility {
		h.emitAudit(r.Context(), member, "event.access_denied", existing.ID, existing.Title, existing.Visibility, map[string]any{
			"operation": "change_visibility",
		})
		httpx.WriteError(w, http.StatusForbidden, "only the owner can change visibility")
		return
	}

	row := h.pool.QueryRow(r.Context(), `
		UPDATE events
		SET title = $2,
		    description = $3,
		    start_at = $4,
		    end_at = $5,
		    all_day = $6,
		    timezone = $7,
		    visibility = $8,
		    recurrence = $9,
		    last_edited_by = $10,
		    updated_at = now()
		WHERE id = $1
		RETURNING `+eventSelectColumns,
		id, req.Title, req.Description, req.StartAt, req.EndAt, req.AllDay, req.Timezone, string(req.Visibility), string(req.Recurrence), member.ID,
	)
	updated, err := scanEvent(row)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	h.populateMemberNames(r.Context(), member, &updated)

	if existing.Visibility != updated.Visibility {
		h.emitAudit(r.Context(), member, "event.visibility_changed", updated.ID, updated.Title, updated.Visibility, map[string]any{
			"from": string(existing.Visibility),
			"to":   string(updated.Visibility),
		})
	} else if updated.Visibility != VisibilityPrivate {
		h.emitAudit(r.Context(), member, "event.updated", updated.ID, updated.Title, updated.Visibility, map[string]any{
			"visibility": string(updated.Visibility),
		})
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"event": updated})
}

// Delete handles DELETE /api/events/{id}.
func (h *Handler) Delete(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	id := r.PathValue("id")
	existing, ok := h.loadEventByID(w, r, id)
	if !ok {
		return
	}

	if existing.OwnerID != member.ID {
		h.emitAudit(r.Context(), member, "event.access_denied", existing.ID, existing.Title, existing.Visibility, map[string]any{
			"operation": "delete",
		})
		httpx.WriteError(w, http.StatusForbidden, "only the owner can delete an event")
		return
	}

	if _, err := h.pool.Exec(r.Context(), `DELETE FROM events WHERE id = $1`, id); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	if existing.Visibility != VisibilityPrivate {
		h.emitAudit(r.Context(), member, "event.deleted", existing.ID, existing.Title, existing.Visibility, map[string]any{
			"visibility": string(existing.Visibility),
		})
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func expandRecurringEvent(ev Event, rangeStart, rangeEnd time.Time) []Event {
	loc := time.UTC
	if !ev.AllDay {
		if loaded, err := time.LoadLocation(ev.Timezone); err == nil {
			loc = loaded
		}
	}

	duration := ev.EndAt.Sub(ev.StartAt)
	baseStart := ev.StartAt.In(loc)
	seriesStart := ev.StartAt.UTC()
	seriesEnd := ev.EndAt.UTC()

	step := 0
	if period := recurrencePeriodDuration(ev.Recurrence); period > 0 && rangeStart.After(ev.EndAt) {
		bufferSteps := int(duration/period) + 2
		if skipped := int(rangeStart.Sub(ev.EndAt)/period) - bufferSteps; skipped > 0 {
			step = skipped
		}
	}

	const maxExpandedOccurrences = 2000
	var out []Event
	for ; len(out) < maxExpandedOccurrences; step++ {
		occStart := stepOccurrenceStart(baseStart, ev.Recurrence, step)
		if occStart.After(rangeEnd) {
			break
		}
		occEnd := occStart.Add(duration)
		if !occEnd.Before(rangeStart) {
			occ := ev
			occ.StartAt = occStart.UTC()
			occ.EndAt = occEnd.UTC()
			occ.SeriesStartAt = &seriesStart
			occ.SeriesEndAt = &seriesEnd
			out = append(out, occ)
		}
	}
	return out
}

func recurrencePeriodDuration(rule RecurrenceRule) time.Duration {
	switch rule {
	case RecurrenceDaily:
		return 24 * time.Hour
	case RecurrenceWeekly:
		return 7 * 24 * time.Hour
	default:
		return 0
	}
}

func stepOccurrenceStart(base time.Time, rule RecurrenceRule, step int) time.Time {
	switch rule {
	case RecurrenceDaily:
		return base.AddDate(0, 0, step)
	case RecurrenceWeekly:
		return base.AddDate(0, 0, step*7)
	case RecurrenceMonthly:
		return addMonthsClamped(base, step)
	case RecurrenceYearly:
		return addMonthsClamped(base, step*12)
	default:
		return base
	}
}

func addMonthsClamped(base time.Time, months int) time.Time {
	year, month, day := base.Date()
	totalMonths := year*12 + int(month-1) + months
	targetYear := totalMonths / 12
	targetMonth := time.Month(totalMonths%12 + 1)
	lastDay := time.Date(targetYear, targetMonth+1, 0, 0, 0, 0, 0, base.Location()).Day()
	if day > lastDay {
		day = lastDay
	}
	return time.Date(targetYear, targetMonth, day, base.Hour(), base.Minute(), base.Second(), base.Nanosecond(), base.Location())
}
