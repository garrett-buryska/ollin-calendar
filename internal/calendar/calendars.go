package calendar

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/garrett-buryska/ollin-calendar/internal/auth"
	"github.com/garrett-buryska/ollin-calendar/internal/httpx"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const defaultCalendarColor = "#1d4ed8"

var hexColorPattern = regexp.MustCompile(`^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`)

const calendarSelectColumns = `id::text, owner_id::text, name, color, visibility, sort_order, is_visible, created_at, updated_at`

// Calendar represents a named, color-coded collection of Events owned by a Member.
type Calendar struct {
	ID         string     `json:"id"`
	OwnerID    string     `json:"owner_id"`
	OwnerName  string     `json:"owner_name,omitempty"`
	Name       string     `json:"name"`
	Color      string     `json:"color"`
	Visibility Visibility `json:"visibility"`
	SortOrder  int        `json:"sort_order"`
	IsVisible  bool       `json:"is_visible"`
	CreatedAt  time.Time  `json:"created_at"`
	UpdatedAt  time.Time  `json:"updated_at"`
}

func scanCalendar(row pgx.Row) (Calendar, error) {
	var cal Calendar
	var vis string
	err := row.Scan(
		&cal.ID,
		&cal.OwnerID,
		&cal.Name,
		&cal.Color,
		&vis,
		&cal.SortOrder,
		&cal.IsVisible,
		&cal.CreatedAt,
		&cal.UpdatedAt,
	)
	cal.Visibility = Visibility(vis)
	return cal, err
}

func (h *Handler) populateCalendarOwnerNames(ctx context.Context, member auth.Member, cals ...*Calendar) {
	names := h.core.MemberUsernames(ctx)
	names[member.ID] = member.Username
	for _, cal := range cals {
		if name, ok := names[cal.OwnerID]; ok && name != "" {
			cal.OwnerName = name
		}
	}
}

func (h *Handler) ensureDefaultCalendar(ctx context.Context, memberID string) (Calendar, error) {
	row := h.pool.QueryRow(ctx, `
		SELECT `+calendarSelectColumns+`
		FROM calendars
		WHERE owner_id = $1
		ORDER BY sort_order ASC, created_at ASC
		LIMIT 1`, memberID)
	cal, err := scanCalendar(row)
	if err == nil {
		return cal, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Calendar{}, err
	}

	inserted := h.pool.QueryRow(ctx, `
		INSERT INTO calendars (owner_id, name, color, visibility, sort_order, is_visible)
		VALUES ($1, 'Personal', $2, 'private', 0, TRUE)
		RETURNING `+calendarSelectColumns,
		memberID, defaultCalendarColor,
	)
	return scanCalendar(inserted)
}

func (h *Handler) loadCalendarByID(w http.ResponseWriter, r *http.Request, id string) (Calendar, bool) {
	if _, err := uuid.Parse(id); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid calendar id")
		return Calendar{}, false
	}
	cal, err := scanCalendar(h.pool.QueryRow(r.Context(), `SELECT `+calendarSelectColumns+` FROM calendars WHERE id = $1`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, http.StatusNotFound, "calendar not found")
			return Calendar{}, false
		}
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return Calendar{}, false
	}
	return cal, true
}

func (h *Handler) listVisibleCalendars(ctx context.Context, member auth.Member) ([]Calendar, error) {
	rows, err := h.pool.Query(ctx, `
		SELECT `+calendarSelectColumns+`
		FROM calendars
		WHERE owner_id = $1 OR visibility IN ('household_view', 'household_edit')
		ORDER BY (owner_id = $1) DESC, sort_order ASC, created_at ASC`,
		member.ID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	cals := make([]Calendar, 0)
	for rows.Next() {
		cal, err := scanCalendar(rows)
		if err != nil {
			return nil, err
		}
		cals = append(cals, cal)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	ptrs := make([]*Calendar, len(cals))
	for i := range cals {
		ptrs[i] = &cals[i]
	}
	h.populateCalendarOwnerNames(ctx, member, ptrs...)
	return cals, nil
}

// ListCalendars handles GET /api/calendars.
func (h *Handler) ListCalendars(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	if _, err := h.ensureDefaultCalendar(r.Context(), member.ID); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	cals, err := h.listVisibleCalendars(r.Context(), member)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"calendars": cals})
}

type calendarCreateInput struct {
	Name       string     `json:"name"`
	Color      string     `json:"color"`
	Visibility Visibility `json:"visibility"`
	IsVisible  *bool      `json:"is_visible"`
}

// CreateCalendar handles POST /api/calendars.
func (h *Handler) CreateCalendar(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	var req calendarCreateInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		httpx.WriteError(w, http.StatusBadRequest, "name is required")
		return
	}

	req.Color = strings.TrimSpace(req.Color)
	if req.Color == "" {
		req.Color = defaultCalendarColor
	} else if !hexColorPattern.MatchString(req.Color) {
		httpx.WriteError(w, http.StatusBadRequest, "invalid color")
		return
	}

	if req.Visibility == "" {
		req.Visibility = VisibilityPrivate
	}
	if !req.Visibility.isValid() {
		httpx.WriteError(w, http.StatusBadRequest, "invalid visibility")
		return
	}

	isVisible := true
	if req.IsVisible != nil {
		isVisible = *req.IsVisible
	}

	var nextOrder int
	if err := h.pool.QueryRow(r.Context(), `SELECT COALESCE(MAX(sort_order), -1) + 1 FROM calendars WHERE owner_id = $1`, member.ID).Scan(&nextOrder); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	row := h.pool.QueryRow(r.Context(), `
		INSERT INTO calendars (owner_id, name, color, visibility, sort_order, is_visible)
		VALUES ($1, $2, $3, $4, $5, $6)
		RETURNING `+calendarSelectColumns,
		member.ID, req.Name, req.Color, string(req.Visibility), nextOrder, isVisible,
	)
	cal, err := scanCalendar(row)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	h.populateCalendarOwnerNames(r.Context(), member, &cal)
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"calendar": cal})
}

type calendarUpdateInput struct {
	Name       *string     `json:"name"`
	Color      *string     `json:"color"`
	Visibility *Visibility `json:"visibility"`
	SortOrder  *int        `json:"sort_order"`
	IsVisible  *bool       `json:"is_visible"`
}

// UpdateCalendar handles PUT /api/calendars/{id}.
func (h *Handler) UpdateCalendar(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	id := r.PathValue("id")
	existing, ok := h.loadCalendarByID(w, r, id)
	if !ok {
		return
	}
	if existing.OwnerID != member.ID {
		httpx.WriteError(w, http.StatusForbidden, "only the owner can update a calendar")
		return
	}

	var req calendarUpdateInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	name := existing.Name
	if req.Name != nil {
		trimmed := strings.TrimSpace(*req.Name)
		if trimmed == "" {
			httpx.WriteError(w, http.StatusBadRequest, "name is required")
			return
		}
		name = trimmed
	}

	color := existing.Color
	if req.Color != nil {
		trimmed := strings.TrimSpace(*req.Color)
		if !hexColorPattern.MatchString(trimmed) {
			httpx.WriteError(w, http.StatusBadRequest, "invalid color")
			return
		}
		color = trimmed
	}

	vis := existing.Visibility
	if req.Visibility != nil {
		if !req.Visibility.isValid() {
			httpx.WriteError(w, http.StatusBadRequest, "invalid visibility")
			return
		}
		vis = *req.Visibility
	}

	sortOrder := existing.SortOrder
	if req.SortOrder != nil {
		sortOrder = *req.SortOrder
	}

	isVisible := existing.IsVisible
	if req.IsVisible != nil {
		isVisible = *req.IsVisible
	}

	row := h.pool.QueryRow(r.Context(), `
		UPDATE calendars
		SET name = $2,
		    color = $3,
		    visibility = $4,
		    sort_order = $5,
		    is_visible = $6,
		    updated_at = now()
		WHERE id = $1
		RETURNING `+calendarSelectColumns,
		id, name, color, string(vis), sortOrder, isVisible,
	)
	updated, err := scanCalendar(row)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	h.populateCalendarOwnerNames(r.Context(), member, &updated)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"calendar": updated})
}

// ReorderCalendars handles PUT /api/calendars/reorder.
func (h *Handler) ReorderCalendars(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	var req struct {
		CalendarIDs []string `json:"calendar_ids"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	for _, id := range req.CalendarIDs {
		if _, err := uuid.Parse(id); err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "invalid calendar id in calendar_ids")
			return
		}
	}

	tx, err := h.pool.Begin(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	defer func() { _ = tx.Rollback(r.Context()) }()

	for idx, id := range req.CalendarIDs {
		if _, err := tx.Exec(r.Context(), `
			UPDATE calendars
			SET sort_order = $1, updated_at = now()
			WHERE id = $2 AND owner_id = $3`,
			idx, id, member.ID,
		); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
	}
	if err := tx.Commit(r.Context()); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	cals, err := h.listVisibleCalendars(r.Context(), member)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"calendars": cals})
}

// DeleteCalendar handles DELETE /api/calendars/{id}.
func (h *Handler) DeleteCalendar(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	id := r.PathValue("id")
	existing, ok := h.loadCalendarByID(w, r, id)
	if !ok {
		return
	}
	if existing.OwnerID != member.ID {
		httpx.WriteError(w, http.StatusForbidden, "only the owner can delete a calendar")
		return
	}

	if _, err := h.pool.Exec(r.Context(), `DELETE FROM calendars WHERE id = $1`, id); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

// Keep pgxpool import used if needed across package.
var _ *pgxpool.Pool
