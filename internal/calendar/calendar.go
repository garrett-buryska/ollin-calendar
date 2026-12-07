package calendar

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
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

const eventSelectColumns = `e.id::text, e.calendar_id::text, c.name, c.color, e.owner_id::text, COALESCE(e.last_edited_by::text, ''), e.title, e.description,
	e.location, e.meeting_url, e.color, e.start_at, e.end_at, e.all_day, e.timezone, COALESCE(e.visibility, c.visibility), e.visibility, e.rrule, e.created_at, e.updated_at`

// Event represents a scheduled Calendar Event owned by a Member.
type Event struct {
	ID                 string      `json:"id"`
	CalendarID         string      `json:"calendar_id"`
	CalendarName       string      `json:"calendar_name,omitempty"`
	CalendarColor      string      `json:"calendar_color,omitempty"`
	OwnerID            string      `json:"owner_id"`
	OwnerName          string      `json:"owner_name,omitempty"`
	LastEditedBy       string      `json:"last_edited_by,omitempty"`
	LastEditedByName   string      `json:"last_edited_by_name,omitempty"`
	Title              string      `json:"title"`
	Description        string      `json:"description"`
	Location           string      `json:"location"`
	MeetingURL         string      `json:"meeting_url"`
	Color              string      `json:"color"`
	StartAt            time.Time   `json:"start_at"`
	EndAt              time.Time   `json:"end_at"`
	OccurrenceAt       *time.Time  `json:"occurrence_at,omitempty"`
	SeriesStartAt      *time.Time  `json:"series_start_at,omitempty"`
	SeriesEndAt        *time.Time  `json:"series_end_at,omitempty"`
	IsException        bool        `json:"is_exception,omitempty"`
	AllDay             bool        `json:"all_day"`
	Timezone           string      `json:"timezone"`
	Visibility         Visibility  `json:"visibility"`
	VisibilityOverride *Visibility `json:"visibility_override"`
	RRule              string      `json:"rrule"`
	RSVPStatus         RSVPStatus  `json:"rsvp_status,omitempty"`
	RSVPs              []EventRSVP `json:"rsvps,omitempty"`
	CreatedAt          time.Time   `json:"created_at"`
	UpdatedAt          time.Time   `json:"updated_at"`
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

type nullableVisibility struct {
	Set   bool
	Value *Visibility
}

func (n *nullableVisibility) UnmarshalJSON(data []byte) error {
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
	if strings.TrimSpace(s) == "" {
		n.Value = nil
		return nil
	}
	v := Visibility(s)
	n.Value = &v
	return nil
}

type eventInput struct {
	CalendarID         string             `json:"calendar_id"`
	Title              string             `json:"title"`
	Description        string             `json:"description"`
	Location           string             `json:"location"`
	MeetingURL         string             `json:"meeting_url"`
	Color              string             `json:"color"`
	StartAt            time.Time          `json:"start_at"`
	EndAt              time.Time          `json:"end_at"`
	AllDay             bool               `json:"all_day"`
	Timezone           string             `json:"timezone"`
	Visibility         Visibility         `json:"visibility"`
	VisibilityOverride nullableVisibility `json:"visibility_override"`
	RRule              *string            `json:"rrule"`
	Scope              string             `json:"scope"`
	OccurrenceAt       *time.Time         `json:"occurrence_at"`
}

func decodeEventInput(w http.ResponseWriter, r *http.Request, defaultRRule string) (eventInput, bool) {
	var req eventInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid request body")
		return eventInput{}, false
	}

	req.CalendarID = strings.TrimSpace(req.CalendarID)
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

	if req.Visibility != "" && !req.Visibility.isValid() {
		httpx.WriteError(w, http.StatusBadRequest, "invalid visibility")
		return eventInput{}, false
	}
	if req.VisibilityOverride.Set && req.VisibilityOverride.Value != nil && !req.VisibilityOverride.Value.isValid() {
		httpx.WriteError(w, http.StatusBadRequest, "invalid visibility_override")
		return eventInput{}, false
	}

	rruleVal := defaultRRule
	if req.RRule != nil {
		rruleVal = strings.TrimSpace(*req.RRule)
	}
	parsedRule, err := ParseRRule(rruleVal)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid rrule")
		return eventInput{}, false
	}
	canonicalRRule := parsedRule.String()
	req.RRule = &canonicalRRule

	req.Location = strings.TrimSpace(req.Location)
	req.MeetingURL = strings.TrimSpace(req.MeetingURL)
	if req.MeetingURL != "" {
		u, err := url.Parse(req.MeetingURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			httpx.WriteError(w, http.StatusBadRequest, "invalid meeting_url")
			return eventInput{}, false
		}
	}
	req.Color = strings.TrimSpace(req.Color)
	if req.Color != "" && !hexColorPattern.MatchString(req.Color) {
		httpx.WriteError(w, http.StatusBadRequest, "invalid color")
		return eventInput{}, false
	}

	return req, true
}

func scanEvent(row pgx.Row) (Event, error) {
	var ev Event
	var vis string
	var visOverride *string
	err := row.Scan(
		&ev.ID,
		&ev.CalendarID,
		&ev.CalendarName,
		&ev.CalendarColor,
		&ev.OwnerID,
		&ev.LastEditedBy,
		&ev.Title,
		&ev.Description,
		&ev.Location,
		&ev.MeetingURL,
		&ev.Color,
		&ev.StartAt,
		&ev.EndAt,
		&ev.AllDay,
		&ev.Timezone,
		&vis,
		&visOverride,
		&ev.RRule,
		&ev.CreatedAt,
		&ev.UpdatedAt,
	)
	ev.Visibility = Visibility(vis)
	if visOverride != nil {
		v := Visibility(*visOverride)
		ev.VisibilityOverride = &v
	}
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
		FROM events e
		JOIN calendars c ON c.id = e.calendar_id
		WHERE (e.owner_id = $1 OR COALESCE(e.visibility, c.visibility) IN ('household_view', 'household_edit') OR EXISTS (SELECT 1 FROM event_rsvps r WHERE r.event_id = e.id AND r.member_id = $1))`
	args := []any{member.ID}
	if rawCalIDs := strings.TrimSpace(r.URL.Query().Get("calendar_ids")); rawCalIDs != "" {
		parts := strings.Split(rawCalIDs, ",")
		calIDs := make([]string, 0, len(parts))
		for _, p := range parts {
			p = strings.TrimSpace(p)
			if p == "" {
				continue
			}
			if _, err := uuid.Parse(p); err != nil {
				httpx.WriteError(w, http.StatusBadRequest, "invalid calendar_ids")
				return
			}
			calIDs = append(calIDs, p)
		}
		if len(calIDs) > 0 {
			args = append(args, calIDs)
			query += fmt.Sprintf(` AND e.calendar_id = ANY($%d::uuid[])`, len(args))
		}
	}
	if hasStart {
		args = append(args, rangeStart)
		query += fmt.Sprintf(` AND (e.end_at >= $%d OR e.rrule <> '')`, len(args))
	}
	if hasEnd {
		args = append(args, rangeEnd)
		query += fmt.Sprintf(` AND e.start_at <= $%d`, len(args))
	}
	query += ` ORDER BY e.start_at ASC, e.id ASC`

	rows, err := h.pool.Query(r.Context(), query, args...)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	defer rows.Close()

	var baseEvents []Event
	var recurringIDs []string
	for rows.Next() {
		ev, err := scanEvent(rows)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		baseEvents = append(baseEvents, ev)
		if ev.RRule != "" && hasStart && hasEnd {
			recurringIDs = append(recurringIDs, ev.ID)
		}
	}
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	exceptionsByEvent, err := h.loadExceptionsForEvents(r.Context(), recurringIDs)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	events := make([]Event, 0, len(baseEvents))
	for _, ev := range baseEvents {
		if ev.RRule != "" && hasStart && hasEnd {
			events = append(events, expandRecurringEventWithExceptions(ev, exceptionsByEvent[ev.ID], rangeStart, rangeEnd)...)
		} else {
			events = append(events, ev)
		}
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
	if err := h.populateEventDetails(r.Context(), member, ptrs...); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"events": events})
}

func (h *Handler) requireWritableCalendar(w http.ResponseWriter, r *http.Request, member auth.Member, calendarID string) (Calendar, bool) {
	cal, ok := h.loadCalendarByID(w, r, calendarID)
	if !ok {
		return Calendar{}, false
	}
	if cal.OwnerID != member.ID && cal.Visibility != VisibilityHouseholdEdit {
		httpx.WriteError(w, http.StatusForbidden, "forbidden")
		return Calendar{}, false
	}
	return cal, true
}

func resolveVisibilityOverride(req eventInput, baselineVisibility Visibility, existingOverride *Visibility) (override *string, changed bool) {
	if existingOverride != nil {
		s := string(*existingOverride)
		override = &s
	}
	if req.VisibilityOverride.Set {
		if req.VisibilityOverride.Value == nil {
			changed = override != nil
			return nil, changed
		}
		s := string(*req.VisibilityOverride.Value)
		changed = override == nil || *override != s
		return &s, changed
	}
	if req.Visibility != "" && req.Visibility != baselineVisibility {
		s := string(req.Visibility)
		return &s, true
	}
	return override, false
}

// Create handles POST /api/events.
func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	req, ok := decodeEventInput(w, r, "")
	if !ok {
		return
	}

	var cal Calendar
	if req.CalendarID == "" {
		var err error
		cal, err = h.ensureDefaultCalendar(r.Context(), member.ID)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
	} else {
		var ok bool
		cal, ok = h.requireWritableCalendar(w, r, member, req.CalendarID)
		if !ok {
			return
		}
	}

	visOverride, _ := resolveVisibilityOverride(req, cal.Visibility, nil)

	var id string
	err := h.pool.QueryRow(r.Context(), `
		INSERT INTO events (calendar_id, owner_id, last_edited_by, title, description, location, meeting_url, color, start_at, end_at, all_day, timezone, visibility, rrule)
		VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
		RETURNING id::text`,
		cal.ID, member.ID, req.Title, req.Description, req.Location, req.MeetingURL, req.Color, req.StartAt, req.EndAt, req.AllDay, req.Timezone, visOverride, *req.RRule,
	).Scan(&id)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	ev, ok := h.loadEventByID(w, r, id)
	if !ok {
		return
	}
	if err := h.populateEventDetails(r.Context(), member, &ev); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"event": ev})
}

func (h *Handler) loadEventByID(w http.ResponseWriter, r *http.Request, id string) (Event, bool) {
	if _, err := uuid.Parse(id); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid event id")
		return Event{}, false
	}
	ev, err := scanEvent(h.pool.QueryRow(r.Context(), `
		SELECT `+eventSelectColumns+`
		FROM events e
		JOIN calendars c ON c.id = e.calendar_id
		WHERE e.id = $1`, id))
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
		invited, err := h.memberHasRSVP(r.Context(), ev.ID, member.ID)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		if !invited {
			httpx.WriteError(w, http.StatusForbidden, "forbidden")
			return
		}
	}

	if err := h.populateEventDetails(r.Context(), member, &ev); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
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
		httpx.WriteError(w, http.StatusForbidden, "forbidden")
		return
	}

	req, ok := decodeEventInput(w, r, existing.RRule)
	if !ok {
		return
	}

	targetCalID := existing.CalendarID
	if req.CalendarID != "" && req.CalendarID != existing.CalendarID {
		if existing.OwnerID != member.ID {
			httpx.WriteError(w, http.StatusForbidden, "only the owner can move an event to another calendar")
			return
		}
		targetCal, ok := h.requireWritableCalendar(w, r, member, req.CalendarID)
		if !ok {
			return
		}
		targetCalID = targetCal.ID
	}

	visOverride, visibilityChanged := resolveVisibilityOverride(req, existing.Visibility, existing.VisibilityOverride)

	if existing.OwnerID != member.ID && visibilityChanged {
		httpx.WriteError(w, http.StatusForbidden, "only the owner can change visibility")
		return
	}

	scope, occAt, err := normalizeScopeAndOccurrence(r, req.Scope, req.OccurrenceAt)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, err.Error())
		return
	}

	if scope == ScopeThisEvent && existing.RRule != "" {
		params := occurrenceEditParams{
			TargetCalID: targetCalID,
			Req:         req,
			VisOverride: visOverride,
			OccAt:       *occAt,
			EditorID:    member.ID,
		}
		if err := upsertOccurrenceOverride(r.Context(), h.pool, id, params); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		updated, ok := h.loadEventByID(w, r, id)
		if !ok {
			return
		}
		updated.OccurrenceAt = occAt
		updated.IsException = true
		updated.CalendarID = targetCalID
		updated.Title = req.Title
		updated.Description = req.Description
		updated.Location = req.Location
		updated.MeetingURL = req.MeetingURL
		updated.Color = req.Color
		updated.StartAt = req.StartAt.UTC()
		updated.EndAt = req.EndAt.UTC()
		updated.AllDay = req.AllDay
		updated.Timezone = req.Timezone
		if visOverride != nil {
			v := Visibility(*visOverride)
			updated.VisibilityOverride = &v
			updated.Visibility = v
		}
		if err := h.populateEventDetails(r.Context(), member, &updated); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"event": updated})
		return
	}

	if scope == ScopeThisAndFollowing && existing.RRule != "" && occAt.After(existing.StartAt) {
		params := occurrenceEditParams{
			TargetCalID: targetCalID,
			Req:         req,
			VisOverride: visOverride,
			OccAt:       *occAt,
			EditorID:    member.ID,
		}
		newID, err := splitSeriesUpdate(r.Context(), h.pool, existing, params)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		created, ok := h.loadEventByID(w, r, newID)
		if !ok {
			return
		}
		if err := h.populateEventDetails(r.Context(), member, &created); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"event": created})
		return
	}

	if _, err := h.pool.Exec(r.Context(), `
		UPDATE events
		SET calendar_id = $2,
		    title = $3,
		    description = $4,
		    location = $5,
		    meeting_url = $6,
		    color = $7,
		    start_at = $8,
		    end_at = $9,
		    all_day = $10,
		    timezone = $11,
		    visibility = $12,
		    rrule = $13,
		    last_edited_by = $14,
		    updated_at = now()
		WHERE id = $1`,
		id, targetCalID, req.Title, req.Description, req.Location, req.MeetingURL, req.Color, req.StartAt, req.EndAt, req.AllDay, req.Timezone, visOverride, *req.RRule, member.ID,
	); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	updated, ok := h.loadEventByID(w, r, id)
	if !ok {
		return
	}
	if err := h.populateEventDetails(r.Context(), member, &updated); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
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
		httpx.WriteError(w, http.StatusForbidden, "only the owner can delete an event")
		return
	}

	scope, occAt, err := normalizeScopeAndOccurrence(r, "", nil)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, err.Error())
		return
	}

	if scope == ScopeThisEvent && existing.RRule != "" {
		if err := upsertOccurrenceCancellation(r.Context(), h.pool, id, *occAt, member.ID); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true})
		return
	}

	if scope == ScopeThisAndFollowing && existing.RRule != "" && occAt.After(existing.StartAt) {
		if err := truncateSeriesDelete(r.Context(), h.pool, existing, *occAt, member.ID); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true})
		return
	}

	if _, err := h.pool.Exec(r.Context(), `DELETE FROM events WHERE id = $1`, id); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true})
}
