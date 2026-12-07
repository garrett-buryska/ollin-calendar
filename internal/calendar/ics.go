package calendar

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/garrett-buryska/ollin-calendar/internal/auth"
	"github.com/garrett-buryska/ollin-calendar/internal/httpx"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const maxICSImportBytes = 5 << 20 // 5 MiB

// ExportICS handles GET /api/ics/export.
func (h *Handler) ExportICS(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	rawCalID := strings.TrimSpace(r.URL.Query().Get("calendar_id"))
	rawCalIDs := strings.TrimSpace(r.URL.Query().Get("calendar_ids"))

	var targetCalIDs []string
	calName := "Ollin Calendar"

	if rawCalID != "" {
		cal, ok := h.loadCalendarByID(w, r, rawCalID)
		if !ok {
			return
		}
		if cal.OwnerID != member.ID && cal.Visibility == VisibilityPrivate {
			httpx.WriteError(w, http.StatusForbidden, "access denied")
			return
		}
		targetCalIDs = []string{cal.ID}
		calName = cal.Name
	} else {
		visibleCals, err := h.listVisibleCalendars(r.Context(), member)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		visibleByID := make(map[string]Calendar, len(visibleCals))
		for _, c := range visibleCals {
			visibleByID[c.ID] = c
		}

		if rawCalIDs != "" {
			for _, part := range strings.Split(rawCalIDs, ",") {
				id := strings.TrimSpace(part)
				if id == "" {
					continue
				}
				if _, err := uuid.Parse(id); err != nil {
					httpx.WriteError(w, http.StatusBadRequest, "invalid calendar_ids")
					return
				}
				if _, exists := visibleByID[id]; exists {
					targetCalIDs = append(targetCalIDs, id)
				}
			}
		} else {
			for _, c := range visibleCals {
				if c.IsVisible {
					targetCalIDs = append(targetCalIDs, c.ID)
				}
			}
		}
	}

	var events []Event
	var recurringIDs []string
	if len(targetCalIDs) > 0 {
		rows, err := h.pool.Query(r.Context(), `
			SELECT `+eventSelectColumns+`
			FROM events e
			JOIN calendars c ON c.id = e.calendar_id
			WHERE e.calendar_id = ANY($2::uuid[])
			  AND (e.owner_id = $1 OR COALESCE(e.visibility, c.visibility) IN ('household_view', 'household_edit') OR EXISTS (SELECT 1 FROM event_rsvps r WHERE r.event_id = e.id AND r.member_id = $1))
			ORDER BY e.start_at ASC, e.id ASC`,
			member.ID, targetCalIDs,
		)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		defer rows.Close()

		for rows.Next() {
			ev, err := scanEvent(rows)
			if err != nil {
				httpx.WriteError(w, http.StatusInternalServerError, "database error")
				return
			}
			events = append(events, ev)
			if ev.RRule != "" {
				recurringIDs = append(recurringIDs, ev.ID)
			}
		}
		if err := rows.Err(); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
	}

	exceptionsByEvent, err := h.loadExceptionsForEvents(r.Context(), recurringIDs)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	icsBody := buildICS(calName, events, exceptionsByEvent)
	filename := sanitizeICSFilename(calName)

	w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, icsBody)
}

// ImportICS handles POST /api/ics/import.
func (h *Handler) ImportICS(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	calendarID, icsText, err := readICSImportRequest(w, r)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, err.Error())
		return
	}

	targetCal, ok := h.resolveWritableCalendar(w, r, member, calendarID)
	if !ok {
		return
	}

	vevents, err := parseICS(icsText)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(vevents) == 0 {
		httpx.WriteError(w, http.StatusBadRequest, "no VEVENT entries found in .ics file")
		return
	}

	masters := make([]parsedVEvent, 0, len(vevents))
	exceptions := make([]parsedVEvent, 0)
	for _, ve := range vevents {
		if ve.RecurrenceID != nil {
			exceptions = append(exceptions, ve)
		} else {
			masters = append(masters, ve)
		}
	}

	tx, err := h.pool.Begin(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}
	defer func() { _ = tx.Rollback(r.Context()) }()

	uidToMaster := make(map[string]Event, len(masters))
	importedEvents := 0
	importedExceptions := 0

	for _, ve := range masters {
		rrule := strings.TrimSpace(ve.RRule)
		if rrule != "" {
			if _, err := ParseRRule(rrule); err != nil {
				httpx.WriteError(w, http.StatusBadRequest, fmt.Sprintf("invalid RRULE %q: %v", rrule, err))
				return
			}
		}

		title := strings.TrimSpace(ve.Summary)
		if title == "" {
			title = "Untitled Event"
		}
		tz := strings.TrimSpace(ve.Timezone)
		if tz == "" {
			tz = "UTC"
		}

		var evID string
		err := tx.QueryRow(r.Context(), `
			INSERT INTO events (
				calendar_id, owner_id, last_edited_by, title, description,
				location, meeting_url, color, start_at, end_at,
				all_day, timezone, visibility, rrule
			)
			VALUES ($1, $2, $2, $3, $4, $5, $6, '', $7, $8, $9, $10, NULL, $11)
			RETURNING id::text`,
			targetCal.ID, member.ID, title, ve.Description,
			ve.Location, ve.URL, ve.StartAt.UTC(), ve.EndAt.UTC(),
			ve.AllDay, tz, rrule,
		).Scan(&evID)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		importedEvents++

		masterEv := Event{
			ID:          evID,
			CalendarID:  targetCal.ID,
			Title:       title,
			Description: ve.Description,
			Location:    ve.Location,
			MeetingURL:  ve.URL,
			StartAt:     ve.StartAt.UTC(),
			EndAt:       ve.EndAt.UTC(),
			AllDay:      ve.AllDay,
			Timezone:    tz,
			RRule:       rrule,
		}
		if ve.UID != "" {
			uidToMaster[ve.UID] = masterEv
		}

		for _, exDate := range ve.ExDates {
			if err := upsertImportedCancellation(r.Context(), tx, evID, exDate.UTC(), member.ID); err != nil {
				httpx.WriteError(w, http.StatusInternalServerError, "database error")
				return
			}
			importedExceptions++
		}
	}

	for _, exVE := range exceptions {
		masterEv, found := uidToMaster[exVE.UID]
		if !found {
			continue
		}
		occAt := exVE.RecurrenceID.UTC()
		if strings.EqualFold(strings.TrimSpace(exVE.Status), "CANCELLED") {
			if err := upsertImportedCancellation(r.Context(), tx, masterEv.ID, occAt, member.ID); err != nil {
				httpx.WriteError(w, http.StatusInternalServerError, "database error")
				return
			}
			importedExceptions++
			continue
		}

		title := strings.TrimSpace(exVE.Summary)
		if title == "" {
			title = masterEv.Title
		}
		tz := strings.TrimSpace(exVE.Timezone)
		if tz == "" {
			tz = masterEv.Timezone
		}
		startAt := exVE.StartAt.UTC()
		endAt := exVE.EndAt.UTC()
		if endAt.Before(startAt) {
			endAt = startAt.Add(masterEv.EndAt.Sub(masterEv.StartAt))
		}

		_, err := tx.Exec(r.Context(), `
			INSERT INTO event_exceptions (
				event_id, occurrence_at, cancelled, calendar_id, title, description,
				location, meeting_url, color, start_at, end_at, all_day, timezone,
				visibility, last_edited_by, updated_at
			)
			VALUES ($1, $2, FALSE, $3, $4, $5, $6, $7, '', $8, $9, $10, $11, NULL, $12, now())
			ON CONFLICT (event_id, occurrence_at) DO UPDATE SET
				cancelled = FALSE,
				calendar_id = EXCLUDED.calendar_id,
				title = EXCLUDED.title,
				description = EXCLUDED.description,
				location = EXCLUDED.location,
				meeting_url = EXCLUDED.meeting_url,
				start_at = EXCLUDED.start_at,
				end_at = EXCLUDED.end_at,
				all_day = EXCLUDED.all_day,
				timezone = EXCLUDED.timezone,
				last_edited_by = EXCLUDED.last_edited_by,
				updated_at = now()`,
			masterEv.ID, occAt, targetCal.ID, title, exVE.Description,
			exVE.Location, exVE.URL, startAt, endAt, exVE.AllDay, tz, member.ID,
		)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return
		}
		importedExceptions++
	}

	if err := tx.Commit(r.Context()); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "database error")
		return
	}

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"calendar_id":         targetCal.ID,
		"imported_events":     importedEvents,
		"imported_exceptions": importedExceptions,
	})
}

func upsertImportedCancellation(ctx context.Context, tx pgx.Tx, eventID string, occAt time.Time, editorID string) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO event_exceptions (event_id, occurrence_at, cancelled, last_edited_by, updated_at)
		VALUES ($1, $2, TRUE, $3, now())
		ON CONFLICT (event_id, occurrence_at) DO UPDATE SET
			cancelled = TRUE,
			last_edited_by = EXCLUDED.last_edited_by,
			updated_at = now()`,
		eventID, occAt, editorID,
	)
	return err
}

func (h *Handler) resolveWritableCalendar(w http.ResponseWriter, r *http.Request, member auth.Member, calendarID string) (Calendar, bool) {
	if calendarID == "" {
		cal, err := h.ensureDefaultCalendar(r.Context(), member.ID)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "database error")
			return Calendar{}, false
		}
		return cal, true
	}

	cal, ok := h.loadCalendarByID(w, r, calendarID)
	if !ok {
		return Calendar{}, false
	}
	if cal.OwnerID != member.ID && cal.Visibility != VisibilityHouseholdEdit {
		httpx.WriteError(w, http.StatusForbidden, "you do not have permission to import into this calendar")
		return Calendar{}, false
	}
	return cal, true
}

func readICSImportRequest(w http.ResponseWriter, r *http.Request) (string, string, error) {
	r.Body = http.MaxBytesReader(w, r.Body, maxICSImportBytes)
	ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))

	if strings.HasPrefix(ct, "multipart/form-data") {
		if err := r.ParseMultipartForm(maxICSImportBytes); err != nil {
			return "", "", fmt.Errorf("invalid multipart upload")
		}
		calID := strings.TrimSpace(r.FormValue("calendar_id"))
		file, _, err := r.FormFile("file")
		if err != nil {
			return "", "", fmt.Errorf("file is required")
		}
		defer file.Close()
		data, err := io.ReadAll(io.LimitReader(file, maxICSImportBytes))
		if err != nil {
			return "", "", fmt.Errorf("failed to read uploaded file")
		}
		return calID, string(data), nil
	}

	var payload struct {
		CalendarID string `json:"calendar_id"`
		ICS        string `json:"ics"`
	}
	if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
		return "", "", fmt.Errorf("invalid request body")
	}
	if strings.TrimSpace(payload.ICS) == "" {
		return "", "", fmt.Errorf("ics content is required")
	}
	return strings.TrimSpace(payload.CalendarID), payload.ICS, nil
}

func sanitizeICSFilename(name string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(name)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		} else if r == ' ' || r == '-' || r == '_' {
			b.WriteByte('-')
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		out = "ollin-calendar"
	}
	return out + ".ics"
}

func buildICS(calName string, events []Event, exceptionsByEvent map[string][]eventException) string {
	var b strings.Builder
	writeICSLine(&b, "BEGIN:VCALENDAR")
	writeICSLine(&b, "VERSION:2.0")
	writeICSLine(&b, "PRODID:-//Ollin//Ollin Calendar//EN")
	writeICSLine(&b, "CALSCALE:GREGORIAN")
	if strings.TrimSpace(calName) != "" {
		writeICSLine(&b, "X-WR-CALNAME:"+escapeICSText(calName))
	}

	for _, ev := range events {
		uid := ev.ID + "@ollin.local"
		dtstamp := ev.UpdatedAt.UTC()
		if dtstamp.IsZero() {
			dtstamp = time.Now().UTC()
		}

		exs := exceptionsByEvent[ev.ID]
		var exDates []time.Time
		var modExs []eventException
		for _, ex := range exs {
			if ex.Cancelled {
				exDates = append(exDates, ex.OccurrenceAt.UTC())
			} else {
				modExs = append(modExs, ex)
			}
		}

		writeVEvent(&b, uid, dtstamp, ev, exDates, nil)
		for _, ex := range modExs {
			occEv := ev
			occEv.RRule = ""
			occEv = applyException(occEv, ex)
			occAt := ex.OccurrenceAt.UTC()
			writeVEvent(&b, uid, dtstamp, occEv, nil, &occAt)
		}
	}

	writeICSLine(&b, "END:VCALENDAR")
	return b.String()
}

func writeVEvent(b *strings.Builder, uid string, dtstamp time.Time, ev Event, exDates []time.Time, recurrenceID *time.Time) {
	writeICSLine(b, "BEGIN:VEVENT")
	writeICSLine(b, "UID:"+uid)
	writeICSLine(b, "DTSTAMP:"+dtstamp.UTC().Format("20060102T150405Z"))

	if recurrenceID != nil {
		writeICSLine(b, formatICSDateProp("RECURRENCE-ID", *recurrenceID, ev.AllDay, ev.Timezone))
	}

	if ev.AllDay {
		startUTC := ev.StartAt.UTC()
		endUTC := ev.EndAt.UTC()
		endDate := time.Date(endUTC.Year(), endUTC.Month(), endUTC.Day(), 0, 0, 0, 0, time.UTC)
		startDate := time.Date(startUTC.Year(), startUTC.Month(), startUTC.Day(), 0, 0, 0, 0, time.UTC)
		// Ollin stores all-day end_at as 23:59:59Z on the last inclusive day; RFC 5545 DTEND is exclusive.
		if !(endUTC.Hour() == 0 && endUTC.Minute() == 0 && endUTC.Second() == 0 && endDate.After(startDate)) {
			endDate = endDate.AddDate(0, 0, 1)
		}
		writeICSLine(b, "DTSTART;VALUE=DATE:"+startDate.Format("20060102"))
		writeICSLine(b, "DTEND;VALUE=DATE:"+endDate.Format("20060102"))
	} else {
		writeICSLine(b, formatICSDateProp("DTSTART", ev.StartAt, false, ev.Timezone))
		writeICSLine(b, formatICSDateProp("DTEND", ev.EndAt, false, ev.Timezone))
	}

	writeICSLine(b, "SUMMARY:"+escapeICSText(ev.Title))
	if ev.Description != "" {
		writeICSLine(b, "DESCRIPTION:"+escapeICSText(ev.Description))
	}
	if ev.Location != "" {
		writeICSLine(b, "LOCATION:"+escapeICSText(ev.Location))
	}
	if ev.MeetingURL != "" {
		writeICSLine(b, "URL:"+ev.MeetingURL)
	}
	if ev.RRule != "" && recurrenceID == nil {
		rrule := strings.TrimPrefix(strings.TrimSpace(ev.RRule), "RRULE:")
		writeICSLine(b, "RRULE:"+rrule)
	}
	for _, exDate := range exDates {
		writeICSLine(b, formatICSDateProp("EXDATE", exDate, ev.AllDay, ev.Timezone))
	}

	writeICSLine(b, "END:VEVENT")
}

func formatICSDateProp(prop string, t time.Time, allDay bool, tzName string) string {
	if allDay {
		return prop + ";VALUE=DATE:" + t.UTC().Format("20060102")
	}
	tz := strings.TrimSpace(tzName)
	if tz != "" && !strings.EqualFold(tz, "UTC") {
		if loc, err := time.LoadLocation(tz); err == nil {
			return fmt.Sprintf("%s;TZID=%s:%s", prop, tz, t.In(loc).Format("20060102T150405"))
		}
	}
	return prop + ":" + t.UTC().Format("20060102T150405Z")
}

func escapeICSText(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, ";", `\;`)
	s = strings.ReplaceAll(s, ",", `\,`)
	s = strings.ReplaceAll(s, "\n", `\n`)
	return s
}

func unescapeICSText(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			switch s[i+1] {
			case 'n', 'N':
				b.WriteByte('\n')
				i++
				continue
			case '\\', ';', ',':
				b.WriteByte(s[i+1])
				i++
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

func writeICSLine(b *strings.Builder, line string) {
	const maxOctets = 75
	if len(line) <= maxOctets {
		b.WriteString(line)
		b.WriteString("\r\n")
		return
	}

	first := true
	for len(line) > 0 {
		limit := maxOctets
		if !first {
			limit = maxOctets - 1 // leading space on continuation line
		}
		if len(line) <= limit {
			if !first {
				b.WriteByte(' ')
			}
			b.WriteString(line)
			b.WriteString("\r\n")
			break
		}
		cut := limit
		for cut > 0 && !utf8.RuneStart(line[cut]) {
			cut--
		}
		if cut == 0 {
			cut = limit
		}
		if !first {
			b.WriteByte(' ')
		}
		b.WriteString(line[:cut])
		b.WriteString("\r\n")
		line = line[cut:]
		first = false
	}
}

type parsedVEvent struct {
	UID          string
	Summary      string
	Description  string
	Location     string
	URL          string
	StartAt      time.Time
	EndAt        time.Time
	HasEnd       bool
	Duration     time.Duration
	HasDuration  bool
	AllDay       bool
	Timezone     string
	RRule        string
	ExDates      []time.Time
	RecurrenceID *time.Time
	Status       string
}

func parseICS(raw string) ([]parsedVEvent, error) {
	lines := unfoldICSLines(raw)
	inCalendar := false
	inEvent := false
	skipDepth := 0

	var events []parsedVEvent
	var cur parsedVEvent

	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		upper := strings.ToUpper(trimmed)

		if upper == "BEGIN:VCALENDAR" {
			inCalendar = true
			continue
		}
		if upper == "END:VCALENDAR" {
			inCalendar = false
			continue
		}
		if !inCalendar {
			continue
		}

		if skipDepth > 0 {
			if strings.HasPrefix(upper, "BEGIN:") {
				skipDepth++
			} else if strings.HasPrefix(upper, "END:") {
				skipDepth--
			}
			continue
		}

		if upper == "BEGIN:VEVENT" {
			inEvent = true
			cur = parsedVEvent{Timezone: "UTC"}
			continue
		}
		if upper == "END:VEVENT" {
			if inEvent {
				if cur.StartAt.IsZero() {
					return nil, fmt.Errorf("VEVENT missing DTSTART")
				}
				if !cur.HasEnd {
					if cur.HasDuration && cur.Duration > 0 {
						cur.EndAt = cur.StartAt.Add(cur.Duration)
					} else if cur.AllDay {
						cur.EndAt = time.Date(cur.StartAt.Year(), cur.StartAt.Month(), cur.StartAt.Day(), 23, 59, 59, 0, time.UTC)
					} else {
						cur.EndAt = cur.StartAt.Add(time.Hour)
					}
				} else if cur.AllDay {
					endDate := time.Date(cur.EndAt.Year(), cur.EndAt.Month(), cur.EndAt.Day(), 0, 0, 0, 0, time.UTC)
					startDate := time.Date(cur.StartAt.Year(), cur.StartAt.Month(), cur.StartAt.Day(), 0, 0, 0, 0, time.UTC)
					if endDate.After(startDate) {
						lastInclusive := endDate.AddDate(0, 0, -1)
						cur.EndAt = time.Date(lastInclusive.Year(), lastInclusive.Month(), lastInclusive.Day(), 23, 59, 59, 0, time.UTC)
					} else {
						cur.EndAt = time.Date(startDate.Year(), startDate.Month(), startDate.Day(), 23, 59, 59, 0, time.UTC)
					}
				}
				events = append(events, cur)
				inEvent = false
			}
			continue
		}

		if strings.HasPrefix(upper, "BEGIN:") {
			skipDepth++
			continue
		}
		if !inEvent {
			continue
		}

		name, params, val, ok := splitICSProperty(line)
		if !ok {
			continue
		}
		switch name {
		case "UID":
			cur.UID = strings.TrimSpace(val)
		case "SUMMARY":
			cur.Summary = unescapeICSText(val)
		case "DESCRIPTION":
			cur.Description = unescapeICSText(val)
		case "LOCATION":
			cur.Location = unescapeICSText(val)
		case "URL":
			cur.URL = strings.TrimSpace(val)
		case "STATUS":
			cur.Status = strings.TrimSpace(val)
		case "RRULE":
			cur.RRule = strings.TrimSpace(val)
		case "DURATION":
			if d, err := parseICSDuration(val); err == nil {
				cur.Duration = d
				cur.HasDuration = true
			}
		case "DTSTART":
			t, allDay, tz, err := parseICSDateValue(val, params)
			if err != nil {
				return nil, fmt.Errorf("invalid DTSTART %q: %w", val, err)
			}
			cur.StartAt = t
			cur.AllDay = allDay
			if tz != "" {
				cur.Timezone = tz
			}
		case "DTEND":
			t, _, _, err := parseICSDateValue(val, params)
			if err != nil {
				return nil, fmt.Errorf("invalid DTEND %q: %w", val, err)
			}
			cur.EndAt = t
			cur.HasEnd = true
		case "RECURRENCE-ID":
			t, allDay, tz, err := parseICSDateValue(val, params)
			if err != nil {
				return nil, fmt.Errorf("invalid RECURRENCE-ID %q: %w", val, err)
			}
			u := t.UTC()
			cur.RecurrenceID = &u
			if allDay {
				cur.AllDay = true
			}
			if tz != "" && cur.Timezone == "UTC" {
				cur.Timezone = tz
			}
		case "EXDATE":
			for _, part := range strings.Split(val, ",") {
				part = strings.TrimSpace(part)
				if part == "" {
					continue
				}
				t, _, _, err := parseICSDateValue(part, params)
				if err != nil {
					return nil, fmt.Errorf("invalid EXDATE %q: %w", part, err)
				}
				cur.ExDates = append(cur.ExDates, t.UTC())
			}
		}
	}

	return events, nil
}

func unfoldICSLines(raw string) []string {
	normalized := strings.ReplaceAll(raw, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	rawLines := strings.Split(normalized, "\n")

	out := make([]string, 0, len(rawLines))
	for _, line := range rawLines {
		if len(line) > 0 && (line[0] == ' ' || line[0] == '\t') && len(out) > 0 {
			out[len(out)-1] += line[1:]
		} else {
			out = append(out, line)
		}
	}
	return out
}

func splitICSProperty(line string) (string, map[string]string, string, bool) {
	colonIdx := -1
	inQuotes := false
	for i := 0; i < len(line); i++ {
		if line[i] == '"' {
			inQuotes = !inQuotes
		} else if line[i] == ':' && !inQuotes {
			colonIdx = i
			break
		}
	}
	if colonIdx <= 0 {
		return "", nil, "", false
	}

	head := line[:colonIdx]
	val := line[colonIdx+1:]
	parts := strings.Split(head, ";")
	name := strings.ToUpper(strings.TrimSpace(parts[0]))
	params := make(map[string]string)
	for _, p := range parts[1:] {
		eq := strings.IndexByte(p, '=')
		if eq > 0 {
			k := strings.ToUpper(strings.TrimSpace(p[:eq]))
			v := strings.Trim(strings.TrimSpace(p[eq+1:]), `"`)
			params[k] = v
		}
	}
	return name, params, val, true
}

func parseICSDateValue(val string, params map[string]string) (time.Time, bool, string, error) {
	v := strings.TrimSpace(val)
	if strings.EqualFold(params["VALUE"], "DATE") || len(v) == 8 {
		t, err := time.ParseInLocation("20060102", v, time.UTC)
		if err != nil {
			return time.Time{}, false, "", err
		}
		return t.UTC(), true, "UTC", nil
	}

	if strings.HasSuffix(v, "Z") {
		t, err := time.Parse("20060102T150405Z", v)
		if err != nil {
			return time.Time{}, false, "", err
		}
		return t.UTC(), false, "UTC", nil
	}

	tzName := strings.TrimSpace(params["TZID"])
	loc := time.UTC
	resolvedTZ := "UTC"
	if tzName != "" {
		if loaded, err := time.LoadLocation(tzName); err == nil {
			loc = loaded
			resolvedTZ = tzName
		}
	}
	t, err := time.ParseInLocation("20060102T150405", v, loc)
	if err != nil {
		return time.Time{}, false, "", err
	}
	return t.UTC(), false, resolvedTZ, nil
}

func parseICSDuration(raw string) (time.Duration, error) {
	s := strings.TrimSpace(strings.ToUpper(raw))
	if !strings.HasPrefix(s, "P") {
		return 0, fmt.Errorf("invalid duration")
	}
	s = s[1:]
	var total time.Duration
	inTime := false
	numStart := -1

	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == 'T' {
			inTime = true
			continue
		}
		if c >= '0' && c <= '9' {
			if numStart == -1 {
				numStart = i
			}
			continue
		}
		if numStart == -1 {
			return 0, fmt.Errorf("invalid duration")
		}
		n, err := strconv.Atoi(s[numStart:i])
		if err != nil {
			return 0, err
		}
		numStart = -1
		switch c {
		case 'W':
			total += time.Duration(n) * 7 * 24 * time.Hour
		case 'D':
			total += time.Duration(n) * 24 * time.Hour
		case 'H':
			if !inTime {
				return 0, fmt.Errorf("invalid duration")
			}
			total += time.Duration(n) * time.Hour
		case 'M':
			if !inTime {
				return 0, fmt.Errorf("invalid duration")
			}
			total += time.Duration(n) * time.Minute
		case 'S':
			if !inTime {
				return 0, fmt.Errorf("invalid duration")
			}
			total += time.Duration(n) * time.Second
		default:
			return 0, fmt.Errorf("unsupported duration unit %q", c)
		}
	}
	return total, nil
}
