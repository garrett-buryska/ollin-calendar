package calendar

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/garrett-buryska/ollin-calendar/internal/auth"
	"github.com/garrett-buryska/ollin-calendar/internal/httpx"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// RSVPStatus represents a Household Member's attendance response to an Event.
type RSVPStatus string

const (
	RSVPPending  RSVPStatus = "pending"
	RSVPGoing    RSVPStatus = "going"
	RSVPMaybe    RSVPStatus = "maybe"
	RSVPDeclined RSVPStatus = "declined"
)

func (s RSVPStatus) isValid() bool {
	switch s {
	case RSVPPending, RSVPGoing, RSVPMaybe, RSVPDeclined:
		return true
	default:
		return false
	}
}

// EventRSVP represents an invited Household Member's RSVP on an Event.
type EventRSVP struct {
	EventID    string     `json:"event_id"`
	MemberID   string     `json:"member_id"`
	MemberName string     `json:"member_name,omitempty"`
	Status     RSVPStatus `json:"status"`
	InvitedBy  string     `json:"invited_by"`
	CreatedAt  time.Time  `json:"created_at"`
	UpdatedAt  time.Time  `json:"updated_at"`
}

func (h *Handler) memberHasRSVP(ctx context.Context, eventID, memberID string) (bool, error) {
	var exists bool
	err := h.pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM event_rsvps WHERE event_id = $1 AND member_id = $2
		)`, eventID, memberID).Scan(&exists)
	return exists, err
}

func (h *Handler) loadRSVPsForEvents(ctx context.Context, eventIDs []string, names map[string]string) (map[string][]EventRSVP, error) {
	result := make(map[string][]EventRSVP)
	if len(eventIDs) == 0 {
		return result, nil
	}

	rows, err := h.pool.Query(ctx, `
		SELECT event_id::text, member_id::text, status, invited_by::text, created_at, updated_at
		FROM event_rsvps
		WHERE event_id = ANY($1::uuid[])
		ORDER BY created_at ASC, member_id ASC`, eventIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var rsvp EventRSVP
		var status string
		if err := rows.Scan(&rsvp.EventID, &rsvp.MemberID, &status, &rsvp.InvitedBy, &rsvp.CreatedAt, &rsvp.UpdatedAt); err != nil {
			return nil, err
		}
		rsvp.Status = RSVPStatus(status)
		if name := names[rsvp.MemberID]; name != "" {
			rsvp.MemberName = name
		}
		result[rsvp.EventID] = append(result[rsvp.EventID], rsvp)
	}
	return result, rows.Err()
}

func (h *Handler) populateEventDetails(ctx context.Context, member auth.Member, events ...*Event) error {
	names := h.core.MemberUsernames(ctx)
	names[member.ID] = member.Username

	seen := make(map[string]struct{}, len(events))
	eventIDs := make([]string, 0, len(events))
	for _, ev := range events {
		if name, ok := names[ev.OwnerID]; ok && name != "" {
			ev.OwnerName = name
		}
		if ev.LastEditedBy != "" {
			if name, ok := names[ev.LastEditedBy]; ok && name != "" {
				ev.LastEditedByName = name
			}
		}
		if _, ok := seen[ev.ID]; !ok {
			seen[ev.ID] = struct{}{}
			eventIDs = append(eventIDs, ev.ID)
		}
	}

	rsvpsByEvent, err := h.loadRSVPsForEvents(ctx, eventIDs, names)
	if err != nil {
		return err
	}
	for _, ev := range events {
		rsvps := rsvpsByEvent[ev.ID]
		if len(rsvps) > 0 {
			ev.RSVPs = rsvps
			for _, r := range rsvps {
				if r.MemberID == member.ID {
					ev.RSVPStatus = r.Status
					break
				}
			}
		}
	}
	return nil
}

type inviteMembersRequest struct {
	MemberIDs []string `json:"member_ids"`
}

// InviteMembers handles POST /api/events/{id}/rsvps.
func (h *Handler) InviteMembers(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	eventID := r.PathValue("id")
	ev, ok := h.loadEventByID(w, r, eventID)
	if !ok {
		return
	}
	if ev.OwnerID != member.ID && ev.Visibility != VisibilityHouseholdEdit {
		httpx.WriteError(w, http.StatusForbidden, "forbidden")
		return
	}

	var req inviteMembersRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if len(req.MemberIDs) == 0 {
		httpx.WriteError(w, http.StatusBadRequest, "member_ids is required")
		return
	}

	cleanIDs := make([]string, 0, len(req.MemberIDs))
	seen := make(map[string]struct{}, len(req.MemberIDs))
	for _, rawID := range req.MemberIDs {
		id := strings.TrimSpace(rawID)
		if _, err := uuid.Parse(id); err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "invalid member_id")
			return
		}
		if id == ev.OwnerID {
			continue
		}
		if _, dup := seen[id]; !dup {
			seen[id] = struct{}{}
			cleanIDs = append(cleanIDs, id)
		}
	}

	for _, mid := range cleanIDs {
		if _, err := h.pool.Exec(r.Context(), `
			INSERT INTO event_rsvps (event_id, member_id, status, invited_by)
			VALUES ($1, $2, 'pending', $3)
			ON CONFLICT (event_id, member_id) DO NOTHING`,
			eventID, mid, member.ID,
		); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
	}

	names := h.core.MemberUsernames(r.Context())
	names[member.ID] = member.Username
	rsvpsByEvent, err := h.loadRSVPsForEvents(r.Context(), []string{eventID}, names)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	rsvps := rsvpsByEvent[eventID]
	if rsvps == nil {
		rsvps = []EventRSVP{}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"rsvps": rsvps})
}

// UninviteMember handles DELETE /api/events/{id}/rsvps/{memberId}.
func (h *Handler) UninviteMember(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	eventID := r.PathValue("id")
	targetMemberID := strings.TrimSpace(r.PathValue("memberId"))
	if _, err := uuid.Parse(targetMemberID); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid member id")
		return
	}

	ev, ok := h.loadEventByID(w, r, eventID)
	if !ok {
		return
	}
	if ev.OwnerID != member.ID && ev.Visibility != VisibilityHouseholdEdit {
		httpx.WriteError(w, http.StatusForbidden, "forbidden")
		return
	}

	if _, err := h.pool.Exec(r.Context(), `
		DELETE FROM event_rsvps
		WHERE event_id = $1 AND member_id = $2`,
		eventID, targetMemberID,
	); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

type updateRSVPRequest struct {
	Status RSVPStatus `json:"status"`
}

// UpdateRSVP handles PUT /api/events/{id}/rsvp.
func (h *Handler) UpdateRSVP(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	eventID := r.PathValue("id")
	if _, ok := h.loadEventByID(w, r, eventID); !ok {
		return
	}

	var req updateRSVPRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Status = RSVPStatus(strings.TrimSpace(string(req.Status)))
	if !req.Status.isValid() {
		httpx.WriteError(w, http.StatusBadRequest, "invalid rsvp status")
		return
	}

	var rsvp EventRSVP
	var status string
	err := h.pool.QueryRow(r.Context(), `
		UPDATE event_rsvps
		SET status = $3, updated_at = now()
		WHERE event_id = $1 AND member_id = $2
		RETURNING event_id::text, member_id::text, status, invited_by::text, created_at, updated_at`,
		eventID, member.ID, string(req.Status),
	).Scan(&rsvp.EventID, &rsvp.MemberID, &status, &rsvp.InvitedBy, &rsvp.CreatedAt, &rsvp.UpdatedAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, http.StatusForbidden, "forbidden")
			return
		}
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	rsvp.Status = RSVPStatus(status)
	rsvp.MemberName = member.Username

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"rsvp": rsvp})
}

// BusyBlock represents an anonymized busy time window for a Household Member.
type BusyBlock struct {
	MemberID   string    `json:"member_id"`
	MemberName string    `json:"member_name,omitempty"`
	StartAt    time.Time `json:"start_at"`
	EndAt      time.Time `json:"end_at"`
	AllDay     bool      `json:"all_day"`
}

// Availability handles GET /api/availability.
func (h *Handler) Availability(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	rawStart := strings.TrimSpace(r.URL.Query().Get("start"))
	rawEnd := strings.TrimSpace(r.URL.Query().Get("end"))
	if rawStart == "" || rawEnd == "" {
		httpx.WriteError(w, http.StatusBadRequest, "start and end are required")
		return
	}
	rangeStart, err := time.Parse(time.RFC3339, rawStart)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid start timestamp")
		return
	}
	rangeEnd, err := time.Parse(time.RFC3339, rawEnd)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid end timestamp")
		return
	}
	if rangeEnd.Before(rangeStart) {
		httpx.WriteError(w, http.StatusBadRequest, "end must not be before start")
		return
	}

	rawMemberIDs := strings.TrimSpace(r.URL.Query().Get("member_ids"))
	if rawMemberIDs == "" {
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"busy": []BusyBlock{}})
		return
	}
	parts := strings.Split(rawMemberIDs, ",")
	memberIDs := make([]string, 0, len(parts))
	seen := make(map[string]struct{}, len(parts))
	for _, p := range parts {
		id := strings.TrimSpace(p)
		if id == "" {
			continue
		}
		if _, err := uuid.Parse(id); err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "invalid member_ids")
			return
		}
		if _, dup := seen[id]; !dup {
			seen[id] = struct{}{}
			memberIDs = append(memberIDs, id)
		}
	}
	if len(memberIDs) == 0 {
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"busy": []BusyBlock{}})
		return
	}

	rows, err := h.pool.Query(r.Context(), `
		SELECT DISTINCT m.member_id::text, e.start_at, e.end_at, e.all_day, e.timezone, e.recurrence
		FROM events e
		CROSS JOIN LATERAL (
			SELECT e.owner_id AS member_id
			WHERE e.owner_id = ANY($1::uuid[])
			UNION
			SELECT r.member_id
			FROM event_rsvps r
			WHERE r.event_id = e.id
			  AND r.member_id = ANY($1::uuid[])
			  AND r.status IN ('going', 'maybe')
		) m
		WHERE (e.end_at >= $2 OR e.recurrence <> 'none')
		  AND e.start_at <= $3`,
		memberIDs, rangeStart, rangeEnd,
	)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	defer rows.Close()

	names := h.core.MemberUsernames(r.Context())
	names[member.ID] = member.Username

	busy := make([]BusyBlock, 0)
	for rows.Next() {
		var memberID, tz, rec string
		var startAt, endAt time.Time
		var allDay bool
		if err := rows.Scan(&memberID, &startAt, &endAt, &allDay, &tz, &rec); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		ev := Event{
			StartAt:    startAt.UTC(),
			EndAt:      endAt.UTC(),
			AllDay:     allDay,
			Timezone:   tz,
			Recurrence: RecurrenceRule(rec),
		}
		if ev.Recurrence != RecurrenceNone {
			for _, occ := range expandRecurringEvent(ev, rangeStart, rangeEnd) {
				busy = append(busy, BusyBlock{
					MemberID:   memberID,
					MemberName: names[memberID],
					StartAt:    occ.StartAt,
					EndAt:      occ.EndAt,
					AllDay:     occ.AllDay,
				})
			}
		} else {
			busy = append(busy, BusyBlock{
				MemberID:   memberID,
				MemberName: names[memberID],
				StartAt:    ev.StartAt,
				EndAt:      ev.EndAt,
				AllDay:     ev.AllDay,
			})
		}
	}
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	sort.Slice(busy, func(i, j int) bool {
		if !busy[i].StartAt.Equal(busy[j].StartAt) {
			return busy[i].StartAt.Before(busy[j].StartAt)
		}
		if !busy[i].EndAt.Equal(busy[j].EndAt) {
			return busy[i].EndAt.Before(busy[j].EndAt)
		}
		return busy[i].MemberID < busy[j].MemberID
	})

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"busy": busy})
}
