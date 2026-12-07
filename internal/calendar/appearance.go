package calendar

import (
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/garrett-buryska/ollin-calendar/internal/auth"
	"github.com/garrett-buryska/ollin-calendar/internal/httpx"
	"github.com/jackc/pgx/v5"
)

var (
	validThemes = map[string]bool{
		"chrono-editorial":  true,
		"midnight-obsidian": true,
		"nordic-mist":       true,
		"warm-terracotta":   true,
		"forest-study":      true,
		"high-contrast":     true,
	}
	validDensities = map[string]bool{
		"compact":     true,
		"comfortable": true,
		"spacious":    true,
	}
	validClockFormats = map[string]bool{
		"12h": true,
		"24h": true,
	}
	validWeekStartDays = map[string]bool{
		"sunday":   true,
		"monday":   true,
		"saturday": true,
	}
	timeOfDayPattern = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)
)

// AppearanceProfile represents a Member's persisted visual and scheduling preferences.
type AppearanceProfile struct {
	MemberID           string    `json:"member_id"`
	Theme              string    `json:"theme"`
	AccentColor        string    `json:"accent_color"`
	Density            string    `json:"density"`
	ClockFormat        string    `json:"clock_format"`
	WeekStartDay       string    `json:"week_start_day"`
	WorkingHoursStart  string    `json:"working_hours_start"`
	WorkingHoursEnd    string    `json:"working_hours_end"`
	DimWeekends        bool      `json:"dim_weekends"`
	ShowDeclinedEvents bool      `json:"show_declined_events"`
	CreatedAt          time.Time `json:"created_at"`
	UpdatedAt          time.Time `json:"updated_at"`
}

const appearanceSelectColumns = `member_id::text, theme, accent_color, density, clock_format, week_start_day, working_hours_start, working_hours_end, dim_weekends, show_declined_events, created_at, updated_at`

func defaultAppearanceProfile(memberID string) AppearanceProfile {
	return AppearanceProfile{
		MemberID:           memberID,
		Theme:              "chrono-editorial",
		AccentColor:        "",
		Density:            "comfortable",
		ClockFormat:        "12h",
		WeekStartDay:       "sunday",
		WorkingHoursStart:  "09:00",
		WorkingHoursEnd:    "17:00",
		DimWeekends:        true,
		ShowDeclinedEvents: true,
	}
}

func scanAppearanceProfile(row pgx.Row) (AppearanceProfile, error) {
	var p AppearanceProfile
	err := row.Scan(
		&p.MemberID,
		&p.Theme,
		&p.AccentColor,
		&p.Density,
		&p.ClockFormat,
		&p.WeekStartDay,
		&p.WorkingHoursStart,
		&p.WorkingHoursEnd,
		&p.DimWeekends,
		&p.ShowDeclinedEvents,
		&p.CreatedAt,
		&p.UpdatedAt,
	)
	return p, err
}

// GetAppearance returns the authenticated Member's Appearance Profile, creating defaults if absent.
func (h *Handler) GetAppearance(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	if _, err := h.pool.Exec(r.Context(), `
		INSERT INTO appearance_profiles (member_id)
		VALUES ($1)
		ON CONFLICT (member_id) DO NOTHING`, member.ID); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "failed to initialize appearance profile")
		return
	}

	row := h.pool.QueryRow(r.Context(), `
		SELECT `+appearanceSelectColumns+`
		FROM appearance_profiles
		WHERE member_id = $1`, member.ID)
	profile, err := scanAppearanceProfile(row)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "failed to load appearance profile")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"appearance": profile})
}

type updateAppearanceRequest struct {
	Theme              *string `json:"theme"`
	AccentColor        *string `json:"accent_color"`
	Density            *string `json:"density"`
	ClockFormat        *string `json:"clock_format"`
	WeekStartDay       *string `json:"week_start_day"`
	WorkingHoursStart  *string `json:"working_hours_start"`
	WorkingHoursEnd    *string `json:"working_hours_end"`
	DimWeekends        *bool   `json:"dim_weekends"`
	ShowDeclinedEvents *bool   `json:"show_declined_events"`
}

// UpdateAppearance validates and persists the authenticated Member's Appearance Profile.
func (h *Handler) UpdateAppearance(w http.ResponseWriter, r *http.Request) {
	member, ok := auth.RequireAuthenticated(w, r)
	if !ok {
		return
	}

	var req updateAppearanceRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	// Start from existing profile or defaults so partial updates preserve unset fields.
	profile := defaultAppearanceProfile(member.ID)
	existingRow := h.pool.QueryRow(r.Context(), `
		SELECT `+appearanceSelectColumns+`
		FROM appearance_profiles
		WHERE member_id = $1`, member.ID)
	if existing, err := scanAppearanceProfile(existingRow); err == nil {
		profile = existing
	}

	if req.Theme != nil {
		theme := strings.TrimSpace(*req.Theme)
		if !validThemes[theme] {
			httpx.WriteError(w, http.StatusBadRequest, "invalid theme")
			return
		}
		profile.Theme = theme
	}
	if req.AccentColor != nil {
		accent := strings.TrimSpace(*req.AccentColor)
		if accent != "" && !hexColorPattern.MatchString(accent) {
			httpx.WriteError(w, http.StatusBadRequest, "invalid accent_color")
			return
		}
		profile.AccentColor = accent
	}
	if req.Density != nil {
		density := strings.TrimSpace(*req.Density)
		if !validDensities[density] {
			httpx.WriteError(w, http.StatusBadRequest, "invalid density")
			return
		}
		profile.Density = density
	}
	if req.ClockFormat != nil {
		cf := strings.TrimSpace(*req.ClockFormat)
		if !validClockFormats[cf] {
			httpx.WriteError(w, http.StatusBadRequest, "invalid clock_format")
			return
		}
		profile.ClockFormat = cf
	}
	if req.WeekStartDay != nil {
		wsd := strings.TrimSpace(*req.WeekStartDay)
		if !validWeekStartDays[wsd] {
			httpx.WriteError(w, http.StatusBadRequest, "invalid week_start_day")
			return
		}
		profile.WeekStartDay = wsd
	}
	if req.WorkingHoursStart != nil {
		start := strings.TrimSpace(*req.WorkingHoursStart)
		if !timeOfDayPattern.MatchString(start) {
			httpx.WriteError(w, http.StatusBadRequest, "invalid working_hours_start")
			return
		}
		profile.WorkingHoursStart = start
	}
	if req.WorkingHoursEnd != nil {
		end := strings.TrimSpace(*req.WorkingHoursEnd)
		if !timeOfDayPattern.MatchString(end) {
			httpx.WriteError(w, http.StatusBadRequest, "invalid working_hours_end")
			return
		}
		profile.WorkingHoursEnd = end
	}
	if profile.WorkingHoursStart >= profile.WorkingHoursEnd {
		httpx.WriteError(w, http.StatusBadRequest, "working_hours_start must be before working_hours_end")
		return
	}
	if req.DimWeekends != nil {
		profile.DimWeekends = *req.DimWeekends
	}
	if req.ShowDeclinedEvents != nil {
		profile.ShowDeclinedEvents = *req.ShowDeclinedEvents
	}

	row := h.pool.QueryRow(r.Context(), `
		INSERT INTO appearance_profiles (
			member_id, theme, accent_color, density, clock_format, week_start_day,
			working_hours_start, working_hours_end, dim_weekends, show_declined_events
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		ON CONFLICT (member_id) DO UPDATE SET
			theme = EXCLUDED.theme,
			accent_color = EXCLUDED.accent_color,
			density = EXCLUDED.density,
			clock_format = EXCLUDED.clock_format,
			week_start_day = EXCLUDED.week_start_day,
			working_hours_start = EXCLUDED.working_hours_start,
			working_hours_end = EXCLUDED.working_hours_end,
			dim_weekends = EXCLUDED.dim_weekends,
			show_declined_events = EXCLUDED.show_declined_events,
			updated_at = now()
		RETURNING `+appearanceSelectColumns,
		member.ID,
		profile.Theme,
		profile.AccentColor,
		profile.Density,
		profile.ClockFormat,
		profile.WeekStartDay,
		profile.WorkingHoursStart,
		profile.WorkingHoursEnd,
		profile.DimWeekends,
		profile.ShowDeclinedEvents,
	)
	saved, err := scanAppearanceProfile(row)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "failed to save appearance profile")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"appearance": saved})
}
