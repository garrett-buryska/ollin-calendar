import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import App, { resolveCoreOrigin } from "./App";

const alice = { id: "11111111-1111-1111-1111-111111111111", username: "alice", role: "member" as const };
const bob = { id: "22222222-2222-2222-2222-222222222222", username: "bob", role: "member" as const };

describe("Ollin Calendar App", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("loads member identity, renders calendar views, creates an event, and supports sharing", async () => {
    const events: Array<Record<string, unknown>> = [
      {
        id: "evt-1",
        owner_id: bob.id,
        owner_name: "bob",
        title: "Family Dinner",
        description: "Tacos",
        start_at: new Date().toISOString(),
        end_at: new Date(Date.now() + 3600_000).toISOString(),
        all_day: false,
        timezone: "UTC",
        visibility: "household_view",
        recurrence: "weekly",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/me") {
        return new Response(JSON.stringify({ member: alice }), { status: 200 });
      }
      if (url === "/api/members") {
        return new Response(JSON.stringify({ members: [alice, bob] }), { status: 200 });
      }
      if (url === "/api/calendars" && method === "GET") {
        return new Response(
          JSON.stringify({
            calendars: [
              {
                id: "cal-1",
                owner_id: alice.id,
                owner_name: "alice",
                name: "Personal",
                color: "#1d4ed8",
                visibility: "private",
                sort_order: 0,
                is_visible: true,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/events") && method === "GET") {
        return new Response(JSON.stringify({ events }), { status: 200 });
      }
      if (url === "/api/events" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const created = {
          id: "evt-2",
          owner_id: alice.id,
          owner_name: "alice",
          last_edited_by: alice.id,
          last_edited_by_name: "alice",
          ...body,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        events.push(created);
        return new Response(JSON.stringify({ event: created }), { status: 201 });
      }
      if (url === "/api/events/evt-2" && method === "DELETE") {
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("Ollin Calendar")).toBeInTheDocument();
    expect(screen.getByText("2 Household Members")).toBeInTheDocument();
    expect(await screen.findByText("Family Dinner")).toBeInTheDocument();

    // Switch between Month, Week, and Day views.
    await user.click(screen.getByRole("button", { name: "Week" }));
    await user.click(screen.getByRole("button", { name: "Day" }));
    await user.click(screen.getByRole("button", { name: "Month" }));

    // Open new event modal and create a recurring household event.
    await user.click(screen.getByRole("button", { name: "+ New Event" }));
    await user.type(screen.getByLabelText("Title"), "Trash Pickup");
    await user.selectOptions(screen.getByLabelText("Visibility"), "household_edit");
    await user.selectOptions(screen.getByLabelText("Recurrence"), "weekly");
    await user.click(screen.getByRole("button", { name: "Create Event" }));

    await waitFor(() => {
      expect(screen.getByText("Trash Pickup")).toBeInTheDocument();
    });

    const postCall = fetchMock.mock.calls.find(
      ([url, init]) => url === "/api/events" && init?.method === "POST",
    );
    expect(postCall).toBeDefined();
    const sent = JSON.parse(String(postCall?.[1]?.body));
    expect(sent.title).toBe("Trash Pickup");
    expect(sent.visibility).toBe("household_edit");
    expect(sent.recurrence).toBe("weekly");
  });

  it("derives Ollin Core origin and renders <ollin-app-launcher> in the header", async () => {
    expect(
      resolveCoreOrigin({ protocol: "https:", hostname: "calendar.example.com", port: "" }),
    ).toBe("https://ollin.example.com");
    expect(
      resolveCoreOrigin({ protocol: "http:", hostname: "calendar.localhost", port: "8080" }),
    ).toBe("http://ollin.localhost:8080");
    expect(
      resolveCoreOrigin({ protocol: "http:", hostname: "localhost", port: "5173" }),
    ).toBe("");
    expect(
      resolveCoreOrigin({ protocol: "http:", hostname: "127.0.0.1", port: "8080" }),
    ).toBe("");

    vi.stubGlobal("location", {
      ...window.location,
      protocol: "https:",
      hostname: "calendar.example.com",
      port: "",
      origin: "https://calendar.example.com",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/me") {
          return new Response(JSON.stringify({ member: alice }), { status: 200 });
        }
        if (url === "/api/members") {
          return new Response(JSON.stringify({ members: [alice] }), { status: 200 });
        }
        if (url === "/api/calendars") {
          return new Response(JSON.stringify({ calendars: [] }), { status: 200 });
        }
        if (url.startsWith("/api/events")) {
          return new Response(JSON.stringify({ events: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      }),
    );

    render(<App />);

    await waitFor(() => {
      const launcher = document.querySelector("header ollin-app-launcher");
      expect(launcher).not.toBeNull();
      expect(launcher?.getAttribute("theme")).toBe("light");
      expect(launcher?.getAttribute("core-url")).toBe("https://ollin.example.com");
    });

    const script = document.head.querySelector('script[src="https://ollin.example.com/launcher.js"]');
    expect(script).not.toBeNull();
  });

  it("renders 3-zone cockpit with collapsible left rail, mini-month, Calendars CRUD/toggles, and slide-over inspector", async () => {
    const calendars: Array<Record<string, unknown>> = [
      {
        id: "cal-personal",
        owner_id: alice.id,
        owner_name: "alice",
        name: "Personal",
        color: "#1d4ed8",
        visibility: "private",
        sort_order: 0,
        is_visible: true,
      },
      {
        id: "cal-family",
        owner_id: bob.id,
        owner_name: "bob",
        name: "Family",
        color: "#0f766e",
        visibility: "household_view",
        sort_order: 1,
        is_visible: true,
      },
    ];
    const events: Array<Record<string, unknown>> = [
      {
        id: "evt-personal",
        calendar_id: "cal-personal",
        calendar_name: "Personal",
        calendar_color: "#1d4ed8",
        owner_id: alice.id,
        owner_name: "alice",
        title: "Solo Run",
        description: "",
        start_at: new Date().toISOString(),
        end_at: new Date(Date.now() + 3600_000).toISOString(),
        all_day: false,
        timezone: "UTC",
        visibility: "private",
        visibility_override: null,
        recurrence: "none",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: "evt-family",
        calendar_id: "cal-family",
        calendar_name: "Family",
        calendar_color: "#0f766e",
        owner_id: bob.id,
        owner_name: "bob",
        title: "Sunday Dinner",
        description: "",
        start_at: new Date().toISOString(),
        end_at: new Date(Date.now() + 3600_000).toISOString(),
        all_day: false,
        timezone: "UTC",
        visibility: "household_view",
        visibility_override: null,
        recurrence: "none",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/me") {
        return new Response(JSON.stringify({ member: alice }), { status: 200 });
      }
      if (url === "/api/members") {
        return new Response(JSON.stringify({ members: [alice, bob] }), { status: 200 });
      }
      if (url === "/api/calendars" && method === "GET") {
        return new Response(JSON.stringify({ calendars }), { status: 200 });
      }
      if (url === "/api/calendars" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const created = {
          id: "cal-work",
          owner_id: alice.id,
          owner_name: "alice",
          sort_order: calendars.length,
          is_visible: true,
          ...body,
        };
        calendars.push(created);
        return new Response(JSON.stringify({ calendar: created }), { status: 201 });
      }
      if (url === "/api/calendars/cal-personal" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const target = calendars.find((c) => c.id === "cal-personal")!;
        Object.assign(target, body);
        return new Response(JSON.stringify({ calendar: target }), { status: 200 });
      }
      if (url.startsWith("/api/events") && method === "GET") {
        return new Response(JSON.stringify({ events }), { status: 200 });
      }
      if (url === "/api/events" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const cal = calendars.find((c) => c.id === body.calendar_id) ?? calendars[0];
        const created = {
          id: "evt-new",
          owner_id: alice.id,
          owner_name: "alice",
          calendar_name: cal.name,
          calendar_color: cal.color,
          visibility: body.visibility_override ?? cal.visibility,
          ...body,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        events.push(created);
        return new Response(JSON.stringify({ event: created }), { status: 201 });
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);

    // 3-zone cockpit: left rail with mini-month and Calendars list.
    expect(await screen.findByLabelText("Calendar sidebar")).toBeInTheDocument();
    expect(screen.getByLabelText("Mini month")).toBeInTheDocument();
    expect(screen.getByLabelText("Calendars")).toBeInTheDocument();

    // Both events are visible initially.
    expect(await screen.findByText("Solo Run")).toBeInTheDocument();
    expect(screen.getByText("Sunday Dinner")).toBeInTheDocument();

    // Toggling Family calendar hides Sunday Dinner from the grid.
    await user.click(screen.getByLabelText("Toggle Family"));
    expect(screen.queryByText("Sunday Dinner")).not.toBeInTheDocument();
    expect(screen.getByText("Solo Run")).toBeInTheDocument();

    // Collapse and expand the left rail.
    await user.click(screen.getByRole("button", { name: "Toggle sidebar" }));
    expect(screen.queryByLabelText("Mini month")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Toggle sidebar" }));
    expect(screen.getByLabelText("Mini month")).toBeInTheDocument();

    // Create a new Calendar ("Work").
    await user.click(screen.getByRole("button", { name: "+ New Calendar" }));
    await user.type(screen.getByLabelText("Calendar name"), "Work");
    await user.selectOptions(screen.getByLabelText("Default visibility"), "household_view");
    await user.click(screen.getByRole("button", { name: "Create Calendar" }));
    expect(await screen.findByText("Work")).toBeInTheDocument();

    // Open slide-over right inspector drawer to create an event on "Work" with a private override.
    await user.click(screen.getByRole("button", { name: "+ New Event" }));
    expect(screen.getByLabelText("Event inspector")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Calendar"), "cal-work");
    await user.type(screen.getByLabelText("Title"), "1:1 Review");
    await user.selectOptions(screen.getByLabelText("Visibility"), "private");
    await user.click(screen.getByRole("button", { name: "Create Event" }));

    expect(await screen.findByText("1:1 Review")).toBeInTheDocument();
  });
});
