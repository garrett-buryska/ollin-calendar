import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Calendar,
  CalendarEvent,
  CalendarMember,
  CalendarMode,
  EventVisibility,
  RecurrenceRule,
  VISIBILITY_BADGES,
  VISIBILITY_LABELS,
  fetchJSON,
} from "../types/calendar";
import { CalendarSidebar } from "./CalendarSidebar";
import { EventInspector } from "./EventInspector";

export type { Calendar, CalendarEvent, CalendarMember, CalendarMode, EventVisibility, RecurrenceRule };

interface CalendarViewProps {
  currentMember: CalendarMember;
  initialDate?: Date;
  sidebarOpen?: boolean;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toLocalDateInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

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

function getVisibleRange(anchor: Date, mode: CalendarMode): { start: Date; end: Date; days: Date[] } {
  if (mode === "day") {
    const start = startOfDay(anchor);
    return { start, end: endOfDay(start), days: [start] };
  }
  if (mode === "week") {
    const base = startOfDay(anchor);
    const start = addDays(base, -base.getDay());
    const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    return { start, end: endOfDay(days[6]), days };
  }

  const firstOfMonth = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const start = addDays(firstOfMonth, -firstOfMonth.getDay());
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

function formatEventTime(ev: CalendarEvent): string {
  if (ev.all_day) return "All day";
  const start = new Date(ev.start_at);
  const end = new Date(ev.end_at);
  const opts: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
  return `${start.toLocaleTimeString([], opts)} – ${end.toLocaleTimeString([], opts)}`;
}

export function CalendarView({ currentMember, initialDate, sidebarOpen = true }: CalendarViewProps) {
  const [mode, setMode] = useState<CalendarMode>("month");
  const [anchorDate, setAnchorDate] = useState<Date>(() => initialDate ?? new Date());
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [hiddenCalendarIds, setHiddenCalendarIds] = useState<Set<string>>(() => new Set());
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null);
  const [inspectorDate, setInspectorDate] = useState<Date>(() => initialDate ?? new Date());

  const range = useMemo(() => getVisibleRange(anchorDate, mode), [anchorDate, mode]);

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

  useEffect(() => {
    void loadCalendars();
  }, [loadCalendars]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const visibleEvents = useMemo(
    () => events.filter((ev) => !ev.calendar_id || !hiddenCalendarIds.has(ev.calendar_id)),
    [events, hiddenCalendarIds],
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

  function openCreateInspector(day?: Date) {
    setEditingEvent(null);
    setInspectorDate(day ?? anchorDate);
    setInspectorOpen(true);
  }

  function openEditInspector(ev: CalendarEvent) {
    setEditingEvent(ev);
    setInspectorDate(new Date(ev.start_at));
    setInspectorOpen(true);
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

  async function handleDeleteEvent(id: string) {
    await fetchJSON(`/api/events/${id}`, { method: "DELETE" }, "Failed to delete event");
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

  async function handleCreateCalendar(input: { name: string; color: string; visibility: EventVisibility }) {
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

  async function handleUpdateCalendar(id: string, input: { name: string; color: string; visibility: EventVisibility }) {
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

  function shiftAnchor(direction: -1 | 1) {
    if (mode === "day") {
      setAnchorDate((d) => addDays(d, direction));
    } else if (mode === "week") {
      setAnchorDate((d) => addDays(d, direction * 7));
    } else {
      setAnchorDate((d) => new Date(d.getFullYear(), d.getMonth() + direction, 1));
    }
  }

  const headerLabel = useMemo(() => {
    if (mode === "day") {
      return anchorDate.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
    }
    if (mode === "week") {
      const first = range.days[0];
      const last = range.days[6];
      return `${first.toLocaleDateString(undefined, { month: "short", day: "numeric" })} – ${last.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
    }
    return anchorDate.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  }, [anchorDate, mode, range.days]);

  return (
    <div className="flex flex-1 min-h-0">
      {sidebarOpen && (
        <CalendarSidebar
          currentMemberId={currentMember.id}
          anchorDate={anchorDate}
          onSelectDate={(d) => setAnchorDate(d)}
          calendars={calendars}
          hiddenCalendarIds={hiddenCalendarIds}
          onToggleCalendar={handleToggleCalendar}
          onCreateCalendar={handleCreateCalendar}
          onUpdateCalendar={handleUpdateCalendar}
          onDeleteCalendar={handleDeleteCalendar}
          onReorderCalendars={handleReorderCalendars}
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

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] p-0.5 bg-[var(--bg-elevated)]">
              {(["month", "week", "day"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`px-3 py-1 text-xs font-medium rounded-md capitalize ${
                    mode === m ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {m === "month" ? "Month" : m === "week" ? "Week" : "Day"}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => openCreateInspector()}
              className="px-3.5 py-1.5 text-sm font-medium bg-stone-900 text-white rounded-lg hover:bg-stone-800"
            >
              + New Event
            </button>
          </div>
        </div>

        {error && (
          <div className="bg-rose-50 border border-rose-200 text-rose-800 text-sm rounded-lg px-4 py-3">
            {error}
          </div>
        )}

        {loading ? (
          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-8 text-center text-sm text-[var(--text-muted)]">
            Loading events…
          </div>
        ) : mode === "day" ? (
          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-4 space-y-2">
            {(eventsByDay.get(dateKey(range.days[0])) ?? []).length === 0 ? (
              <p className="text-sm text-[var(--text-muted)] py-6 text-center">No events scheduled for this day.</p>
            ) : (
              (eventsByDay.get(dateKey(range.days[0])) ?? []).map((ev) => (
                <button
                  key={`${ev.id}-${ev.start_at}`}
                  type="button"
                  onClick={() => openEditInspector(ev)}
                  className="w-full text-left border border-[var(--border-subtle)] rounded-lg p-3 hover:bg-[var(--bg-elevated)]/60 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {ev.calendar_color && (
                      <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: ev.calendar_color }} />
                    )}
                    <div className="min-w-0">
                      <div className="font-medium text-[var(--text-primary)] text-sm truncate">{ev.title}</div>
                      <div className="text-xs text-[var(--text-muted)]">
                        {formatEventTime(ev)} {ev.owner_name ? `· ${ev.owner_name}` : ""}
                      </div>
                    </div>
                  </div>
                  <span className={`text-xs px-2 py-0.5 rounded-full shrink-0 ${VISIBILITY_BADGES[ev.visibility]}`}>
                    {VISIBILITY_LABELS[ev.visibility]}
                  </span>
                </button>
              ))
            )}
          </div>
        ) : (
          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl overflow-hidden">
            <div className="grid grid-cols-7 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70">
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((dayName) => (
                <div key={dayName} className="px-2 py-2 text-xs font-medium text-[var(--text-secondary)] text-center">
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

                return (
                  <div
                    key={key}
                    onClick={() => openCreateInspector(day)}
                    className={`min-h-24 border-b border-r border-[var(--border-subtle)]/70 p-1.5 cursor-pointer hover:bg-[var(--bg-elevated)]/40 ${
                      mode === "month" && !inCurrentMonth ? "bg-[var(--bg-canvas)]/60 text-[var(--text-muted)]" : ""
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
                    <div className="space-y-1">
                      {dayEvents.map((ev) => (
                        <button
                          key={`${ev.id}-${ev.start_at}`}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditInspector(ev);
                          }}
                          style={ev.calendar_color ? { borderLeftColor: ev.calendar_color, borderLeftWidth: "3px" } : undefined}
                          className={`w-full text-left text-xs px-1.5 py-0.5 rounded truncate block ${VISIBILITY_BADGES[ev.visibility]}`}
                        >
                          <span className="font-medium">{ev.title}</span>
                        </button>
                      ))}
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
        calendars={calendars}
        editingEvent={editingEvent}
        initialDate={inspectorDate}
        onSave={handleSaveEvent}
        onDelete={handleDeleteEvent}
      />
    </div>
  );
}
