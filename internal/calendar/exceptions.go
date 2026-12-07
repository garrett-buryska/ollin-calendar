package calendar

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// RecurrenceScope controls how edits or deletes apply to a recurring Event.
type RecurrenceScope string

const (
	ScopeThisEvent        RecurrenceScope = "this_event"
	ScopeThisAndFollowing RecurrenceScope = "this_and_following"
	ScopeAllEvents        RecurrenceScope = "all_events"
)

type occurrenceEditParams struct {
	TargetCalID string
	Req         eventInput
	VisOverride *string
	OccAt       time.Time
	EditorID    string
}

type eventException struct {
	ID           string
	EventID      string
	OccurrenceAt time.Time
	Cancelled    bool
	CalendarID   *string
	Title        *string
	Description  *string
	Location     *string
	MeetingURL   *string
	Color        *string
	StartAt      *time.Time
	EndAt        *time.Time
	AllDay       *bool
	Timezone     *string
	Visibility   *string
	LastEditedBy *string
}

func normalizeScopeAndOccurrence(r *http.Request, bodyScope string, bodyOcc *time.Time) (RecurrenceScope, *time.Time, error) {
	scopeStr := strings.TrimSpace(bodyScope)
	if scopeStr == "" {
		scopeStr = strings.TrimSpace(r.URL.Query().Get("scope"))
	}
	if scopeStr == "" {
		scopeStr = string(ScopeAllEvents)
	}
	scope := RecurrenceScope(scopeStr)
	switch scope {
	case ScopeThisEvent, ScopeThisAndFollowing, ScopeAllEvents:
	default:
		return "", nil, fmt.Errorf("invalid scope")
	}

	occ := bodyOcc
	if occ == nil {
		if raw := strings.TrimSpace(r.URL.Query().Get("occurrence_at")); raw != "" {
			t, err := time.Parse(time.RFC3339, raw)
			if err != nil {
				return "", nil, fmt.Errorf("invalid occurrence_at")
			}
			u := t.UTC()
			occ = &u
		}
	} else {
		u := occ.UTC()
		occ = &u
	}

	if (scope == ScopeThisEvent || scope == ScopeThisAndFollowing) && occ == nil {
		return "", nil, fmt.Errorf("occurrence_at is required for %s", scope)
	}
	return scope, occ, nil
}

func (h *Handler) loadExceptionsForEvents(ctx context.Context, eventIDs []string) (map[string][]eventException, error) {
	out := make(map[string][]eventException)
	if len(eventIDs) == 0 {
		return out, nil
	}
	rows, err := h.pool.Query(ctx, `
		SELECT id::text, event_id::text, occurrence_at, cancelled, calendar_id::text,
		       title, description, location, meeting_url, color,
		       start_at, end_at, all_day, timezone, visibility, last_edited_by::text
		FROM event_exceptions
		WHERE event_id = ANY($1::uuid[])`, eventIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var ex eventException
		if err := rows.Scan(
			&ex.ID, &ex.EventID, &ex.OccurrenceAt, &ex.Cancelled, &ex.CalendarID,
			&ex.Title, &ex.Description, &ex.Location, &ex.MeetingURL, &ex.Color,
			&ex.StartAt, &ex.EndAt, &ex.AllDay, &ex.Timezone, &ex.Visibility, &ex.LastEditedBy,
		); err != nil {
			return nil, err
		}
		ex.OccurrenceAt = ex.OccurrenceAt.UTC()
		if ex.StartAt != nil {
			u := ex.StartAt.UTC()
			ex.StartAt = &u
		}
		if ex.EndAt != nil {
			u := ex.EndAt.UTC()
			ex.EndAt = &u
		}
		out[ex.EventID] = append(out[ex.EventID], ex)
	}
	return out, rows.Err()
}

func applyException(ev Event, ex eventException) Event {
	occAt := ex.OccurrenceAt.UTC()
	ev.OccurrenceAt = &occAt
	ev.IsException = true
	if ex.CalendarID != nil {
		ev.CalendarID = *ex.CalendarID
	}
	if ex.Title != nil {
		ev.Title = *ex.Title
	}
	if ex.Description != nil {
		ev.Description = *ex.Description
	}
	if ex.Location != nil {
		ev.Location = *ex.Location
	}
	if ex.MeetingURL != nil {
		ev.MeetingURL = *ex.MeetingURL
	}
	if ex.Color != nil {
		ev.Color = *ex.Color
	}
	if ex.StartAt != nil {
		ev.StartAt = *ex.StartAt
	}
	if ex.EndAt != nil {
		ev.EndAt = *ex.EndAt
	}
	if ex.AllDay != nil {
		ev.AllDay = *ex.AllDay
	}
	if ex.Timezone != nil {
		ev.Timezone = *ex.Timezone
	}
	if ex.Visibility != nil {
		ev.Visibility = Visibility(*ex.Visibility)
	}
	if ex.LastEditedBy != nil {
		ev.LastEditedBy = *ex.LastEditedBy
	}
	return ev
}

func expandRecurringEventWithExceptions(ev Event, exs []eventException, rangeStart, rangeEnd time.Time) []Event {
	parsed, err := ParseRRule(ev.RRule)
	if err != nil || parsed.Freq == "" {
		return []Event{ev}
	}

	loc := time.UTC
	if !ev.AllDay {
		if loaded, err := time.LoadLocation(ev.Timezone); err == nil {
			loc = loaded
		}
	}

	exByTime := make(map[int64]eventException, len(exs))
	for _, ex := range exs {
		exByTime[ex.OccurrenceAt.UTC().Unix()] = ex
	}

	duration := ev.EndAt.Sub(ev.StartAt)
	seriesStart := ev.StartAt.UTC()
	seriesEnd := ev.EndAt.UTC()

	// Expand slightly wider than [rangeStart, rangeEnd] if needed, or use normal range and
	// also check moved exceptions whose overridden StartAt/EndAt falls inside [rangeStart, rangeEnd].
	occStarts := parsed.ExpandOccurrences(ev.StartAt, duration, loc, rangeStart, rangeEnd)
	seenEx := make(map[int64]bool)
	out := make([]Event, 0, len(occStarts))

	for _, occStart := range occStarts {
		key := occStart.UTC().Unix()
		if ex, ok := exByTime[key]; ok {
			seenEx[key] = true
			if ex.Cancelled {
				continue
			}
			occ := ev
			occ.StartAt = occStart
			occ.EndAt = occStart.Add(duration)
			occ.SeriesStartAt = &seriesStart
			occ.SeriesEndAt = &seriesEnd
			occ = applyException(occ, ex)
			if !occ.EndAt.Before(rangeStart) && !occ.StartAt.After(rangeEnd) {
				out = append(out, occ)
			}
			continue
		}
		occ := ev
		occ.StartAt = occStart
		occ.EndAt = occStart.Add(duration)
		occAt := occStart
		occ.OccurrenceAt = &occAt
		occ.SeriesStartAt = &seriesStart
		occ.SeriesEndAt = &seriesEnd
		out = append(out, occ)
	}

	// Include any non-cancelled exception moved into [rangeStart, rangeEnd] from outside.
	for _, ex := range exs {
		key := ex.OccurrenceAt.UTC().Unix()
		if seenEx[key] || ex.Cancelled {
			continue
		}
		occ := ev
		occ.StartAt = ex.OccurrenceAt
		occ.EndAt = ex.OccurrenceAt.Add(duration)
		occ.SeriesStartAt = &seriesStart
		occ.SeriesEndAt = &seriesEnd
		occ = applyException(occ, ex)
		if !occ.EndAt.Before(rangeStart) && !occ.StartAt.After(rangeEnd) {
			out = append(out, occ)
		}
	}

	return out
}

func upsertOccurrenceOverride(ctx context.Context, pool *pgxpool.Pool, eventID string, params occurrenceEditParams) error {
	_, err := pool.Exec(ctx, `
		INSERT INTO event_exceptions (
			event_id, occurrence_at, cancelled, calendar_id, title, description,
			location, meeting_url, color, start_at, end_at, all_day, timezone,
			visibility, last_edited_by, updated_at
		)
		VALUES ($1, $2, FALSE, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())
		ON CONFLICT (event_id, occurrence_at) DO UPDATE SET
			cancelled = FALSE,
			calendar_id = EXCLUDED.calendar_id,
			title = EXCLUDED.title,
			description = EXCLUDED.description,
			location = EXCLUDED.location,
			meeting_url = EXCLUDED.meeting_url,
			color = EXCLUDED.color,
			start_at = EXCLUDED.start_at,
			end_at = EXCLUDED.end_at,
			all_day = EXCLUDED.all_day,
			timezone = EXCLUDED.timezone,
			visibility = EXCLUDED.visibility,
			last_edited_by = EXCLUDED.last_edited_by,
			updated_at = now()`,
		eventID, params.OccAt.UTC(), params.TargetCalID, params.Req.Title, params.Req.Description,
		params.Req.Location, params.Req.MeetingURL, params.Req.Color, params.Req.StartAt.UTC(), params.Req.EndAt.UTC(),
		params.Req.AllDay, params.Req.Timezone, params.VisOverride, params.EditorID,
	)
	return err
}

func upsertOccurrenceCancellation(ctx context.Context, pool *pgxpool.Pool, eventID string, occAt time.Time, editorID string) error {
	_, err := pool.Exec(ctx, `
		INSERT INTO event_exceptions (event_id, occurrence_at, cancelled, last_edited_by, updated_at)
		VALUES ($1, $2, TRUE, $3, now())
		ON CONFLICT (event_id, occurrence_at) DO UPDATE SET
			cancelled = TRUE,
			last_edited_by = EXCLUDED.last_edited_by,
			updated_at = now()`,
		eventID, occAt.UTC(), editorID,
	)
	return err
}

func truncateSeriesInTx(ctx context.Context, pool *pgxpool.Pool, existing Event, occAt time.Time, editorID string, afterTruncate func(tx pgx.Tx) error) error {
	parsedExisting, err := ParseRRule(existing.RRule)
	if err != nil {
		return err
	}
	truncatedRRule := parsedExisting.TruncateBefore(occAt)

	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
		UPDATE events
		SET rrule = $2,
		    last_edited_by = $3,
		    updated_at = now()
		WHERE id = $1`,
		existing.ID, truncatedRRule, editorID,
	); err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `
		DELETE FROM event_exceptions
		WHERE event_id = $1 AND occurrence_at >= $2`,
		existing.ID, occAt.UTC(),
	); err != nil {
		return err
	}

	if afterTruncate != nil {
		if err := afterTruncate(tx); err != nil {
			return err
		}
	}

	return tx.Commit(ctx)
}

func adjustSplitCount(existing Event, newRRule string, occAt time.Time) string {
	if newRRule != existing.RRule {
		return newRRule
	}
	parsed, err := ParseRRule(existing.RRule)
	if err != nil || parsed.Count <= 0 {
		return newRRule
	}
	loc := time.UTC
	if !existing.AllDay {
		if loaded, err := time.LoadLocation(existing.Timezone); err == nil {
			loc = loaded
		}
	}
	beforeOccs := parsed.ExpandOccurrences(existing.StartAt, existing.EndAt.Sub(existing.StartAt), loc, existing.StartAt.Add(-time.Second), occAt.Add(-time.Second))
	remaining := parsed.Count - len(beforeOccs)
	if remaining < 1 {
		remaining = 1
	}
	parsed.Count = remaining
	return parsed.String()
}

func splitSeriesUpdate(ctx context.Context, pool *pgxpool.Pool, existing Event, params occurrenceEditParams) (string, error) {
	newRRule := adjustSplitCount(existing, *params.Req.RRule, params.OccAt)
	var newID string
	err := truncateSeriesInTx(ctx, pool, existing, params.OccAt, params.EditorID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			INSERT INTO events (calendar_id, owner_id, last_edited_by, title, description, location, meeting_url, color, start_at, end_at, all_day, timezone, visibility, rrule)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
			RETURNING id::text`,
			params.TargetCalID, existing.OwnerID, params.EditorID, params.Req.Title, params.Req.Description,
			params.Req.Location, params.Req.MeetingURL, params.Req.Color,
			params.Req.StartAt.UTC(), params.Req.EndAt.UTC(), params.Req.AllDay, params.Req.Timezone, params.VisOverride, newRRule,
		).Scan(&newID)
	})
	return newID, err
}

func truncateSeriesDelete(ctx context.Context, pool *pgxpool.Pool, existing Event, occAt time.Time, editorID string) error {
	return truncateSeriesInTx(ctx, pool, existing, occAt, editorID, nil)
}
