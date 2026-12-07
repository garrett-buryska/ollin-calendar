import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppearanceProfile,
  CURATED_THEMES,
  DEFAULT_APPEARANCE_PROFILE,
  WeekStartDay,
  rotateWeekdays,
  weekStartOffset,
} from "../types/appearance";
import {
  BusyBlock,
  Calendar,
  CalendarEvent,
  CalendarInput,
  CalendarMember,
  CalendarMode,
  CalendarTask,
  EventRSVP,
  EventVisibility,
  RSVPStatus,
  RecurrenceScope,
  TaskInput,
  VISIBILITY_BADGES,
  fetchJSON,
} from "../types/calendar";
import { pad2, toLocalDateInput } from "../utils/date";
import { AgendaView } from "./AgendaView";
import { CalendarSidebar } from "./CalendarSidebar";
import { CommandPalette, CommandPaletteItem } from "./CommandPalette";
import { EventInspector } from "./EventInspector";
import { IcsModalMode, IcsTransferModal } from "./IcsTransferModal";
import { QuickAddBar } from "./QuickAddBar";
import { TimeGridView } from "./TimeGridView";
import { YearView } from "./YearView";
import { ParsedQuickAdd, parseQuickAdd } from "../utils/quickAddParser";

export type { Calendar, CalendarEvent, CalendarMember, CalendarMode, EventVisibility, RecurrenceScope };

interface CalendarViewProps {
  currentMember: CalendarMember;
  members?: CalendarMember[];
  initialDate?: Date;
  sidebarOpen?: boolean;
  appearance?: AppearanceProfile;
  onChangeAppearance?: (patch: Partial<AppearanceProfile>) => void | Promise<void>;
}

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function dateKey(d: Date): string {
  return toLocalDateInput(d);
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

function addDays(d: Date, days: number): Date {
  const next = new Date(d);
  next.setDate(next.getDate() + days);
  return next;
}

const VIEW_MODES: { id: CalendarMode; label: string; shortcut: string }[] = [
  { id: "day", label: "Day", shortcut: "1" },
  { id: "3day", label: "3-Day", shortcut: "2" },
  { id: "work_week", label: "Work Week", shortcut: "3" },
  { id: "week", label: "Week", shortcut: "4" },
  { id: "month", label: "Month", shortcut: "5" },
  { id: "agenda", label: "Agenda", shortcut: "6" },
  { id: "year", label: "Year", shortcut: "7" },
];

function getVisibleRange(
  anchor: Date,
  mode: CalendarMode,
  weekStartDay: WeekStartDay = "sunday",
): { start: Date; end: Date; days: Date[] } {
  if (mode === "day") {
    const start = startOfDay(anchor);
    return { start, end: endOfDay(start), days: [start] };
  }
  if (mode === "3day") {
    const start = startOfDay(anchor);
    const days = Array.from({ length: 3 }, (_, i) => addDays(start, i));
    return { start, end: endOfDay(days[2]), days };
  }
  if (mode === "work_week") {
    const base = startOfDay(anchor);
    const mondayOffset = (base.getDay() + 6) % 7;
    const start = addDays(base, -mondayOffset);
    const days = Array.from({ length: 5 }, (_, i) => addDays(start, i));
    return { start, end: endOfDay(days[4]), days };
  }
  if (mode === "week") {
    const base = startOfDay(anchor);
    const start = addDays(base, -weekStartOffset(base, weekStartDay));
    const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    return { start, end: endOfDay(days[6]), days };
  }
  if (mode === "agenda") {
    const start = startOfDay(anchor);
    const days = Array.from({ length: 30 }, (_, i) => addDays(start, i));
    return { start, end: endOfDay(days[29]), days };
  }
  if (mode === "year") {
    const start = new Date(anchor.getFullYear(), 0, 1, 0, 0, 0, 0);
    const end = new Date(anchor.getFullYear(), 11, 31, 23, 59, 59, 999);
    const days: Date[] = [];
    for (let d = new Date(start); d <= end; d = addDays(d, 1)) {
      days.push(new Date(d));
    }
    return { start, end, days };
  }

  const firstOfMonth = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const start = addDays(firstOfMonth, -weekStartOffset(firstOfMonth, weekStartDay));
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  return { start, end: endOfDay(days[41]), days };
}

function eventSpansDay(ev: CalendarEvent, day: Date): boolean {
  const evStart = new Date(ev.start_at);
  const evEnd = new Date(ev.end_at);
  if (ev.all_day) {
    const dayUTC = `${day.getFullYear()}-${pad2(day.getMonth() + 1)}-${pad2(day.getDate())}`;
    const startUTC = evStart.toISOString().slice(0, 10);
    const endUTC = evEnd.toISOString().slice(0, 10);
    return dayUTC >= startUTC && dayUTC <= endUTC;
  }
  return evStart <= endOfDay(day) && evEnd >= startOfDay(day);
}

export function CalendarView({
  currentMember,
  members = [],
  initialDate,
  sidebarOpen = true,
  appearance = DEFAULT_APPEARANCE_PROFILE,
  onChangeAppearance,
}: CalendarViewProps) {
  const [mode, setMode] = useState<CalendarMode>("month");
  const [anchorDate, setAnchorDate] = useState<Date>(() => initialDate ?? new Date());
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [hiddenCalendarIds, setHiddenCalendarIds] = useState<Set<string>>(() => new Set());
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [tasks, setTasks] = useState<CalendarTask[]>([]);
  const [draggingTask, setDraggingTask] = useState<CalendarTask | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null);
  const [inspectorDate, setInspectorDate] = useState<Date>(() => initialDate ?? new Date());
  const [inspectorRange, setInspectorRange] = useState<{ start: Date; end: Date } | null>(null);
  const [availabilityOverlayOn, setAvailabilityOverlayOn] = useState(false);
  const [selectedAvailabilityMemberIds, setSelectedAvailabilityMemberIds] = useState<Set<string>>(() => new Set());
  const [busyBlocks, setBusyBlocks] = useState<BusyBlock[]>([]);
  const [icsModalMode, setIcsModalMode] = useState<IcsModalMode>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const quickAddInputRef = useRef<HTMLInputElement | null>(null);
  const [secondaryTimezone, setSecondaryTimezone] = useState<string>(() => {
    try {
      return window.localStorage.getItem("ollin-calendar-secondary-tz") ?? "";
    } catch {
      return "";
    }
  });

  const range = useMemo(
    () => getVisibleRange(anchorDate, mode, appearance.week_start_day),
    [anchorDate, mode, appearance.week_start_day],
  );
  const weekdayHeaders = useMemo(
    () => rotateWeekdays(WEEKDAY_NAMES, appearance.week_start_day),
    [appearance.week_start_day],
  );

  const loadCalendars = useCallback(async () => {
    try {
      const data = await fetchJSON<{ calendars: Calendar[] }>("/api/calendars", undefined, "Failed to load calendars");
      const list = data.calendars ?? [];
      setCalendars(list);
      setHiddenCalendarIds((prev) => {
        const next = new Set(prev);
        for (const cal of list) {
          if (cal.owner_id === currentMember.id && !cal.is_visible) {
            next.add(cal.id);
          }
        }
        return next;
      });
    } catch {
      // Non-fatal if calendars endpoint is not available
    }
  }, [currentMember.id]);

  const loadEvents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        start: range.start.toISOString(),
        end: range.end.toISOString(),
      });
      const data = await fetchJSON<{ events: CalendarEvent[] }>(`/api/events?${params.toString()}`, undefined, "Failed to load events");
      setEvents(data.events ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load events");
    } finally {
      setLoading(false);
    }
  }, [range.start, range.end]);

  const loadTasks = useCallback(async () => {
    try {
      const data = await fetchJSON<{ tasks: CalendarTask[] }>("/api/tasks", undefined, "Failed to load tasks");
      setTasks(data.tasks ?? []);
    } catch {
      // Non-fatal if tasks endpoint is not mocked in legacy tests
    }
  }, []);

  useEffect(() => {
    void loadCalendars();
  }, [loadCalendars]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  useEffect(() => {
    if (!availabilityOverlayOn || selectedAvailabilityMemberIds.size === 0) {
      setBusyBlocks([]);
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams({
      start: range.start.toISOString(),
      end: range.end.toISOString(),
      member_ids: Array.from(selectedAvailabilityMemberIds).join(","),
    });
    void fetchJSON<{ busy: BusyBlock[] }>(`/api/availability?${params.toString()}`, undefined, "Failed to load availability")
      .then((data) => {
        if (!cancelled) {
          setBusyBlocks(data.busy ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBusyBlocks([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [availabilityOverlayOn, selectedAvailabilityMemberIds, range.start, range.end]);

  function handleToggleAvailabilityOverlay() {
    setAvailabilityOverlayOn((prev) => {
      const next = !prev;
      if (next && selectedAvailabilityMemberIds.size === 0) {
        setSelectedAvailabilityMemberIds(
          new Set(members.filter((m) => m.id !== currentMember.id).map((m) => m.id)),
        );
      }
      return next;
    });
  }

  function handleToggleAvailabilityMember(memberId: string) {
    setSelectedAvailabilityMemberIds((prev) => {
      const next = new Set(prev);
      if (next.has(memberId)) {
        next.delete(memberId);
      } else {
        next.add(memberId);
      }
      return next;
    });
  }

  const visibleEvents = useMemo(
    () =>
      events.filter((ev) => {
        if (ev.calendar_id && hiddenCalendarIds.has(ev.calendar_id)) return false;
        if (!appearance.show_declined_events && ev.rsvp_status === "declined") {
          return false;
        }
        return true;
      }),
    [events, hiddenCalendarIds, appearance.show_declined_events],
  );

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const day of range.days) {
      const key = dateKey(day);
      map.set(
        key,
        visibleEvents.filter((ev) => eventSpansDay(ev, day)),
      );
    }
    return map;
  }, [range.days, visibleEvents]);

  function openCreateInspector(day?: Date, slotRange?: { start: Date; end: Date }) {
    setEditingEvent(null);
    setInspectorDate(slotRange?.start ?? day ?? anchorDate);
    setInspectorRange(slotRange ?? null);
    setInspectorOpen(true);
  }

  function openEditInspector(ev: CalendarEvent) {
    setEditingEvent(ev);
    setInspectorDate(new Date(ev.start_at));
    setInspectorRange(null);
    setInspectorOpen(true);
  }

  function handleChangeSecondaryTimezone(tz: string) {
    setSecondaryTimezone(tz);
    try {
      window.localStorage.setItem("ollin-calendar-secondary-tz", tz);
    } catch {
      // Ignore storage errors
    }
  }

  async function handleUpdateEventTime(ev: CalendarEvent, start: Date, end: Date) {
    const isRecurring = Boolean(ev.rrule);
    await fetchJSON(
      `/api/events/${ev.id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          calendar_id: ev.calendar_id,
          title: ev.title,
          description: ev.description,
          location: ev.location ?? "",
          meeting_url: ev.meeting_url ?? "",
          color: ev.color ?? "",
          start_at: start.toISOString(),
          end_at: end.toISOString(),
          all_day: ev.all_day,
          timezone: ev.timezone || "UTC",
          visibility: ev.visibility,
          visibility_override: ev.visibility_override ?? null,
          rrule: ev.rrule ?? "",
          ...(isRecurring ? { scope: "this_event", occurrence_at: ev.occurrence_at ?? ev.start_at } : {}),
        }),
      },
      "Failed to update event time",
    );
    await loadEvents();
  }

  async function persistTaskUpdate(id: string, patch: Record<string, unknown>, fallbackError: string) {
    const data = await fetchJSON<{ task: CalendarTask }>(
      `/api/tasks/${id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      },
      fallbackError,
    );
    if (data.task) {
      setTasks((prev) => prev.map((t) => (t.id === id ? data.task : t)));
    }
  }

  async function handleCreateTask(input: TaskInput) {
    const data = await fetchJSON<{ task: CalendarTask }>(
      "/api/tasks",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      "Failed to create task",
    );
    if (data.task) {
      setTasks((prev) => [data.task, ...prev]);
    }
  }

  async function handleUpdateTask(id: string, input: TaskInput) {
    const existing = tasks.find((t) => t.id === id);
    const patch: Record<string, unknown> = { ...input };
    if (existing?.scheduled_start) {
      const nextEnd = new Date(new Date(existing.scheduled_start).getTime() + input.duration_minutes * 60_000);
      patch.scheduled_end = nextEnd.toISOString();
    }
    await persistTaskUpdate(id, patch, "Failed to update task");
  }

  async function handleToggleTaskComplete(task: CalendarTask) {
    try {
      setError(null);
      await persistTaskUpdate(task.id, { completed: !task.completed }, "Failed to update task status");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update task status");
    }
  }

  async function handleDeleteTask(id: string) {
    try {
      setError(null);
      await fetchJSON(`/api/tasks/${id}`, { method: "DELETE" }, "Failed to delete task");
      setTasks((prev) => prev.filter((t) => t.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete task");
    }
  }

  async function handleScheduleTask(taskId: string, start: Date, end: Date) {
    const existing = tasks.find((t) => t.id === taskId);
    const ownCal =
      calendars.find((c) => c.owner_id === currentMember.id && !hiddenCalendarIds.has(c.id)) ??
      calendars.find((c) => c.owner_id === currentMember.id);
    const calendarId = existing?.calendar_id ?? ownCal?.id ?? null;
    try {
      setError(null);
      await persistTaskUpdate(
        taskId,
        {
          calendar_id: calendarId,
          scheduled_start: start.toISOString(),
          scheduled_end: end.toISOString(),
        },
        "Failed to schedule task",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to schedule task");
    }
  }

  async function handleUpdateTaskTime(task: CalendarTask, start: Date, end: Date) {
    const durationMinutes = Math.max(1, Math.min(1440, Math.round((end.getTime() - start.getTime()) / 60_000)));
    try {
      setError(null);
      await persistTaskUpdate(
        task.id,
        {
          scheduled_start: start.toISOString(),
          scheduled_end: end.toISOString(),
          duration_minutes: durationMinutes,
        },
        "Failed to update time block",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update time block");
    }
  }

  async function handleUnscheduleTask(task: CalendarTask) {
    try {
      setError(null);
      await persistTaskUpdate(
        task.id,
        {
          calendar_id: null,
          scheduled_start: null,
          scheduled_end: null,
        },
        "Failed to unschedule task",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to unschedule task");
    }
  }

  async function handleSaveEvent(payload: Record<string, unknown>, editingId: string | null) {
    const url = editingId ? `/api/events/${editingId}` : "/api/events";
    const method = editingId ? "PUT" : "POST";
    await fetchJSON(
      url,
      {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      "Failed to save event",
    );
    await loadEvents();
  }

  async function handleQuickAddEvent(parsed: ParsedQuickAdd) {
    const fallbackCal =
      calendars.find((c) => c.owner_id === currentMember.id && !hiddenCalendarIds.has(c.id)) ??
      calendars.find((c) => c.owner_id === currentMember.id) ??
      calendars[0];
    const targetCalendarId = parsed.calendarId ?? fallbackCal?.id;
    const targetCal = calendars.find((c) => c.id === targetCalendarId);

    const dateStr = parsed.date ?? toLocalDateInput(anchorDate);
    const isAllDay = parsed.startTimeMinutes === null;
    const startISO = isAllDay
      ? new Date(`${dateStr}T00:00:00Z`).toISOString()
      : (parsed.startAt ?? new Date(anchorDate)).toISOString();
    const endISO = isAllDay
      ? new Date(`${dateStr}T23:59:59Z`).toISOString()
      : (parsed.endAt ?? new Date((parsed.startAt ?? new Date(anchorDate)).getTime() + 60 * 60_000)).toISOString();

    await handleSaveEvent(
      {
        calendar_id: targetCalendarId,
        title: parsed.title,
        description: "",
        location: parsed.location ?? "",
        meeting_url: "",
        color: "",
        start_at: startISO,
        end_at: endISO,
        all_day: isAllDay,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        visibility: targetCal?.visibility ?? "private",
        visibility_override: null,
        rrule: parsed.rrule,
      },
      null,
    );
  }

  async function handleQuickAddTask(parsed: ParsedQuickAdd) {
    await handleCreateTask({
      title: parsed.title,
      priority: "medium",
      due_date: parsed.date,
      duration_minutes: parsed.durationMinutes ?? 30,
    });
  }

  async function handleDeleteEvent(id: string, scope?: RecurrenceScope, occurrenceAt?: string) {
    const params = new URLSearchParams();
    if (scope) params.set("scope", scope);
    if (occurrenceAt) params.set("occurrence_at", occurrenceAt);
    const qs = params.toString();
    const url = qs ? `/api/events/${id}?${qs}` : `/api/events/${id}`;
    await fetchJSON(url, { method: "DELETE" }, "Failed to delete event");
    await loadEvents();
  }

  async function handleInviteMember(eventId: string, memberId: string) {
    const data = await fetchJSON<{ rsvps: EventRSVP[] }>(
      `/api/events/${eventId}/rsvps`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ member_ids: [memberId] }),
      },
      "Failed to invite member",
    );
    setEditingEvent((prev) => (prev && prev.id === eventId ? { ...prev, rsvps: data.rsvps } : prev));
    await loadEvents();
  }

  async function handleUninviteMember(eventId: string, memberId: string) {
    await fetchJSON(`/api/events/${eventId}/rsvps/${memberId}`, { method: "DELETE" }, "Failed to remove invite");
    setEditingEvent((prev) =>
      prev && prev.id === eventId
        ? { ...prev, rsvps: (prev.rsvps ?? []).filter((r) => r.member_id !== memberId) }
        : prev,
    );
    await loadEvents();
  }

  async function handleUpdateRSVP(eventId: string, status: RSVPStatus) {
    await fetchJSON(
      `/api/events/${eventId}/rsvp`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      },
      "Failed to update RSVP",
    );
    setEditingEvent((prev) =>
      prev && prev.id === eventId
        ? {
            ...prev,
            rsvp_status: status,
            rsvps: (prev.rsvps ?? []).map((r) =>
              r.member_id === currentMember.id ? { ...r, status } : r,
            ),
          }
        : prev,
    );
    await loadEvents();
  }

  function handleToggleCalendar(cal: Calendar) {
    const currentlyHidden = hiddenCalendarIds.has(cal.id);
    setHiddenCalendarIds((prev) => {
      const next = new Set(prev);
      if (currentlyHidden) {
        next.delete(cal.id);
      } else {
        next.add(cal.id);
      }
      return next;
    });
    if (cal.owner_id === currentMember.id) {
      void fetchJSON(`/api/calendars/${cal.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_visible: currentlyHidden }),
      }).catch(() => {});
    }
  }

  async function handleCreateCalendar(input: CalendarInput) {
    const data = await fetchJSON<{ calendar: Calendar }>(
      "/api/calendars",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      "Failed to create calendar",
    );
    setCalendars((prev) => [...prev, data.calendar]);
  }

  async function handleUpdateCalendar(id: string, input: CalendarInput) {
    const data = await fetchJSON<{ calendar: Calendar }>(
      `/api/calendars/${id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      "Failed to update calendar",
    );
    setCalendars((prev) => prev.map((c) => (c.id === id ? data.calendar : c)));
    await loadEvents();
  }

  async function handleDeleteCalendar(id: string) {
    await fetchJSON(`/api/calendars/${id}`, { method: "DELETE" }, "Failed to delete calendar");
    setCalendars((prev) => prev.filter((c) => c.id !== id));
    await loadEvents();
  }

  async function handleReorderCalendars(calendarIds: string[]) {
    const data = await fetchJSON<{ calendars: Calendar[] }>(
      "/api/calendars/reorder",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ calendar_ids: calendarIds }),
      },
      "Failed to reorder calendars",
    );
    if (data.calendars) {
      setCalendars(data.calendars);
    }
  }

  const shiftAnchor = useCallback(
    (direction: -1 | 1) => {
      if (mode === "day") {
        setAnchorDate((d) => addDays(d, direction));
      } else if (mode === "3day") {
        setAnchorDate((d) => addDays(d, direction * 3));
      } else if (mode === "work_week" || mode === "week") {
        setAnchorDate((d) => addDays(d, direction * 7));
      } else if (mode === "agenda") {
        setAnchorDate((d) => addDays(d, direction * 14));
      } else if (mode === "year") {
        setAnchorDate((d) => new Date(d.getFullYear() + direction, d.getMonth(), 1));
      } else {
        setAnchorDate((d) => new Date(d.getFullYear(), d.getMonth() + direction, 1));
      }
    },
    [mode],
  );

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((open) => !open);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const shortcutMode = VIEW_MODES.find((v) => v.shortcut === e.key);
      if (shortcutMode) {
        e.preventDefault();
        setMode(shortcutMode.id);
        return;
      }
      if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        setAnchorDate(new Date());
      } else if (e.key === "c" || e.key === "C") {
        e.preventDefault();
        setEditingEvent(null);
        setInspectorDate(anchorDate);
        setInspectorRange(null);
        setInspectorOpen(true);
      } else if (e.key === "ArrowLeft" || e.key === "[") {
        e.preventDefault();
        shiftAnchor(-1);
      } else if (e.key === "ArrowRight" || e.key === "]") {
        e.preventDefault();
        shiftAnchor(1);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [anchorDate, shiftAnchor]);

  const commandPaletteItems = useMemo<CommandPaletteItem[]>(
    () => [
      {
        id: "quick-add",
        section: "Create",
        label: "Quick Add Event or Task…",
        keywords: "quick add nlp event task todo create",
        onSelect: () => {
          setTimeout(() => quickAddInputRef.current?.focus(), 0);
        },
      },
      {
        id: "new-event",
        section: "Event",
        label: "New Event",
        shortcut: "C",
        keywords: "create add event inspector",
        onSelect: () => openCreateInspector(),
      },
      {
        id: "go-today",
        section: "Navigate",
        label: "Go to Today",
        shortcut: "T",
        keywords: "today current date jump",
        onSelect: () => setAnchorDate(new Date()),
      },
      {
        id: "go-tomorrow",
        section: "Navigate",
        label: "Go to Tomorrow",
        keywords: "tomorrow date jump",
        onSelect: () => setAnchorDate(addDays(new Date(), 1)),
      },
      {
        id: "go-next-week",
        section: "Navigate",
        label: "Go to Next Week",
        keywords: "next week date jump",
        onSelect: () => setAnchorDate(addDays(new Date(), 7)),
      },
      ...VIEW_MODES.map((m) => ({
        id: `view-${m.id}`,
        section: "View",
        label: `Switch to ${m.label} view`,
        shortcut: m.shortcut,
        keywords: `view ${m.label}`,
        onSelect: () => setMode(m.id),
      })),
      ...calendars.map((cal) => {
        const isHidden = hiddenCalendarIds.has(cal.id);
        return {
          id: `toggle-cal-${cal.id}`,
          section: "Calendar",
          label: `${isHidden ? "Show" : "Hide"} calendar: ${cal.name}`,
          keywords: `toggle calendar show hide ${cal.name}`,
          onSelect: () => handleToggleCalendar(cal),
        };
      }),
      ...CURATED_THEMES.map((theme) => ({
        id: `theme-${theme.id}`,
        section: "Theme",
        label: `Theme: ${theme.name}`,
        keywords: `theme appearance ${theme.name} ${theme.polarity}`,
        onSelect: () => {
          void onChangeAppearance?.({ theme: theme.id });
        },
      })),
      {
        id: "ics-import",
        section: "Calendar",
        label: "Import .ics file…",
        keywords: "ics import upload icalendar",
        onSelect: () => setIcsModalMode("import"),
      },
      {
        id: "ics-export",
        section: "Calendar",
        label: "Export .ics file…",
        keywords: "ics export download icalendar",
        onSelect: () => setIcsModalMode("export"),
      },
    ],
    [openCreateInspector, calendars, hiddenCalendarIds, onChangeAppearance],
  );

  const getDynamicCommandItems = useCallback(
    (query: string): CommandPaletteItem[] => {
      const parsed = parseQuickAdd(query, { referenceDate: anchorDate });
      if (!parsed.date) return [];
      const [y, mo, d] = parsed.date.split("-").map(Number);
      const targetDate = new Date(y, mo - 1, d);
      return [
        {
          id: `jump-date-${parsed.date}`,
          section: "Date",
          label: `Jump to ${targetDate.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" })} (${parsed.date})`,
          keywords: query,
          onSelect: () => setAnchorDate(targetDate),
        },
      ];
    },
    [anchorDate],
  );

  const headerLabel = useMemo(() => {
    if (mode === "day") {
      return anchorDate.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
    }
    if (mode === "3day" || mode === "work_week" || mode === "week" || mode === "agenda") {
      const first = range.days[0];
      const last = range.days[range.days.length - 1];
      return `${first.toLocaleDateString(undefined, { month: "short", day: "numeric" })} – ${last.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
    }
    if (mode === "year") {
      return String(anchorDate.getFullYear());
    }
    return anchorDate.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  }, [anchorDate, mode, range.days]);

  return (
    <div className="flex flex-1 min-h-0">
      {sidebarOpen && (
        <CalendarSidebar
          currentMemberId={currentMember.id}
          members={members}
          anchorDate={anchorDate}
          onSelectDate={(d) => setAnchorDate(d)}
          weekStartDay={appearance.week_start_day}
          calendars={calendars}
          hiddenCalendarIds={hiddenCalendarIds}
          onToggleCalendar={handleToggleCalendar}
          onCreateCalendar={handleCreateCalendar}
          onUpdateCalendar={handleUpdateCalendar}
          onDeleteCalendar={handleDeleteCalendar}
          onReorderCalendars={handleReorderCalendars}
          availabilityOverlayOn={availabilityOverlayOn}
          selectedAvailabilityMemberIds={selectedAvailabilityMemberIds}
          onToggleAvailabilityOverlay={handleToggleAvailabilityOverlay}
          onToggleAvailabilityMember={handleToggleAvailabilityMember}
          tasks={tasks}
          onCreateTask={handleCreateTask}
          onUpdateTask={handleUpdateTask}
          onToggleTaskComplete={handleToggleTaskComplete}
          onDeleteTask={handleDeleteTask}
          onUnscheduleTask={handleUnscheduleTask}
          onStartTaskDrag={setDraggingTask}
          onEndTaskDrag={() => setDraggingTask(null)}
        />
      )}

      <main className="flex-1 min-w-0 p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => shiftAnchor(-1)}
              className="px-2.5 py-1.5 text-sm border border-[var(--border-subtle)] rounded-lg hover:bg-[var(--bg-elevated)]"
              aria-label="Previous"
            >
              ←
            </button>
            <button
              type="button"
              onClick={() => setAnchorDate(new Date())}
              className="px-3 py-1.5 text-sm border border-[var(--border-subtle)] rounded-lg hover:bg-[var(--bg-elevated)]"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => shiftAnchor(1)}
              className="px-2.5 py-1.5 text-sm border border-[var(--border-subtle)] rounded-lg hover:bg-[var(--bg-elevated)]"
              aria-label="Next"
            >
              →
            </button>
            <h2 className="ml-2 font-editorial text-lg font-semibold text-[var(--text-primary)]">{headerLabel}</h2>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] p-0.5 bg-[var(--bg-elevated)]">
              {VIEW_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  title={`${m.label} (${m.shortcut})`}
                  onClick={() => setMode(m.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md ${
                    mode === m.id ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setIcsModalMode("import")}
              className="px-2.5 py-1.5 text-xs font-medium border border-[var(--border-subtle)] rounded-lg hover:bg-[var(--bg-elevated)] text-[var(--text-primary)]"
            >
              Import .ics
            </button>
            <button
              type="button"
              onClick={() => setIcsModalMode("export")}
              className="px-2.5 py-1.5 text-xs font-medium border border-[var(--border-subtle)] rounded-lg hover:bg-[var(--bg-elevated)] text-[var(--text-primary)]"
            >
              Export .ics
            </button>
            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              aria-label="Open command palette"
              title="Command Palette (⌘K)"
              className="px-2.5 py-1.5 text-xs font-mono border border-[var(--border-subtle)] rounded-lg hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
            >
              ⌘K
            </button>
            <button
              type="button"
              onClick={() => openCreateInspector()}
              className="px-3.5 py-1.5 text-sm font-medium bg-[var(--accent)] text-white rounded-lg hover:opacity-90"
            >
              + New Event
            </button>
          </div>
        </div>

        <QuickAddBar
          calendars={calendars}
          anchorDate={anchorDate}
          inputRef={quickAddInputRef}
          onCreateEvent={handleQuickAddEvent}
          onCreateTask={handleQuickAddTask}
        />

        {error && (
          <div className="bg-rose-50 border border-rose-200 text-rose-800 text-sm rounded-lg px-4 py-3">
            {error}
          </div>
        )}

        {loading ? (
          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-8 text-center text-sm text-[var(--text-muted)]">
            Loading events…
          </div>
        ) : mode === "agenda" ? (
          <AgendaView
            days={range.days}
            eventsByDay={eventsByDay}
            clockFormat={appearance.clock_format}
            onSelectEvent={openEditInspector}
            onCreateOnDay={(d) => openCreateInspector(d)}
          />
        ) : mode === "year" ? (
          <YearView
            year={anchorDate.getFullYear()}
            weekStartDay={appearance.week_start_day}
            eventsByDay={eventsByDay}
            onSelectDay={(d) => {
              setAnchorDate(d);
              setMode("day");
            }}
          />
        ) : mode === "day" || mode === "3day" || mode === "work_week" || mode === "week" ? (
          <TimeGridView
            mode={mode}
            days={range.days}
            events={visibleEvents}
            busyBlocks={availabilityOverlayOn ? busyBlocks : []}
            currentMember={currentMember}
            appearance={appearance}
            secondaryTimezone={secondaryTimezone}
            onChangeSecondaryTimezone={handleChangeSecondaryTimezone}
            onSelectEvent={openEditInspector}
            onDragCreate={(start, end) => openCreateInspector(start, { start, end })}
            onUpdateEventTime={handleUpdateEventTime}
            tasks={tasks.filter((t) => !t.calendar_id || !hiddenCalendarIds.has(t.calendar_id))}
            draggingTask={draggingTask}
            onScheduleTask={handleScheduleTask}
            onUpdateTaskTime={handleUpdateTaskTime}
            onToggleTaskComplete={handleToggleTaskComplete}
          />
        ) : (
          <div
            data-view-mode={mode}
            className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl overflow-hidden"
            data-working-hours={`${appearance.working_hours_start}-${appearance.working_hours_end}`}
          >
            <div className="grid grid-cols-7 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70">
              {weekdayHeaders.map((dayName) => (
                <div
                  key={dayName}
                  data-weekday-header
                  className="px-2 py-2 text-xs font-medium text-[var(--text-secondary)] text-center"
                >
                  {dayName}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {range.days.map((day) => {
                const key = dateKey(day);
                const dayEvents = eventsByDay.get(key) ?? [];
                const inCurrentMonth = day.getMonth() === anchorDate.getMonth();
                const isToday = key === dateKey(new Date());
                const isWeekend = day.getDay() === 0 || day.getDay() === 6;
                const dimmed = appearance.dim_weekends && isWeekend;

                return (
                  <div
                    key={key}
                    data-weekend={isWeekend ? "true" : "false"}
                    onClick={() => openCreateInspector(day)}
                    className={`min-h-[var(--density-cell-min-h)] border-b border-r border-[var(--border-subtle)]/70 p-[var(--density-cell-pad)] cursor-pointer hover:bg-[var(--bg-elevated)]/40 ${
                      mode === "month" && !inCurrentMonth
                        ? "bg-[var(--bg-canvas)]/60 text-[var(--text-muted)]"
                        : dimmed
                          ? "bg-[var(--bg-elevated)]/50"
                          : ""
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span
                        className={`text-xs font-medium px-1.5 py-0.5 rounded-full ${
                          isToday ? "bg-[var(--accent)] text-white" : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {day.getDate()}
                      </span>
                    </div>
                    <div className="space-y-[var(--density-row-gap)]">
                      {dayEvents.map((ev) => {
                        const accent = ev.color || ev.calendar_color;
                        return (
                        <button
                          key={`${ev.id}-${ev.start_at}`}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditInspector(ev);
                          }}
                          style={accent ? { borderLeftColor: accent, borderLeftWidth: "3px" } : undefined}
                          className={`w-full text-left text-xs px-1.5 py-0.5 rounded truncate block ${VISIBILITY_BADGES[ev.visibility]} ${
                            ev.rsvp_status === "declined" ? "opacity-60 line-through" : ""
                          }`}
                        >
                          <span className="font-medium">{ev.title}</span>
                        </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </main>

      <EventInspector
        open={inspectorOpen}
        onClose={() => setInspectorOpen(false)}
        currentMember={currentMember}
        members={members}
        calendars={calendars}
        editingEvent={editingEvent}
        initialDate={inspectorDate}
        initialStart={inspectorRange?.start ?? null}
        initialEnd={inspectorRange?.end ?? null}
        onSave={handleSaveEvent}
        onDelete={handleDeleteEvent}
        onInviteMember={handleInviteMember}
        onUninviteMember={handleUninviteMember}
        onUpdateRSVP={handleUpdateRSVP}
      />

      <IcsTransferModal
        mode={icsModalMode}
        currentMemberId={currentMember.id}
        calendars={calendars}
        hiddenCalendarIds={hiddenCalendarIds}
        onClose={() => setIcsModalMode(null)}
        onImported={loadEvents}
      />

      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        items={commandPaletteItems}
        getDynamicItems={getDynamicCommandItems}
      />
    </div>
  );
}
