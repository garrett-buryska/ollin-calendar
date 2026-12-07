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

func canEditEvent(ev Event, memberID string) bool {
	return ev.OwnerID == memberID || ev.Visibility == VisibilityHouseholdEdit
}

func (h *Handler) memberNames(ctx context.Context, member auth.Member) map[string]string {
	names := h.core.MemberUsernames(ctx)
	names[member.ID] = member.Username
	return names
}

func (h *Handler) allMembersExist(names map[string]string, memberIDs []string) bool {
	if !h.core.Enabled() {
		return true
	}
	for _, id := range memberIDs {
		if _, ok := names[id]; !ok {
			return false
		}
	}
	return true
}

func parseUniqueUUIDs(rawIDs []string) ([]string, bool) {
	out := make([]string, 0, len(rawIDs))
	seen := make(map[string]struct{}, len(rawIDs))
	for _, raw := range rawIDs {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, err := uuid.Parse(id); err != nil {
			return nil, false
		}
		if _, dup := seen[id]; !dup {
			seen[id] = struct{}{}
			out = append(out, id)
		}
	}
	return out, true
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
	names := h.memberNames(ctx, member)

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
	if !canEditEvent(ev, member.ID) {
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

	parsedIDs, ok := parseUniqueUUIDs(req.MemberIDs)
	if !ok || len(parsedIDs) == 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid member_id")
		return
	}
	names := h.memberNames(r.Context(), member)
	if !h.allMembersExist(names, parsedIDs) {
		httpx.WriteError(w, http.StatusBadRequest, "unknown household member")
		return
	}

	for _, mid := range parsedIDs {
		if mid == ev.OwnerID {
			continue
		}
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
	if !canEditEvent(ev, member.ID) {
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
