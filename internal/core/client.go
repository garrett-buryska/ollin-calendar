package core

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Member represents a Household Member returned by Ollin Core's internal API.
type Member struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Role     string `json:"role"`
}

// AuditInput describes an Audit Entry submitted to Ollin Core.
type AuditInput struct {
	ActorID       string         `json:"actor_id,omitempty"`
	ActorUsername string         `json:"actor_username,omitempty"`
	Category      string         `json:"category"`
	Action        string         `json:"action"`
	TargetType    string         `json:"target_type,omitempty"`
	TargetID      string         `json:"target_id,omitempty"`
	TargetLabel   string         `json:"target_label,omitempty"`
	Visibility    string         `json:"visibility,omitempty"`
	Metadata      map[string]any `json:"metadata,omitempty"`
}

// Client communicates with Ollin Core's internal App API using OLLIN_APP_TOKEN.
type Client struct {
	baseURL string
	token   string
	http    *http.Client
}

// NewClient creates an Ollin Core internal API client.
func NewClient(baseURL, token string) *Client {
	return &Client{
		baseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		token:   strings.TrimSpace(token),
		http:    &http.Client{Timeout: 5 * time.Second},
	}
}

// Enabled reports whether both OLLIN_CORE_URL and OLLIN_APP_TOKEN are configured.
func (c *Client) Enabled() bool {
	return c != nil && c.baseURL != "" && c.token != ""
}

// ListMembers fetches the Household Member directory from Ollin Core.
func (c *Client) ListMembers(ctx context.Context) ([]Member, error) {
	if !c.Enabled() {
		return nil, fmt.Errorf("ollin core client not configured")
	}

	var payload struct {
		Members []Member `json:"members"`
	}
	if err := c.doJSONRequest(ctx, http.MethodGet, "/api/internal/members", nil, &payload); err != nil {
		return nil, fmt.Errorf("fetch members: %w", err)
	}
	if payload.Members == nil {
		payload.Members = []Member{}
	}
	return payload.Members, nil
}

// MemberUsernames returns a map of member ID -> username, returning an empty map on error.
func (c *Client) MemberUsernames(ctx context.Context) map[string]string {
	out := make(map[string]string)
	if !c.Enabled() {
		return out
	}
	members, err := c.ListMembers(ctx)
	if err != nil {
		return out
	}
	for _, m := range members {
		out[m.ID] = m.Username
	}
	return out
}

// RecordAudit submits an Audit Entry to Ollin Core.
func (c *Client) RecordAudit(ctx context.Context, input AuditInput) error {
	if !c.Enabled() {
		return nil
	}
	if err := c.doJSONRequest(ctx, http.MethodPost, "/api/internal/audit", input, nil); err != nil {
		return fmt.Errorf("post audit entry: %w", err)
	}
	return nil
}

func (c *Client) doJSONRequest(ctx context.Context, method, path string, reqBody any, out any) error {
	var bodyReader io.Reader
	if reqBody != nil {
		body, err := json.Marshal(reqBody)
		if err != nil {
			return fmt.Errorf("marshal request: %w", err)
		}
		bodyReader = bytes.NewReader(body)
	}

	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, bodyReader)
	if err != nil {
		return fmt.Errorf("build request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode >= 400 {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return fmt.Errorf("status %d", resp.StatusCode)
	}
	if out != nil {
		if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(out); err != nil {
			return fmt.Errorf("decode response: %w", err)
		}
	}
	return nil
}
