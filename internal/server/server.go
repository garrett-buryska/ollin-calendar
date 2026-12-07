package server

import (
	"io/fs"
	"log"
	"net/http"
	"strings"

	"github.com/garrett-buryska/ollin-calendar/internal/auth"
	"github.com/garrett-buryska/ollin-calendar/internal/calendar"
	"github.com/garrett-buryska/ollin-calendar/internal/core"
	"github.com/garrett-buryska/ollin-calendar/internal/httpx"
	"github.com/garrett-buryska/ollin-calendar/web"
	"github.com/jackc/pgx/v5/pgxpool"
)

// New builds the HTTP handler for ollin-calendar.
func New(pool *pgxpool.Pool, coreClient *core.Client) http.Handler {
	mux := http.NewServeMux()
	calendarHandler := calendar.NewHandler(pool, coreClient)

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if pool != nil {
			if err := pool.Ping(r.Context()); err != nil {
				httpx.WriteJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "unhealthy"})
				return
			}
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	mux.HandleFunc("GET /api/me", func(w http.ResponseWriter, r *http.Request) {
		member, ok := auth.RequireAuthenticated(w, r)
		if !ok {
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"member": member})
	})

	mux.HandleFunc("GET /api/members", func(w http.ResponseWriter, r *http.Request) {
		member, ok := auth.RequireAuthenticated(w, r)
		if !ok {
			return
		}
		members, err := coreClient.ListMembers(r.Context())
		if err != nil {
			log.Printf("ollin-calendar: failed to fetch household members from core: %v", err)
			members = []core.Member{{
				ID:       member.ID,
				Username: member.Username,
				Role:     string(member.Role),
			}}
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"members": members})
	})

	// Calendars API
	mux.HandleFunc("GET /api/calendars", calendarHandler.ListCalendars)
	mux.HandleFunc("POST /api/calendars", calendarHandler.CreateCalendar)
	mux.HandleFunc("PUT /api/calendars/reorder", calendarHandler.ReorderCalendars)
	mux.HandleFunc("PUT /api/calendars/{id}", calendarHandler.UpdateCalendar)
	mux.HandleFunc("DELETE /api/calendars/{id}", calendarHandler.DeleteCalendar)

	// Calendar Events API
	mux.HandleFunc("GET /api/events", calendarHandler.List)
	mux.HandleFunc("POST /api/events", calendarHandler.Create)
	mux.HandleFunc("GET /api/events/{id}", calendarHandler.Get)
	mux.HandleFunc("PUT /api/events/{id}", calendarHandler.Update)
	mux.HandleFunc("DELETE /api/events/{id}", calendarHandler.Delete)
	mux.HandleFunc("POST /api/events/{id}/rsvps", calendarHandler.InviteMembers)
	mux.HandleFunc("DELETE /api/events/{id}/rsvps/{memberId}", calendarHandler.UninviteMember)
	mux.HandleFunc("PUT /api/events/{id}/rsvp", calendarHandler.UpdateRSVP)

	// Household Free/Busy Availability API
	mux.HandleFunc("GET /api/availability", calendarHandler.Availability)

	// Appearance Profile API
	mux.HandleFunc("GET /api/appearance", calendarHandler.GetAppearance)
	mux.HandleFunc("PUT /api/appearance", calendarHandler.UpdateAppearance)

	// Tasks API
	mux.HandleFunc("GET /api/tasks", calendarHandler.ListTasks)
	mux.HandleFunc("POST /api/tasks", calendarHandler.CreateTask)
	mux.HandleFunc("GET /api/tasks/{id}", calendarHandler.GetTask)
	mux.HandleFunc("PUT /api/tasks/{id}", calendarHandler.UpdateTask)
	mux.HandleFunc("DELETE /api/tasks/{id}", calendarHandler.DeleteTask)

	// Local .ics Import & Export API
	mux.HandleFunc("GET /api/ics/export", calendarHandler.ExportICS)
	mux.HandleFunc("POST /api/ics/import", calendarHandler.ImportICS)

	// Embedded SPA static files.
	distFS, err := fs.Sub(web.DistFS, "dist")
	if err != nil {
		log.Fatalf("embed dist fs: %v", err)
	}
	fileServer := http.FileServer(http.FS(distFS))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			httpx.WriteError(w, http.StatusNotFound, "not found")
			return
		}
		cleanPath := strings.TrimPrefix(r.URL.Path, "/")
		if cleanPath == "" {
			cleanPath = "index.html"
		}
		if _, statErr := fs.Stat(distFS, cleanPath); statErr != nil {
			r2 := r.Clone(r.Context())
			r2.URL.Path = "/"
			fileServer.ServeHTTP(w, r2)
			return
		}
		fileServer.ServeHTTP(w, r)
	})

	return mux
}
