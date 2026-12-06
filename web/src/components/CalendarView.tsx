import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";

export type EventVisibility = "private" | "household_view" | "household_edit";
export type RecurrenceRule = "none" | "daily" | "weekly" | "monthly" | "yearly";
export type CalendarMode = "month" | "week" | "day";

export interface CalendarEvent {
  id: string;
  owner_id: string;
  owner_name?: string;
  last_edited_by?: string;
  last_edited_by_name?: string;
  title: string;
  description: string;
  start_at: string;
  end_at: string;
  series_start_at?: string;
  series_end_at?: string;
  all_day: boolean;
  timezone: string;
  visibility: EventVisibility;
  recurrence?: RecurrenceRule;
  created_at: string;
  updated_at: string;
}

export interface CalendarMember {
  id: string;
  username: string;
  role: "admin" | "member";
}

interface CalendarViewProps {
  currentMember: CalendarMember;
  initialDate?: Date;
}

const VISIBILITY_LABELS: Record<EventVisibility, string> = {
  private: "Private",
  household_view: "Household View",
  household_edit: "Household Edit",
};

const VISIBILITY_BADGES: Record<EventVisibility, string> = {
  private: "bg-stone-100 text-stone-700",
  household_view: "bg-sky-50 text-sky-800",
  household_edit: "bg-emerald-50 text-emerald-800",
};

const RECURRENCE_LABELS: Record<RecurrenceRule, string> = {
  none: "Does not repeat",
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  yearly: "Yearly",
};

const COMMON_TIMEZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Paris",
  "Asia/Tokyo",
  "Australia/Sydney",
];

function getLocalTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toLocalDateInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function toUTCDateInput(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function toLocalDateTimeInput(d: Date): string {
  return `${toLocalDateInput(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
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

async function fetchJSON<T>(url: string, init?: RequestInit, fallbackError = "Request failed"): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? fallbackError);
  }
  return (await res.json()) as T;
}

function formatEventTime(ev: CalendarEvent): string {
  if (ev.all_day) return "All day";
  const d = new Date(ev.start_at);
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function CalendarView({ currentMember, initialDate }: CalendarViewProps) {
  const [mode, setMode] = useState<CalendarMode>("month");
  const [anchorDate, setAnchorDate] = useState<Date>(() => initialDate ?? new Date());
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [allDay, setAllDay] = useState(false);
  const [startValue, setStartValue] = useState("");
  const [endValue, setEndValue] = useState("");
  const [timezone, setTimezone] = useState(getLocalTimezone);
  const [visibility, setVisibility] = useState<EventVisibility>("private");
  const [recurrence, setRecurrence] = useState<RecurrenceRule>("none");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const range = useMemo(() => getVisibleRange(anchorDate, mode), [anchorDate, mode]);

  const loadEvents = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        start: range.start.toISOString(),
        end: range.end.toISOString(),
      });
      const data = await fetchJSON<{ events: CalendarEvent[] }>(
        `/api/events?${params.toString()}`,
        { signal },
        "Failed to load events",
      );
      setEvents(data.events ?? []);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Failed to load events");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [range.start, range.end]);

  useEffect(() => {
    const controller = new AbortController();
    void loadEvents(controller.signal);
    return () => controller.abort();
  }, [loadEvents]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const ev of events) {
      if (ev.all_day) {
        const startKey = toUTCDateInput(new Date(ev.start_at));
        const endKey = toUTCDateInput(new Date(ev.end_at));
        const [sy, sm, sd] = startKey.split("-").map(Number);
        const [ey, em, ed] = endKey.split("-").map(Number);
        let cursor = new Date(sy, sm - 1, sd);
        const last = new Date(ey, em - 1, ed);
        for (let guard = 0; cursor <= last && guard < 366; guard++) {
          const key = dateKey(cursor);
          const existing = map.get(key) ?? [];
          existing.push(ev);
          map.set(key, existing);
          cursor = addDays(cursor, 1);
        }
      } else {
        const key = dateKey(new Date(ev.start_at));
        const existing = map.get(key) ?? [];
        existing.push(ev);
        map.set(key, existing);
      }
    }
    return map;
  }, [events]);

  function openCreateModal(day?: Date) {
    const base = day ?? anchorDate;
    const s = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 9, 0, 0);
    const e = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 10, 0, 0);
    setEditingEvent(null);
    setTitle("");
    setDescription("");
    setAllDay(false);
    setStartValue(toLocalDateTimeInput(s));
    setEndValue(toLocalDateTimeInput(e));
    setTimezone(getLocalTimezone());
    setVisibility("private");
    setRecurrence("none");
    setFormError(null);
    setModalOpen(true);
  }

  function openEditModal(ev: CalendarEvent) {
    const s = new Date(ev.series_start_at ?? ev.start_at);
    const e = new Date(ev.series_end_at ?? ev.end_at);
    setEditingEvent(ev);
    setTitle(ev.title);
    setDescription(ev.description);
    setAllDay(ev.all_day);
    setStartValue(ev.all_day ? toUTCDateInput(s) : toLocalDateTimeInput(s));
    setEndValue(ev.all_day ? toUTCDateInput(e) : toLocalDateTimeInput(e));
    setTimezone(ev.timezone || getLocalTimezone());
    setVisibility(ev.visibility);
    setRecurrence(ev.recurrence ?? "none");
    setFormError(null);
    setModalOpen(true);
  }

  function handleAllDayToggle(checked: boolean) {
    setAllDay(checked);
    if (checked) {
      setStartValue(startValue.slice(0, 10));
      setEndValue(endValue.slice(0, 10));
    } else {
      const sDate = startValue.slice(0, 10) || toLocalDateInput(anchorDate);
      const eDate = endValue.slice(0, 10) || sDate;
      setStartValue(`${sDate}T09:00`);
      setEndValue(`${eDate}T10:00`);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSaving(true);

    try {
      const startISO = allDay
        ? new Date(`${startValue.slice(0, 10)}T00:00:00Z`).toISOString()
        : new Date(startValue).toISOString();
      const endISO = allDay
        ? new Date(`${endValue.slice(0, 10)}T23:59:59Z`).toISOString()
        : new Date(endValue).toISOString();

      const payload = {
        title: title.trim(),
        description: description.trim(),
        start_at: startISO,
        end_at: endISO,
        all_day: allDay,
        timezone,
        visibility,
        recurrence,
      };

      const url = editingEvent ? `/api/events/${editingEvent.id}` : "/api/events";
      const method = editingEvent ? "PUT" : "POST";
      await fetchJSON(
        url,
        {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        "Failed to save event",
      );

      setModalOpen(false);
      await loadEvents();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save event");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!editingEvent) return;
    setFormError(null);
    setSaving(true);
    try {
      await fetchJSON(`/api/events/${editingEvent.id}`, { method: "DELETE" }, "Failed to delete event");
      setModalOpen(false);
      await loadEvents();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to delete event");
    } finally {
      setSaving(false);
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

  const canEditSelected = !editingEvent || editingEvent.owner_id === currentMember.id || editingEvent.visibility === "household_edit";
  const canChangeVisibilityOrDelete = !editingEvent || editingEvent.owner_id === currentMember.id;

  const timezoneOptions = useMemo(() => {
    const local = getLocalTimezone();
    return COMMON_TIMEZONES.includes(local) ? COMMON_TIMEZONES : [local, ...COMMON_TIMEZONES];
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-stone-200 rounded-xl p-4">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => shiftAnchor(-1)}
            className="px-2.5 py-1.5 text-sm border border-stone-200 rounded-lg hover:bg-stone-50"
            aria-label="Previous"
          >
            ←
          </button>
          <button
            type="button"
            onClick={() => setAnchorDate(new Date())}
            className="px-3 py-1.5 text-sm border border-stone-200 rounded-lg hover:bg-stone-50"
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => shiftAnchor(1)}
            className="px-2.5 py-1.5 text-sm border border-stone-200 rounded-lg hover:bg-stone-50"
            aria-label="Next"
          >
            →
          </button>
          <h2 className="ml-2 text-base font-semibold text-stone-900">{headerLabel}</h2>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-stone-200 p-0.5 bg-stone-50">
            {(["month", "week", "day"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`px-3 py-1 text-xs font-medium rounded-md capitalize ${
                  mode === m ? "bg-white text-stone-900 shadow-xs" : "text-stone-600 hover:text-stone-900"
                }`}
              >
                {m === "month" ? "Month" : m === "week" ? "Week" : "Day"}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => openCreateModal()}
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
        <div className="bg-white border border-stone-200 rounded-xl p-8 text-center text-sm text-stone-500">
          Loading events…
        </div>
      ) : mode === "day" ? (
        <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-2">
          {(eventsByDay.get(dateKey(range.days[0])) ?? []).length === 0 ? (
            <p className="text-sm text-stone-500 py-6 text-center">No events scheduled for this day.</p>
          ) : (
            (eventsByDay.get(dateKey(range.days[0])) ?? []).map((ev) => (
              <button
                key={`${ev.id}-${ev.start_at}`}
                type="button"
                onClick={() => openEditModal(ev)}
                className="w-full text-left border border-stone-200 rounded-lg p-3 hover:bg-stone-50 flex items-center justify-between gap-3"
              >
                <div>
                  <div className="font-medium text-stone-900 text-sm">{ev.title}</div>
                  <div className="text-xs text-stone-500">
                    {formatEventTime(ev)} {ev.owner_name ? `· ${ev.owner_name}` : ""}
                  </div>
                </div>
                <span className={`text-xs px-2 py-0.5 rounded-full ${VISIBILITY_BADGES[ev.visibility]}`}>
                  {VISIBILITY_LABELS[ev.visibility]}
                </span>
              </button>
            ))
          )}
        </div>
      ) : (
        <div className="bg-white border border-stone-200 rounded-xl overflow-hidden">
          <div className="grid grid-cols-7 border-b border-stone-200 bg-stone-50">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((dayName) => (
              <div key={dayName} className="px-2 py-2 text-xs font-medium text-stone-500 text-center">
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
                  onClick={() => openCreateModal(day)}
                  className={`min-h-24 border-b border-r border-stone-100 p-1.5 cursor-pointer hover:bg-stone-50/60 ${
                    mode === "month" && !inCurrentMonth ? "bg-stone-50/40 text-stone-400" : ""
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span
                      className={`text-xs font-medium px-1.5 py-0.5 rounded-full ${
                        isToday ? "bg-stone-900 text-white" : "text-stone-700"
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
                          openEditModal(ev);
                        }}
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

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-stone-200 max-w-lg w-full p-5 space-y-4 shadow-lg">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-stone-900">
                {editingEvent ? "Event Details" : "New Event"}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="text-stone-400 hover:text-stone-600 text-sm"
              >
                Close
              </button>
            </div>

            {formError && (
              <div className="bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-lg px-3 py-2">
                {formError}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label htmlFor="event-title" className="block text-xs font-medium text-stone-700 mb-1">
                  Title
                </label>
                <input
                  id="event-title"
                  type="text"
                  required
                  disabled={!canEditSelected}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full border border-stone-300 rounded-lg px-3 py-1.5 text-sm"
                />
              </div>

              <div>
                <label htmlFor="event-description" className="block text-xs font-medium text-stone-700 mb-1">
                  Description
                </label>
                <textarea
                  id="event-description"
                  rows={2}
                  disabled={!canEditSelected}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full border border-stone-300 rounded-lg px-3 py-1.5 text-sm"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-sm text-stone-700">
                <input
                  type="checkbox"
                  disabled={!canEditSelected}
                  checked={allDay}
                  onChange={(e) => handleAllDayToggle(e.target.checked)}
                />
                All-day event
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="event-start" className="block text-xs font-medium text-stone-700 mb-1">
                    Start
                  </label>
                  <input
                    id="event-start"
                    type={allDay ? "date" : "datetime-local"}
                    required
                    disabled={!canEditSelected}
                    value={startValue}
                    onChange={(e) => setStartValue(e.target.value)}
                    className="w-full border border-stone-300 rounded-lg px-3 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="event-end" className="block text-xs font-medium text-stone-700 mb-1">
                    End
                  </label>
                  <input
                    id="event-end"
                    type={allDay ? "date" : "datetime-local"}
                    required
                    disabled={!canEditSelected}
                    value={endValue}
                    onChange={(e) => setEndValue(e.target.value)}
                    className="w-full border border-stone-300 rounded-lg px-3 py-1.5 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="event-timezone" className="block text-xs font-medium text-stone-700 mb-1">
                    Timezone
                  </label>
                  <select
                    id="event-timezone"
                    disabled={!canEditSelected}
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    className="w-full border border-stone-300 rounded-lg px-2 py-1.5 text-sm"
                  >
                    {timezoneOptions.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="event-recurrence" className="block text-xs font-medium text-stone-700 mb-1">
                    Recurrence
                  </label>
                  <select
                    id="event-recurrence"
                    disabled={!canEditSelected}
                    value={recurrence}
                    onChange={(e) => setRecurrence(e.target.value as RecurrenceRule)}
                    className="w-full border border-stone-300 rounded-lg px-2 py-1.5 text-sm"
                  >
                    {(Object.keys(RECURRENCE_LABELS) as RecurrenceRule[]).map((rule) => (
                      <option key={rule} value={rule}>
                        {RECURRENCE_LABELS[rule]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="event-visibility" className="block text-xs font-medium text-stone-700 mb-1">
                    Visibility
                  </label>
                  <select
                    id="event-visibility"
                    disabled={!canChangeVisibilityOrDelete}
                    value={visibility}
                    onChange={(e) => setVisibility(e.target.value as EventVisibility)}
                    className="w-full border border-stone-300 rounded-lg px-2 py-1.5 text-sm"
                  >
                    {(Object.keys(VISIBILITY_LABELS) as EventVisibility[]).map((vis) => (
                      <option key={vis} value={vis}>
                        {VISIBILITY_LABELS[vis]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {editingEvent && (
                <p className="text-xs text-stone-500">
                  Owner: {editingEvent.owner_name ?? editingEvent.owner_id}
                  {editingEvent.last_edited_by_name ? ` · Last edited by ${editingEvent.last_edited_by_name}` : ""}
                </p>
              )}

              <div className="flex items-center justify-between pt-2">
                {editingEvent && canChangeVisibilityOrDelete ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleDelete}
                    className="px-3 py-1.5 text-sm text-rose-700 hover:bg-rose-50 rounded-lg"
                  >
                    Delete
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="px-3 py-1.5 text-sm border border-stone-200 rounded-lg hover:bg-stone-50"
                  >
                    Cancel
                  </button>
                  {canEditSelected && (
                    <button
                      type="submit"
                      disabled={saving}
                      className="px-4 py-1.5 text-sm font-medium bg-stone-900 text-white rounded-lg hover:bg-stone-800 disabled:opacity-50"
                    >
                      {saving ? "Saving…" : editingEvent ? "Save Changes" : "Create Event"}
                    </button>
                  )}
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
