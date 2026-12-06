package auth

import (
	"net/http"
	"strings"

	"github.com/garrett-buryska/ollin-calendar/internal/httpx"
	"github.com/google/uuid"
)

// Role represents a Household Member's role forwarded by Ollin Core.
type Role string

const (
	RoleAdmin  Role = "admin"
	RoleMember Role = "member"
)

// Member represents the authenticated Household Member from Ollin forward-auth headers.
type Member struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Role     Role   `json:"role"`
}

// RequireAuthenticated extracts and validates X-Ollin-* identity headers.
// On failure it writes 401 Unauthorized and returns false.
func RequireAuthenticated(w http.ResponseWriter, r *http.Request) (Member, bool) {
	id := strings.TrimSpace(r.Header.Get("X-Ollin-Member-ID"))
	username := strings.TrimSpace(r.Header.Get("X-Ollin-Username"))
	rawRole := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Ollin-Role")))

	if id == "" || username == "" {
		httpx.WriteError(w, http.StatusUnauthorized, "unauthorized")
		return Member{}, false
	}
	if _, err := uuid.Parse(id); err != nil {
		httpx.WriteError(w, http.StatusUnauthorized, "unauthorized")
		return Member{}, false
	}

	var role Role
	switch Role(rawRole) {
	case RoleAdmin, RoleMember:
		role = Role(rawRole)
	default:
		httpx.WriteError(w, http.StatusUnauthorized, "unauthorized")
		return Member{}, false
	}

	return Member{
		ID:       id,
		Username: username,
		Role:     role,
	}, true
}
