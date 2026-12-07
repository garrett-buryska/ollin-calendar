package calendar

import (
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/garrett-buryska/ollin-calendar/internal/auth"
	"github.com/garrett-buryska/ollin-calendar/internal/httpx"
)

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
	memberIDs, ok := parseUniqueUUIDs(strings.Split(rawMemberIDs, ","))
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, "invalid member_ids")
		return
	}
	if len(memberIDs) == 0 {
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"busy": []BusyBlock{}})
		return
	}

	names := h.memberNames(r.Context(), member)
	if !h.allMembersExist(names, memberIDs) {
		httpx.WriteError(w, http.StatusBadRequest, "unknown household member")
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
