import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
        rrule: "FREQ=WEEKLY",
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
    await user.selectOptions(screen.getByLabelText("Recurrence"), "WEEKLY");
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
    expect(sent.rrule).toBe("FREQ=WEEKLY");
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

  it("loads Appearance Profile, opens Appearance Studio, switches themes/settings, and syncs <ollin-app-launcher>", async () => {
    let savedAppearance = {
      member_id: alice.id,
      theme: "midnight-obsidian",
      accent_color: "",
      density: "comfortable",
      clock_format: "12h",
      week_start_day: "sunday",
      working_hours_start: "09:00",
      working_hours_end: "17:00",
      dim_weekends: true,
      show_declined_events: true,
    };

    const today = new Date();
    const startAt = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 14, 30, 0);
    const endAt = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 15, 30, 0);

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/me") {
        return new Response(JSON.stringify({ member: alice }), { status: 200 });
      }
      if (url === "/api/members") {
        return new Response(JSON.stringify({ members: [alice] }), { status: 200 });
      }
      if (url === "/api/appearance" && method === "GET") {
        return new Response(JSON.stringify({ appearance: savedAppearance }), { status: 200 });
      }
      if (url === "/api/appearance" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        savedAppearance = { ...savedAppearance, ...body };
        return new Response(JSON.stringify({ appearance: savedAppearance }), { status: 200 });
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
        return new Response(
          JSON.stringify({
            events: [
              {
                id: "evt-1",
                calendar_id: "cal-1",
                owner_id: alice.id,
                owner_name: "alice",
                title: "Afternoon Sync",
                description: "",
                start_at: startAt.toISOString(),
                end_at: endAt.toISOString(),
                all_day: false,
                timezone: "UTC",
                visibility: "private",
                recurrence: "none",
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    const { container } = render(<App />);

    // Loaded profile applies dark theme and syncs <ollin-app-launcher theme="dark">.
    await waitFor(() => {
      const root = container.querySelector("[data-theme]");
      expect(root).toHaveAttribute("data-theme", "midnight-obsidian");
      expect(root).toHaveAttribute("data-density", "comfortable");
    });
    const launcher = container.querySelector("ollin-app-launcher");
    expect(launcher).toHaveAttribute("theme", "dark");

    // Open Appearance Studio.
    await user.click(screen.getByRole("button", { name: "Appearance" }));
    expect(await screen.findByRole("dialog", { name: "Appearance Studio" })).toBeInTheDocument();

    // All 6 curated themes are listed.
    for (const label of [
      "Chrono Editorial",
      "Midnight Obsidian",
      "Nordic Mist",
      "Warm Terracotta",
      "Forest Study",
      "High Contrast",
    ]) {
      expect(screen.getByRole("button", { name: new RegExp(label, "i") })).toBeInTheDocument();
    }

    // Switch to a light theme ("Warm Terracotta") -> launcher syncs to "light".
    await user.click(screen.getByRole("button", { name: /Warm Terracotta/i }));
    await waitFor(() => {
      expect(container.querySelector("[data-theme]")).toHaveAttribute("data-theme", "warm-terracotta");
      expect(container.querySelector("ollin-app-launcher")).toHaveAttribute("theme", "light");
    });

    // Switch to a dark theme ("Forest Study") -> launcher syncs to "dark".
    await user.click(screen.getByRole("button", { name: /Forest Study/i }));
    await waitFor(() => {
      expect(container.querySelector("[data-theme]")).toHaveAttribute("data-theme", "forest-study");
      expect(container.querySelector("ollin-app-launcher")).toHaveAttribute("theme", "dark");
    });

    // Change density, clock format, week start day, working hours, and toggles.
    await user.selectOptions(screen.getByLabelText("UI density"), "compact");
    await user.selectOptions(screen.getByLabelText("Clock format"), "24h");
    await user.selectOptions(screen.getByLabelText("Week starts on"), "monday");
    await user.clear(screen.getByLabelText("Custom accent hex"));
    await user.type(screen.getByLabelText("Custom accent hex"), "#e11d48");

    const dimWeekendsCheckbox = screen.getByLabelText("Dim weekends");
    expect(dimWeekendsCheckbox).toBeChecked();
    await user.click(dimWeekendsCheckbox);
    expect(dimWeekendsCheckbox).not.toBeChecked();

    const showDeclinedCheckbox = screen.getByLabelText("Show declined events");
    expect(showDeclinedCheckbox).toBeChecked();
    await user.click(showDeclinedCheckbox);
    expect(showDeclinedCheckbox).not.toBeChecked();

    // Close studio and verify live cockpit updates (density, accent, week start Mon, 24h day view).
    await user.click(screen.getByRole("button", { name: "Close Appearance Studio" }));
    const root = container.querySelector("[data-theme]") as HTMLElement;
    expect(root).toHaveAttribute("data-density", "compact");
    expect(root.style.getPropertyValue("--accent")).toBe("#e11d48");

    // Month grid header starts with Mon when week_start_day is monday.
    const dayHeaders = Array.from(container.querySelectorAll("[data-weekday-header]")).map((el) => el.textContent);
    expect(dayHeaders[0]).toBe("Mon");

    // Day view shows 24h time (14:30).
    await user.click(screen.getByRole("button", { name: "Day" }));
    expect(screen.getByText(/14:30/)).toBeInTheDocument();

    // Verify PUT /api/appearance was called with updated preferences.
    const putCalls = fetchMock.mock.calls.filter(
      ([url, init]) => url === "/api/appearance" && init?.method === "PUT",
    );
    expect(putCalls.length).toBeGreaterThan(0);
    const lastPutBody = JSON.parse(String(putCalls[putCalls.length - 1][1]?.body ?? "{}"));
    expect(lastPutBody.theme).toBe("forest-study");
    expect(lastPutBody.density).toBe("compact");
    expect(lastPutBody.clock_format).toBe("24h");
    expect(lastPutBody.week_start_day).toBe("monday");
    expect(lastPutBody.dim_weekends).toBe(false);
    expect(lastPutBody.show_declined_events).toBe(false);
  });

  it("supports all 7 calendar views and keyboard shortcuts (1-7, T, C, arrows/brackets)", async () => {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 10, 0, 0, 0);
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 11, 0, 0, 0);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/me") return new Response(JSON.stringify({ member: alice }), { status: 200 });
      if (url === "/api/members") return new Response(JSON.stringify({ members: [alice] }), { status: 200 });
      if (url === "/api/calendars") {
        return new Response(
          JSON.stringify({
            calendars: [{ id: "cal-1", owner_id: alice.id, name: "Personal", color: "#1d4ed8", visibility: "private", sort_order: 0, is_visible: true }],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/events")) {
        return new Response(
          JSON.stringify({
            events: [
              {
                id: "evt-1",
                calendar_id: "cal-1",
                calendar_color: "#1d4ed8",
                owner_id: alice.id,
                title: "Morning Standup",
                description: "",
                location: "",
                meeting_url: "",
                color: "",
                start_at: start.toISOString(),
                end_at: end.toISOString(),
                all_day: false,
                timezone: "UTC",
                visibility: "private",
                recurrence: "none",
                created_at: start.toISOString(),
                updated_at: start.toISOString(),
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    const { container } = render(<App />);

    expect(await screen.findByText("Morning Standup")).toBeInTheDocument();

    // All 7 view buttons are present in the top bar.
    for (const label of ["Day", "3-Day", "Work Week", "Week", "Month", "Agenda", "Year"]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }

    // Keyboard shortcuts 1-7 switch views.
    await user.keyboard("1");
    expect(container.querySelector("[data-view-mode]")).toHaveAttribute("data-view-mode", "day");

    await user.keyboard("2");
    expect(container.querySelector("[data-view-mode]")).toHaveAttribute("data-view-mode", "3day");

    await user.keyboard("3");
    expect(container.querySelector("[data-view-mode]")).toHaveAttribute("data-view-mode", "work_week");

    await user.keyboard("4");
    expect(container.querySelector("[data-view-mode]")).toHaveAttribute("data-view-mode", "week");

    await user.keyboard("5");
    expect(container.querySelector("[data-view-mode]")).toHaveAttribute("data-view-mode", "month");

    await user.keyboard("6");
    expect(container.querySelector("[data-view-mode]")).toHaveAttribute("data-view-mode", "agenda");
    expect(screen.getByText("Morning Standup")).toBeInTheDocument();

    await user.keyboard("7");
    expect(container.querySelector("[data-view-mode]")).toHaveAttribute("data-view-mode", "year");
    expect(screen.getByText(String(today.getFullYear()))).toBeInTheDocument();

    // Bracket navigation and 't' for Today work.
    await user.keyboard("]");
    expect(screen.getByText(String(today.getFullYear() + 1))).toBeInTheDocument();
    await user.keyboard("t");
    expect(screen.getByText(String(today.getFullYear()))).toBeInTheDocument();

    // 'c' opens the New Event inspector, and typing '1' inside Title input does NOT switch views.
    await user.keyboard("c");
    const titleInput = await screen.findByLabelText("Title");
    await user.type(titleInput, "1-on-1");
    expect(container.querySelector("[data-view-mode]")).toHaveAttribute("data-view-mode", "year");
  });

  it("supports rich Event fields (location, meeting URL quick-join link, and custom color override)", async () => {
    const events: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/me") return new Response(JSON.stringify({ member: alice }), { status: 200 });
      if (url === "/api/members") return new Response(JSON.stringify({ members: [alice] }), { status: 200 });
      if (url === "/api/calendars") {
        return new Response(
          JSON.stringify({
            calendars: [{ id: "cal-1", owner_id: alice.id, name: "Personal", color: "#1d4ed8", visibility: "private", sort_order: 0, is_visible: true }],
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
          id: "evt-rich-1",
          owner_id: alice.id,
          owner_name: "alice",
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
    expect(await screen.findByText("Ollin Calendar")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "+ New Event" }));
    await user.type(screen.getByLabelText("Title"), "Client Demo");
    await user.type(screen.getByLabelText("Location"), "Conf Room B");
    await user.type(screen.getByLabelText("Meeting URL"), "https://meet.example.com/demo");
    await user.click(screen.getByRole("button", { name: "Color #be123c" }));
    await user.click(screen.getByRole("button", { name: "Create Event" }));

    const eventCard = await screen.findByText("Client Demo");
    expect(eventCard).toBeInTheDocument();

    const postCall = fetchMock.mock.calls.find(([url, init]) => url === "/api/events" && init?.method === "POST");
    const sent = JSON.parse(String(postCall?.[1]?.body));
    expect(sent.location).toBe("Conf Room B");
    expect(sent.meeting_url).toBe("https://meet.example.com/demo");
    expect(sent.color).toBe("#be123c");

    // Re-open the event in the inspector and verify the quick-join link is rendered.
    await user.click(eventCard);
    const joinLink = await screen.findByRole("link", { name: /Join meeting/i });
    expect(joinLink).toHaveAttribute("href", "https://meet.example.com/demo");
  });

  it("renders time-grid views with working-hours shading, live current-time indicator, and optional secondary timezone rail", async () => {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 10, 0, 0, 0);
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 11, 30, 0, 0);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/me") return new Response(JSON.stringify({ member: alice }), { status: 200 });
      if (url === "/api/members") return new Response(JSON.stringify({ members: [alice] }), { status: 200 });
      if (url === "/api/calendars") {
        return new Response(
          JSON.stringify({
            calendars: [{ id: "cal-1", owner_id: alice.id, name: "Personal", color: "#1d4ed8", visibility: "private", sort_order: 0, is_visible: true }],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/events")) {
        return new Response(
          JSON.stringify({
            events: [
              {
                id: "evt-grid-1",
                calendar_id: "cal-1",
                calendar_color: "#1d4ed8",
                owner_id: alice.id,
                title: "Deep Work",
                description: "",
                location: "Desk",
                meeting_url: "",
                color: "",
                start_at: start.toISOString(),
                end_at: end.toISOString(),
                all_day: false,
                timezone: "UTC",
                visibility: "private",
                recurrence: "none",
                created_at: start.toISOString(),
                updated_at: start.toISOString(),
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    const { container } = render(<App />);
    expect(await screen.findByText("Deep Work")).toBeInTheDocument();

    // Switch to Week view (time-grid).
    await user.click(screen.getByRole("button", { name: "Week" }));
    expect(container.querySelector("[data-view-mode]")).toHaveAttribute("data-view-mode", "week");
    expect(screen.getByTestId("current-time-indicator")).toBeInTheDocument();

    // Working hours shading: 09:00 is working hour, 02:00 is non-working hour.
    expect(container.querySelector('[data-hour="9"][data-working-hour="true"]')).toBeInTheDocument();
    expect(container.querySelector('[data-hour="2"][data-working-hour="false"]')).toBeInTheDocument();

    // Secondary timezone rail is off initially, then appears when selected.
    expect(screen.queryByTestId("secondary-timezone-rail")).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Secondary timezone"), "Europe/London");
    expect(screen.getByTestId("secondary-timezone-rail")).toBeInTheDocument();
  });

  it("supports drag-to-create, drag-to-move, and drag-to-resize on time-grid views", async () => {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 9, 0, 0, 0);
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 10, 0, 0, 0);
    const events: Array<Record<string, unknown>> = [
      {
        id: "evt-dnd-1",
        calendar_id: "cal-1",
        calendar_color: "#1d4ed8",
        owner_id: alice.id,
        title: "Sprint Planning",
        description: "",
        location: "",
        meeting_url: "",
        color: "",
        start_at: start.toISOString(),
        end_at: end.toISOString(),
        all_day: false,
        timezone: "UTC",
        visibility: "private",
        recurrence: "none",
        created_at: start.toISOString(),
        updated_at: start.toISOString(),
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/me") return new Response(JSON.stringify({ member: alice }), { status: 200 });
      if (url === "/api/members") return new Response(JSON.stringify({ members: [alice] }), { status: 200 });
      if (url === "/api/calendars") {
        return new Response(
          JSON.stringify({
            calendars: [{ id: "cal-1", owner_id: alice.id, name: "Personal", color: "#1d4ed8", visibility: "private", sort_order: 0, is_visible: true }],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/events") && method === "GET") {
        return new Response(JSON.stringify({ events }), { status: 200 });
      }
      if (url === "/api/events" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const created = { id: "evt-dnd-2", owner_id: alice.id, ...body, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        events.push(created);
        return new Response(JSON.stringify({ event: created }), { status: 201 });
      }
      if (url === "/api/events/evt-dnd-1" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        events[0] = { ...events[0], ...body };
        return new Response(JSON.stringify({ event: events[0] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    const { container } = render(<App />);
    expect(await screen.findByText("Sprint Planning")).toBeInTheDocument();

    // Switch to Day view so there is 1 day column.
    await user.click(screen.getByRole("button", { name: "Day" }));
    const dayCol = container.querySelector("[data-day-column]") as HTMLElement;
    expect(dayCol).toBeInTheDocument();

    // 1. Drag-to-create from 13:00 (y=624) to 14:00 (y=672).
    fireEvent.mouseDown(dayCol, { button: 0, clientX: 50, clientY: 13 * 48 });
    fireEvent.mouseMove(window, { clientX: 50, clientY: 14 * 48 });
    expect(screen.getByTestId("drag-create-preview")).toBeInTheDocument();
    fireEvent.mouseUp(window, { clientX: 50, clientY: 14 * 48 });

    const titleInput = await screen.findByLabelText("Title");
    await user.type(titleInput, "Afternoon Focus");
    await user.click(screen.getByRole("button", { name: "Create Event" }));
    expect(await screen.findByText("Afternoon Focus")).toBeInTheDocument();

    // 2. Drag-to-move "Sprint Planning" from 09:00 to 11:00.
    const eventCard = container.querySelector('[data-event-id="evt-dnd-1"]') as HTMLElement;
    fireEvent.mouseDown(eventCard, { button: 0, clientX: 50, clientY: 9 * 48 + 10 });
    fireEvent.mouseMove(window, { clientX: 50, clientY: 11 * 48 + 10 });
    fireEvent.mouseUp(window, { clientX: 50, clientY: 11 * 48 + 10 });

    await waitFor(() => {
      const putCalls = fetchMock.mock.calls.filter(([url, init]) => url === "/api/events/evt-dnd-1" && init?.method === "PUT");
      expect(putCalls.length).toBe(1);
    });
    const moveBody = JSON.parse(
      String(fetchMock.mock.calls.find(([url, init]) => url === "/api/events/evt-dnd-1" && init?.method === "PUT")?.[1]?.body),
    );
    expect(new Date(moveBody.start_at).getHours()).toBe(11);
    expect(new Date(moveBody.end_at).getHours()).toBe(12);

    // 3. Drag-to-resize "Sprint Planning" bottom edge from 12:00 to 13:30.
    const resizeHandle = screen.getByTestId("resize-handle-evt-dnd-1");
    fireEvent.mouseDown(resizeHandle, { button: 0, clientX: 50, clientY: 12 * 48 });
    fireEvent.mouseMove(window, { clientX: 50, clientY: 13 * 48 + 24 });
    fireEvent.mouseUp(window, { clientX: 50, clientY: 13 * 48 + 24 });

    await waitFor(() => {
      const putCalls = fetchMock.mock.calls.filter(([url, init]) => url === "/api/events/evt-dnd-1" && init?.method === "PUT");
      expect(putCalls.length).toBe(2);
    });
    const resizeCalls = fetchMock.mock.calls.filter(([url, init]) => url === "/api/events/evt-dnd-1" && init?.method === "PUT");
    const resizeBody = JSON.parse(String(resizeCalls[1][1]?.body));
    expect(new Date(resizeBody.end_at).getHours()).toBe(13);
    expect(new Date(resizeBody.end_at).getMinutes()).toBe(30);
  });

  it("supports inviting Household Members, updating RSVPs, and respecting show_declined_events", async () => {
    const today = new Date();
    const start1 = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 10, 0, 0, 0).toISOString();
    const end1 = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 11, 0, 0, 0).toISOString();
    const start2 = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 14, 0, 0, 0).toISOString();
    const end2 = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 15, 0, 0, 0).toISOString();

    let appearance = {
      member_id: alice.id,
      theme: "chrono-editorial",
      accent_color: "",
      density: "comfortable",
      clock_format: "12h",
      week_start_day: "sunday",
      working_hours_start: "09:00",
      working_hours_end: "17:00",
      dim_weekends: true,
      show_declined_events: true,
    };

    const events: Array<Record<string, unknown>> = [
      {
        id: "evt-own",
        calendar_id: "cal-1",
        owner_id: alice.id,
        owner_name: "alice",
        title: "Private Planning",
        description: "",
        start_at: start1,
        end_at: end1,
        all_day: false,
        timezone: "UTC",
        visibility: "private",
        rrule: "",
        rsvps: [],
        created_at: start1,
        updated_at: start1,
      },
      {
        id: "evt-inv",
        calendar_id: "cal-bob",
        owner_id: bob.id,
        owner_name: "bob",
        title: "Bob's Invite",
        description: "Come over",
        start_at: start2,
        end_at: end2,
        all_day: false,
        timezone: "UTC",
        visibility: "private",
        rrule: "",
        rsvp_status: "pending",
        rsvps: [{ event_id: "evt-inv", member_id: alice.id, member_name: "alice", status: "pending", invited_by: bob.id }],
        created_at: start2,
        updated_at: start2,
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/me") return new Response(JSON.stringify({ member: alice }), { status: 200 });
      if (url === "/api/members") return new Response(JSON.stringify({ members: [alice, bob] }), { status: 200 });
      if (url === "/api/appearance" && method === "GET") return new Response(JSON.stringify({ appearance }), { status: 200 });
      if (url === "/api/appearance" && method === "PUT") {
        appearance = { ...appearance, ...JSON.parse(String(init?.body ?? "{}")) };
        return new Response(JSON.stringify({ appearance }), { status: 200 });
      }
      if (url === "/api/calendars" && method === "GET") {
        return new Response(
          JSON.stringify({
            calendars: [
              { id: "cal-1", owner_id: alice.id, owner_name: "alice", name: "Personal", color: "#1d4ed8", visibility: "private", sort_order: 0, is_visible: true },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/events?") && method === "GET") {
        return new Response(JSON.stringify({ events }), { status: 200 });
      }
      if (url === "/api/events/evt-own/rsvps" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { member_ids: string[] };
        const rsvps = body.member_ids.map((id) => ({
          event_id: "evt-own",
          member_id: id,
          member_name: id === bob.id ? "bob" : "alice",
          status: "pending",
          invited_by: alice.id,
        }));
        events[0] = { ...events[0], rsvps };
        return new Response(JSON.stringify({ rsvps }), { status: 200 });
      }
      if (url === "/api/events/evt-inv/rsvp" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { status: string };
        events[1] = {
          ...events[1],
          rsvp_status: body.status,
          rsvps: [{ event_id: "evt-inv", member_id: alice.id, member_name: "alice", status: body.status, invited_by: bob.id }],
        };
        return new Response(JSON.stringify({ rsvp: { event_id: "evt-inv", member_id: alice.id, status: body.status } }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("Private Planning")).toBeInTheDocument();
    expect(screen.getByText("Bob's Invite")).toBeInTheDocument();

    // 1. Open Alice's private event and invite Bob.
    await user.click(screen.getByText("Private Planning"));
    await user.click(await screen.findByRole("checkbox", { name: "Invite bob" }));

    await waitFor(() => {
      const inviteCall = fetchMock.mock.calls.find(([url, init]) => url === "/api/events/evt-own/rsvps" && init?.method === "POST");
      expect(inviteCall).toBeDefined();
    });
    expect(await screen.findByText("Pending")).toBeInTheDocument();

    // Close inspector and open Bob's Invite to RSVP Declined.
    await user.click(screen.getAllByRole("button", { name: "Close" })[0]);
    await user.click(screen.getByText("Bob's Invite"));
    await user.click(await screen.findByRole("button", { name: "Declined" }));

    await waitFor(() => {
      const rsvpCall = fetchMock.mock.calls.find(([url, init]) => url === "/api/events/evt-inv/rsvp" && init?.method === "PUT");
      expect(rsvpCall).toBeDefined();
    });
    await user.click(screen.getAllByRole("button", { name: "Close" })[0]);

    // Declined event is still shown while show_declined_events is true.
    expect(screen.getByText("Bob's Invite")).toBeInTheDocument();

    // Turn off show_declined_events in Appearance Studio -> Bob's Invite disappears.
    await user.click(screen.getByRole("button", { name: "Appearance" }));
    await user.click(await screen.findByLabelText("Show declined events"));

    await waitFor(() => {
      expect(screen.queryByText("Bob's Invite")).not.toBeInTheDocument();
    });
  });

  it("toggles anonymized Household Free/Busy availability overlay on time-grid views", async () => {
    const today = new Date();
    const busyStart = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 13, 0, 0, 0).toISOString();
    const busyEnd = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 14, 30, 0, 0).toISOString();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/me") return new Response(JSON.stringify({ member: alice }), { status: 200 });
      if (url === "/api/members") return new Response(JSON.stringify({ members: [alice, bob] }), { status: 200 });
      if (url === "/api/calendars" && method === "GET") {
        return new Response(
          JSON.stringify({
            calendars: [
              { id: "cal-1", owner_id: alice.id, owner_name: "alice", name: "Personal", color: "#1d4ed8", visibility: "private", sort_order: 0, is_visible: true },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/events?") && method === "GET") {
        return new Response(JSON.stringify({ events: [] }), { status: 200 });
      }
      if (url.startsWith("/api/availability?") && method === "GET") {
        return new Response(
          JSON.stringify({
            busy: [
              {
                member_id: bob.id,
                member_name: "bob",
                start_at: busyStart,
                end_at: busyEnd,
                all_day: false,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("Ollin Calendar")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Day" }));

    // Toggle availability overlay on in the sidebar.
    await user.click(await screen.findByLabelText("Availability overlay"));

    expect(await screen.findByText("Busy · bob")).toBeInTheDocument();
    expect(screen.getByTestId("busy-block")).toBeInTheDocument();

    // Toggle availability overlay off -> busy block disappears.
    await user.click(screen.getByLabelText("Availability overlay"));
    await waitFor(() => {
      expect(screen.queryByTestId("busy-block")).not.toBeInTheDocument();
    });
  });

  it("supports custom RFC 5545 RRULE builder and recurring edit/delete scope prompt", async () => {
    const today = new Date();
    const startISO = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 9, 0, 0, 0).toISOString();
    const endISO = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 10, 0, 0, 0).toISOString();

    const events: Array<Record<string, unknown>> = [
      {
        id: "evt-rec-1",
        calendar_id: "cal-1",
        owner_id: alice.id,
        owner_name: "alice",
        title: "Team Standup",
        description: "",
        start_at: startISO,
        end_at: endISO,
        occurrence_at: startISO,
        series_start_at: startISO,
        series_end_at: endISO,
        all_day: false,
        timezone: "UTC",
        visibility: "private",
        rrule: "FREQ=WEEKLY",
        created_at: startISO,
        updated_at: startISO,
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/me") {
        return new Response(JSON.stringify({ member: alice }), { status: 200 });
      }
      if (url === "/api/members") {
        return new Response(JSON.stringify({ members: [alice] }), { status: 200 });
      }
      if (url === "/api/appearance") {
        return new Response(JSON.stringify({ profile: {} }), { status: 200 });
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
        const created = { id: "evt-rec-2", owner_id: alice.id, ...body, created_at: startISO, updated_at: startISO };
        events.push(created);
        return new Response(JSON.stringify({ event: created }), { status: 201 });
      }
      if (url === "/api/events/evt-rec-1" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        events[0] = { ...events[0], ...body };
        return new Response(JSON.stringify({ event: events[0] }), { status: 200 });
      }
      if (url.startsWith("/api/events/evt-rec-1") && method === "DELETE") {
        events.splice(0, 1);
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("Team Standup")).toBeInTheDocument();

    // 1. Create a custom RRULE event: Weekly, every 2 weeks, MO + WE, 4 occurrences.
    await user.click(screen.getByRole("button", { name: "+ New Event" }));
    await user.type(screen.getByLabelText("Title"), "Biweekly Sync");
    await user.selectOptions(screen.getByLabelText("Recurrence"), "WEEKLY");

    const intervalInput = screen.getByLabelText("Repeat every");
    fireEvent.change(intervalInput, { target: { value: "2" } });

    await user.click(screen.getByRole("button", { name: "MO" }));
    await user.click(screen.getByRole("button", { name: "WE" }));
    await user.selectOptions(screen.getByLabelText("Ends"), "count");
    const countInput = screen.getByLabelText("Occurrences");
    fireEvent.change(countInput, { target: { value: "4" } });

    await user.click(screen.getByRole("button", { name: "Create Event" }));

    await waitFor(() => {
      expect(screen.getByText("Biweekly Sync")).toBeInTheDocument();
    });
    const postCall = fetchMock.mock.calls.find(([url, init]) => url === "/api/events" && init?.method === "POST");
    const postBody = JSON.parse(String(postCall?.[1]?.body));
    expect(postBody.rrule).toBe("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4");

    // 2. Edit recurring occurrence -> prompts for scope -> choose "This event".
    await user.click(screen.getByText("Team Standup"));
    const titleInput = await screen.findByLabelText("Title");
    await user.clear(titleInput);
    await user.type(titleInput, "One-off Standup");
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(await screen.findByText("Edit recurring event")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "This event" }));

    await waitFor(() => {
      expect(screen.getByText("One-off Standup")).toBeInTheDocument();
    });
    const putCall = fetchMock.mock.calls.find(([url, init]) => url === "/api/events/evt-rec-1" && init?.method === "PUT");
    const putBody = JSON.parse(String(putCall?.[1]?.body));
    expect(putBody.scope).toBe("this_event");
    expect(putBody.occurrence_at).toBe(startISO);

    // 3. Delete recurring occurrence -> prompts for scope -> choose "This and following".
    await user.click(screen.getByText("One-off Standup"));
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Delete recurring event")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "This and following" }));

    await waitFor(() => {
      const delCall = fetchMock.mock.calls.find(
        ([url, init]) => typeof url === "string" && url.startsWith("/api/events/evt-rec-1") && init?.method === "DELETE",
      );
      expect(delCall).toBeDefined();
      expect(String(delCall?.[0])).toContain("scope=this_and_following");
      expect(String(delCall?.[0])).toContain(`occurrence_at=${encodeURIComponent(startISO)}`);
    });
  });

  it("creates, edits, prioritizes, completes, and deletes Tasks in the left-rail Tasks inbox", async () => {
    const tasks: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/me") {
        return new Response(JSON.stringify({ member: alice }), { status: 200 });
      }
      if (url === "/api/members") {
        return new Response(JSON.stringify({ members: [alice] }), { status: 200 });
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
        return new Response(JSON.stringify({ events: [] }), { status: 200 });
      }
      if (url === "/api/tasks" && method === "GET") {
        return new Response(JSON.stringify({ tasks }), { status: 200 });
      }
      if (url === "/api/tasks" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const created = {
          id: `task-${tasks.length + 1}`,
          owner_id: alice.id,
          title: body.title,
          priority: body.priority ?? "medium",
          due_date: body.due_date ?? null,
          duration_minutes: body.duration_minutes ?? 30,
          completed: false,
          completed_at: null,
          calendar_id: null,
          scheduled_start: null,
          scheduled_end: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        tasks.push(created);
        return new Response(JSON.stringify({ task: created }), { status: 201 });
      }
      if (url.startsWith("/api/tasks/") && method === "PUT") {
        const id = url.split("/").pop();
        const body = JSON.parse(String(init?.body ?? "{}"));
        const idx = tasks.findIndex((t) => t.id === id);
        if (idx === -1) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
        const updated = {
          ...tasks[idx],
          ...body,
          completed_at: body.completed ? new Date().toISOString() : body.completed === false ? null : tasks[idx].completed_at,
          updated_at: new Date().toISOString(),
        };
        tasks[idx] = updated;
        return new Response(JSON.stringify({ task: updated }), { status: 200 });
      }
      if (url.startsWith("/api/tasks/") && method === "DELETE") {
        const id = url.split("/").pop();
        const idx = tasks.findIndex((t) => t.id === id);
        if (idx !== -1) tasks.splice(idx, 1);
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("Ollin Calendar")).toBeInTheDocument();

    // Create a Task in the left-rail Tasks inbox.
    await user.click(screen.getByRole("button", { name: "+ New Task" }));
    await user.type(screen.getByLabelText("Task title"), "Review budget");
    await user.selectOptions(screen.getByLabelText("Task priority"), "high");
    await user.clear(screen.getByLabelText("Task duration"));
    await user.type(screen.getByLabelText("Task duration"), "45");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(await screen.findByText("Review budget")).toBeInTheDocument();
    expect(screen.getByText("45m")).toBeInTheDocument();

    // Edit the Task title and priority.
    await user.click(screen.getByRole("button", { name: "Edit Review budget" }));
    const editTitle = screen.getByLabelText("Task title");
    await user.clear(editTitle);
    await user.type(editTitle, "Finalize Q4 budget");
    await user.selectOptions(screen.getByLabelText("Task priority"), "low");
    await user.click(screen.getByRole("button", { name: "Save Task" }));

    expect(await screen.findByText("Finalize Q4 budget")).toBeInTheDocument();

    // Complete the Task from the rail.
    const checkbox = screen.getByRole("checkbox", { name: "Complete Finalize Q4 budget" });
    await user.click(checkbox);
    await waitFor(() => {
      expect(checkbox).toBeChecked();
    });

    // Delete the Task from the rail.
    await user.click(screen.getByRole("button", { name: "Delete Finalize Q4 budget" }));
    await waitFor(() => {
      expect(screen.queryByText("Finalize Q4 budget")).not.toBeInTheDocument();
    });
  });

  it("drags a Task from the rail onto the time grid to schedule a Time Block, drags/resizes it, and syncs completion", async () => {
    const tasks: Array<Record<string, unknown>> = [
      {
        id: "task-1",
        owner_id: alice.id,
        title: "Write release notes",
        priority: "high",
        due_date: null,
        duration_minutes: 45,
        completed: false,
        completed_at: null,
        calendar_id: null,
        scheduled_start: null,
        scheduled_end: null,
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
        return new Response(JSON.stringify({ members: [alice] }), { status: 200 });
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
        return new Response(JSON.stringify({ events: [] }), { status: 200 });
      }
      if (url === "/api/tasks" && method === "GET") {
        return new Response(JSON.stringify({ tasks }), { status: 200 });
      }
      if (url.startsWith("/api/tasks/") && method === "PUT") {
        const id = url.split("/").pop();
        const body = JSON.parse(String(init?.body ?? "{}"));
        const idx = tasks.findIndex((t) => t.id === id);
        if (idx === -1) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
        const updated = {
          ...tasks[idx],
          ...body,
          calendar_color: body.calendar_id ? "#1d4ed8" : tasks[idx].calendar_color,
          completed_at: body.completed ? new Date().toISOString() : body.completed === false ? null : tasks[idx].completed_at,
          updated_at: new Date().toISOString(),
        };
        tasks[idx] = updated;
        return new Response(JSON.stringify({ task: updated }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("Write release notes")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Day" }));

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const dayCol = document.querySelector(`[data-day-column="${todayKey}"]`) as HTMLElement;
    expect(dayCol).not.toBeNull();

    const taskItem = document.querySelector('[data-task-id="task-1"]') as HTMLElement;
    expect(taskItem).not.toBeNull();

    // 1. Drag task from rail onto the time grid at 10:00 AM (480px).
    fireEvent.dragStart(taskItem);
    fireEvent.dragOver(dayCol, { clientX: 100, clientY: 480 });
    fireEvent.drop(dayCol, { clientX: 100, clientY: 480 });

    const timeBlock = await waitFor(() => {
      const el = document.querySelector('[data-time-block-id="task-1"]') as HTMLElement;
      expect(el).not.toBeNull();
      return el;
    });
    expect(screen.getByText("Scheduled")).toBeInTheDocument();

    const schedPut = fetchMock.mock.calls.find(([url, init]) => url === "/api/tasks/task-1" && init?.method === "PUT");
    expect(schedPut).toBeDefined();
    const schedBody = JSON.parse(String(schedPut?.[1]?.body));
    const schedDuration = (new Date(schedBody.scheduled_end).getTime() - new Date(schedBody.scheduled_start).getTime()) / 60_000;
    expect(schedDuration).toBe(45);

    // 2. Resize the Time Block on the grid (+30m -> 75m total).
    const resizeHandle = screen.getByTestId("resize-task-handle-task-1");
    fireEvent.mouseDown(resizeHandle, { button: 0, clientX: 100, clientY: 516 });
    fireEvent.mouseMove(window, { clientX: 100, clientY: 540 });
    fireEvent.mouseUp(window);

    await waitFor(() => {
      const putCalls = fetchMock.mock.calls.filter(([url, init]) => url === "/api/tasks/task-1" && init?.method === "PUT");
      expect(putCalls.length).toBeGreaterThanOrEqual(2);
    });

    // 3. Move the Time Block on the grid.
    fireEvent.mouseDown(timeBlock, { button: 0, clientX: 100, clientY: 490 });
    fireEvent.mouseMove(window, { clientX: 100, clientY: 586 });
    fireEvent.mouseUp(window);

    await waitFor(() => {
      const putCalls = fetchMock.mock.calls.filter(([url, init]) => url === "/api/tasks/task-1" && init?.method === "PUT");
      expect(putCalls.length).toBeGreaterThanOrEqual(3);
    });

    // 4. Complete the Task from the Time Block on the grid -> rail checkbox syncs immediately.
    const gridCheckbox = screen.getByRole("checkbox", { name: "Complete time block Write release notes" });
    const railCheckbox = screen.getByRole("checkbox", { name: "Complete Write release notes" });
    expect(gridCheckbox).not.toBeChecked();
    expect(railCheckbox).not.toBeChecked();

    await user.click(gridCheckbox);
    await waitFor(() => {
      expect(gridCheckbox).toBeChecked();
      expect(railCheckbox).toBeChecked();
    });

    // 5. Uncomplete from the rail -> Time Block checkbox syncs immediately.
    await user.click(railCheckbox);
    await waitFor(() => {
      expect(gridCheckbox).not.toBeChecked();
      expect(railCheckbox).not.toBeChecked();
    });
  });

  it("exposes .ics Import (with target Calendar picker) and .ics Export in the top command bar and Cmd+K palette", async () => {
    const today = new Date();
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, "0");
    const d = String(today.getDate()).padStart(2, "0");
    const importedEventStart = `${y}-${m}-${d}T15:00:00Z`;
    const importedEventEnd = `${y}-${m}-${d}T16:00:00Z`;

    let imported = false;
    const exportUrls: string[] = [];

    const createObjectURLMock = vi.fn(() => "blob:http://localhost/ics-export");
    const revokeObjectURLMock = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: createObjectURLMock,
      revokeObjectURL: revokeObjectURLMock,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/me") return new Response(JSON.stringify({ member: alice }), { status: 200 });
      if (url === "/api/members") return new Response(JSON.stringify({ members: [alice] }), { status: 200 });
      if (url === "/api/appearance") {
        return new Response(
          JSON.stringify({
            appearance: {
              theme: "editorial-light",
              accent_color: "#2563eb",
              density: "comfortable",
              week_start_day: "sunday",
              clock_format: "12h",
              working_hours_start: "09:00",
              working_hours_end: "17:00",
              show_declined_events: true,
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/calendars" && method === "GET") {
        return new Response(
          JSON.stringify({
            calendars: [
              { id: "cal-personal", owner_id: alice.id, owner_name: "alice", name: "Personal", color: "#1d4ed8", visibility: "private", sort_order: 0, is_visible: true },
              { id: "cal-work", owner_id: alice.id, owner_name: "alice", name: "Work", color: "#0f766e", visibility: "private", sort_order: 1, is_visible: true },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/tasks" && method === "GET") {
        return new Response(JSON.stringify({ tasks: [] }), { status: 200 });
      }
      if (url.startsWith("/api/events?") && method === "GET") {
        return new Response(
          JSON.stringify({
            events: imported
              ? [
                  {
                    id: "evt-ics-1",
                    calendar_id: "cal-work",
                    calendar_name: "Work",
                    calendar_color: "#0f766e",
                    owner_id: alice.id,
                    title: "Imported Design Review",
                    description: "",
                    location: "Studio A",
                    meeting_url: "",
                    color: "",
                    start_at: importedEventStart,
                    end_at: importedEventEnd,
                    all_day: false,
                    timezone: "UTC",
                    visibility: "private",
                    visibility_override: null,
                    rrule: "",
                  },
                ]
              : [],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/ics/import" && method === "POST") {
        const form = init?.body as FormData;
        expect(form.get("calendar_id")).toBe("cal-work");
        const uploaded = form.get("file") as File;
        expect(uploaded.name).toBe("schedule.ics");
        imported = true;
        return new Response(JSON.stringify({ calendar_id: "cal-work", imported_events: 1, imported_exceptions: 0 }), { status: 201 });
      }
      if (url.startsWith("/api/ics/export") && method === "GET") {
        exportUrls.push(url);
        return new Response("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n", {
          status: 200,
          headers: { "Content-Type": "text/calendar; charset=utf-8" },
        });
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("Ollin Calendar")).toBeInTheDocument();

    // 1. Open .ics Import from the top command bar, pick target Calendar, and upload .ics file.
    await user.click(screen.getByRole("button", { name: "Import .ics" }));
    const targetSelect = await screen.findByLabelText("Target calendar");
    await user.selectOptions(targetSelect, "cal-work");

    const fileInput = screen.getByLabelText("Select .ics file") as HTMLInputElement;
    const icsFile = new File(["BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"], "schedule.ics", { type: "text/calendar" });
    await user.upload(fileInput, icsFile);

    const importDialog = screen.getByRole("dialog", { name: "Import .ics file" });
    await user.click(within(importDialog).getByRole("button", { name: "Import .ics" }));
    expect(await screen.findByText("Imported Design Review")).toBeInTheDocument();

    // 2. Open Cmd+K Command Palette and trigger Export .ics.
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const paletteSearch = await screen.findByLabelText("Command palette search");
    await user.type(paletteSearch, "Export");
    await user.click(screen.getByRole("button", { name: /Export \.ics file/i }));

    const exportSelect = await screen.findByLabelText("Export calendar");
    await user.selectOptions(exportSelect, "cal-work");
    await user.click(screen.getByRole("button", { name: "Download .ics" }));

    await waitFor(() => {
      expect(exportUrls).toContain("/api/ics/export?calendar_id=cal-work");
    });
  });

  it("renders live NLP preview chips in Quick-Add and creates Events and Tasks on submit", async () => {
    const createdEvents: Record<string, unknown>[] = [];
    const createdTasks: Record<string, unknown>[] = [];
    const eventsStore: Record<string, unknown>[] = [];
    const tasksStore: Record<string, unknown>[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/me") return new Response(JSON.stringify({ member: alice }), { status: 200 });
      if (url === "/api/members") return new Response(JSON.stringify({ members: [alice] }), { status: 200 });
      if (url === "/api/appearance") {
        return new Response(
          JSON.stringify({
            appearance: {
              member_id: alice.id,
              theme: "chrono-editorial",
              accent_color: "",
              density: "comfortable",
              clock_format: "12h",
              week_start_day: "sunday",
              working_hours_start: "09:00",
              working_hours_end: "17:00",
              dim_weekends: true,
              show_declined_events: true,
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/calendars" && method === "GET") {
        return new Response(
          JSON.stringify({
            calendars: [
              { id: "cal-personal", owner_id: alice.id, owner_name: "alice", name: "Personal", color: "#1d4ed8", visibility: "private", sort_order: 0, is_visible: true },
              { id: "cal-work", owner_id: alice.id, owner_name: "alice", name: "Work", color: "#0f766e", visibility: "private", sort_order: 1, is_visible: true },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/tasks" && method === "GET") {
        return new Response(JSON.stringify({ tasks: tasksStore }), { status: 200 });
      }
      if (url === "/api/tasks" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        createdTasks.push(body);
        const newTask = {
          id: `task-${tasksStore.length + 1}`,
          owner_id: alice.id,
          title: body.title,
          priority: body.priority ?? "medium",
          due_date: body.due_date ?? null,
          duration_minutes: body.duration_minutes ?? 30,
          completed: false,
          completed_at: null,
          calendar_id: null,
          scheduled_start: null,
          scheduled_end: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        tasksStore.unshift(newTask);
        return new Response(JSON.stringify({ task: newTask }), { status: 201 });
      }
      if (url.startsWith("/api/events?") && method === "GET") {
        return new Response(JSON.stringify({ events: eventsStore }), { status: 200 });
      }
      if (url === "/api/events" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        createdEvents.push(body);
        const newEvent = {
          id: `evt-${eventsStore.length + 1}`,
          calendar_id: body.calendar_id,
          calendar_name: "Work",
          calendar_color: "#0f766e",
          owner_id: alice.id,
          title: body.title,
          description: body.description ?? "",
          location: body.location ?? "",
          meeting_url: "",
          color: "",
          start_at: body.start_at,
          end_at: body.end_at,
          all_day: body.all_day ?? false,
          timezone: "UTC",
          visibility: "private",
          rrule: body.rrule ?? "",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        eventsStore.push(newEvent);
        return new Response(JSON.stringify({ event: newEvent }), { status: 201 });
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByText("Ollin Calendar")).toBeInTheDocument();

    const quickAddInput = screen.getByLabelText("Quick add event or task");
    await user.type(quickAddInput, "Team sync today at 2pm for 30m #Work @Zoom");

    const preview = screen.getByLabelText("Quick add preview");
    expect(within(preview).getByText("Title: Team sync")).toBeInTheDocument();
    expect(within(preview).getByText("#Work")).toBeInTheDocument();
    expect(within(preview).getByText("@Zoom")).toBeInTheDocument();
    expect(within(preview).getByText("30m")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add Event" }));
    await waitFor(() => {
      expect(createdEvents).toHaveLength(1);
    });
    expect(createdEvents[0]).toMatchObject({
      title: "Team sync",
      calendar_id: "cal-work",
      location: "Zoom",
      all_day: false,
    });
    expect(await screen.findByText("Team sync")).toBeInTheDocument();

    await user.type(quickAddInput, "todo: Buy milk tomorrow for 15m");
    const taskPreview = screen.getByLabelText("Quick add preview");
    expect(within(taskPreview).getByText("Task")).toBeInTheDocument();
    expect(within(taskPreview).getByText("Title: Buy milk")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add Task" }));

    await waitFor(() => {
      expect(createdTasks).toHaveLength(1);
    });
    expect(createdTasks[0]).toMatchObject({
      title: "Buy milk",
      duration_minutes: 15,
    });
    expect(await screen.findByText("Buy milk")).toBeInTheDocument();
  });

  it("supports Cmd+K / Ctrl+K Command Palette for jumping to dates, switching views, toggling calendars, switching themes, and focusing Quick-Add", async () => {
    const today = new Date();
    const todayISO = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const appearanceUpdates: Record<string, unknown>[] = [];
    let currentTheme = "chrono-editorial";

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/me") return new Response(JSON.stringify({ member: alice }), { status: 200 });
      if (url === "/api/members") return new Response(JSON.stringify({ members: [alice] }), { status: 200 });
      if (url === "/api/appearance" && method === "GET") {
        return new Response(
          JSON.stringify({
            appearance: {
              member_id: alice.id,
              theme: currentTheme,
              accent_color: "",
              density: "comfortable",
              clock_format: "12h",
              week_start_day: "sunday",
              working_hours_start: "09:00",
              working_hours_end: "17:00",
              dim_weekends: true,
              show_declined_events: true,
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/appearance" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        appearanceUpdates.push(body);
        currentTheme = String(body.theme ?? currentTheme);
        return new Response(
          JSON.stringify({
            appearance: {
              member_id: alice.id,
              theme: currentTheme,
              accent_color: "",
              density: "comfortable",
              clock_format: "12h",
              week_start_day: "sunday",
              working_hours_start: "09:00",
              working_hours_end: "17:00",
              dim_weekends: true,
              show_declined_events: true,
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/calendars" && method === "GET") {
        return new Response(
          JSON.stringify({
            calendars: [
              { id: "cal-work", owner_id: alice.id, owner_name: "alice", name: "Work", color: "#0f766e", visibility: "private", sort_order: 0, is_visible: true },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/calendars/") && method === "PUT") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === "/api/tasks" && method === "GET") {
        return new Response(JSON.stringify({ tasks: [] }), { status: 200 });
      }
      if (url.startsWith("/api/events?") && method === "GET") {
        return new Response(
          JSON.stringify({
            events: [
              {
                id: "evt-work-1",
                calendar_id: "cal-work",
                calendar_name: "Work",
                calendar_color: "#0f766e",
                owner_id: alice.id,
                title: "Work Standup",
                description: "",
                start_at: `${todayISO}T15:00:00Z`,
                end_at: `${todayISO}T16:00:00Z`,
                all_day: false,
                timezone: "UTC",
                visibility: "private",
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByText("Work Standup")).toBeInTheDocument();

    // 1. Ctrl+K opens Command Palette -> switch to Day view
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    let search = await screen.findByLabelText("Command palette search");
    await user.type(search, "Day view");
    await user.click(screen.getByRole("button", { name: /Switch to Day view/i }));
    expect(screen.getByLabelText("Secondary timezone")).toBeInTheDocument();

    // 2. Cmd+K -> jump to explicit date 2026-12-25
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    search = await screen.findByLabelText("Command palette search");
    await user.type(search, "2026-12-25");
    await user.click(screen.getByRole("button", { name: /Jump to .*2026-12-25/i }));
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/December 25, 2026/);
    });

    // 3. Cmd+K -> Go to Today, then Hide Work calendar
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    search = await screen.findByLabelText("Command palette search");
    await user.type(search, "Go to Today");
    await user.click(screen.getByRole("button", { name: /Go to Today/i }));
    expect(await screen.findByText("Work Standup")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    search = await screen.findByLabelText("Command palette search");
    await user.type(search, "Hide calendar: Work");
    await user.click(screen.getByRole("button", { name: /Hide calendar: Work/i }));
    await waitFor(() => {
      expect(screen.queryByText("Work Standup")).not.toBeInTheDocument();
    });

    // 4. Cmd+K -> Switch theme to Midnight Obsidian
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    search = await screen.findByLabelText("Command palette search");
    await user.type(search, "Midnight Obsidian");
    await user.click(screen.getByRole("button", { name: /Theme: Midnight Obsidian/i }));
    await waitFor(() => {
      expect(appearanceUpdates.some((u) => u.theme === "midnight-obsidian")).toBe(true);
    });

    // 5. Cmd+K -> Invoke Quick Add (focuses Quick-Add input)
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    search = await screen.findByLabelText("Command palette search");
    await user.type(search, "Quick Add");
    await user.click(screen.getByRole("button", { name: /Quick Add Event or Task/i }));
    await waitFor(() => {
      expect(screen.getByLabelText("Quick add event or task")).toHaveFocus();
    });
  });
});
