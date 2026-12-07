import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  Calendar,
  CalendarEvent,
  CalendarMember,
  EventVisibility,
  RECURRENCE_LABELS,
  RecurrenceRule,
  VISIBILITY_LABELS,
} from "../types/calendar";

interface EventInspectorProps {
  open: boolean;
  onClose: () => void;
  currentMember: CalendarMember;
  calendars: Calendar[];
  editingEvent: CalendarEvent | null;
  initialDate: Date;
  onSave: (payload: Record<string, unknown>, editingId: string | null) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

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

export function EventInspector({
  open,
  onClose,
  currentMember,
  calendars,
  editingEvent,
  initialDate,
  onSave,
  onDelete,
}: EventInspectorProps) {
  const writableCalendars = useMemo(
    () => calendars.filter((c) => c.owner_id === currentMember.id || c.visibility === "household_edit"),
    [calendars, currentMember.id],
  );

  const [calendarId, setCalendarId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [allDay, setAllDay] = useState(false);
  const [startValue, setStartValue] = useState("");
  const [endValue, setEndValue] = useState("");
  const [timezone, setTimezone] = useState(getLocalTimezone);
  const [visibilityOverride, setVisibilityOverride] = useState<"" | EventVisibility>("");
  const [recurrence, setRecurrence] = useState<RecurrenceRule>("none");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    if (editingEvent) {
      setCalendarId(editingEvent.calendar_id ?? writableCalendars[0]?.id ?? "");
      setTitle(editingEvent.title);
      setDescription(editingEvent.description ?? "");
      setAllDay(editingEvent.all_day);
      const start = new Date(editingEvent.series_start_at ?? editingEvent.start_at);
      const end = new Date(editingEvent.series_end_at ?? editingEvent.end_at);
      setStartValue(editingEvent.all_day ? toUTCDateInput(start) : toLocalDateTimeInput(start));
      setEndValue(editingEvent.all_day ? toUTCDateInput(end) : toLocalDateTimeInput(end));
      setTimezone(editingEvent.timezone || getLocalTimezone());
      setVisibilityOverride(editingEvent.visibility_override ?? "");
      setRecurrence(editingEvent.recurrence ?? "none");
    } else {
      const defaultCal = writableCalendars[0];
      setCalendarId(defaultCal?.id ?? "");
      setTitle("");
      setDescription("");
      setAllDay(false);
      const s = new Date(initialDate);
      s.setHours(9, 0, 0, 0);
      const e = new Date(initialDate);
      e.setHours(10, 0, 0, 0);
      setStartValue(toLocalDateTimeInput(s));
      setEndValue(toLocalDateTimeInput(e));
      setTimezone(getLocalTimezone());
      setVisibilityOverride("");
      setRecurrence("none");
    }
  }, [open, editingEvent, initialDate, writableCalendars]);

  const timezoneOptions = useMemo(() => {
    const local = getLocalTimezone();
    return COMMON_TIMEZONES.includes(local) ? COMMON_TIMEZONES : [local, ...COMMON_TIMEZONES];
  }, []);

  if (!open) return null;

  const selectedCalendar = calendars.find((c) => c.id === calendarId);
  const inheritedVisibility = selectedCalendar?.visibility ?? "private";
  const effectiveVisibility = visibilityOverride || inheritedVisibility;

  const canEditSelected =
    !editingEvent || editingEvent.owner_id === currentMember.id || editingEvent.visibility === "household_edit";
  const canChangeVisibilityOrDelete = !editingEvent || editingEvent.owner_id === currentMember.id;

  function handleAllDayToggle(checked: boolean) {
    setAllDay(checked);
    if (checked) {
      setStartValue(startValue.slice(0, 10));
      setEndValue(endValue.slice(0, 10));
    } else {
      const sDate = startValue.slice(0, 10) || toLocalDateInput(initialDate);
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

      const payload: Record<string, unknown> = {
        calendar_id: calendarId || undefined,
        title: title.trim(),
        description: description.trim(),
        start_at: startISO,
        end_at: endISO,
        all_day: allDay,
        timezone,
        visibility: effectiveVisibility,
        visibility_override: visibilityOverride === "" ? null : visibilityOverride,
        recurrence,
      };
      await onSave(payload, editingEvent?.id ?? null);
      onClose();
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
      await onDelete(editingEvent.id);
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to delete event");
    } finally {
      setSaving(false);
    }
  }

  return (
    <aside
      aria-label="Event inspector"
      className="fixed inset-y-0 right-0 z-30 w-full max-w-md bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] shadow-xl flex flex-col"
    >
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
        <div>
          <h3 className="font-editorial text-lg font-semibold text-[var(--text-primary)]">
            {editingEvent ? (canEditSelected ? "Edit Event" : "Event Details") : "New Event"}
          </h3>
          {editingEvent?.owner_name && (
            <p className="text-xs text-[var(--text-muted)]">
              Created by {editingEvent.owner_name}
              {editingEvent.last_edited_by_name ? ` · Last edited by ${editingEvent.last_edited_by_name}` : ""}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-sm text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          aria-label="Close"
        >
          ✕
        </button>
      </div>

      <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto flex-1">
        {formError && (
          <div className="bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-lg px-3 py-2">
            {formError}
          </div>
        )}

        {writableCalendars.length > 0 && (
          <div>
            <label htmlFor="event-calendar" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Calendar
            </label>
            <select
              id="event-calendar"
              value={calendarId}
              disabled={!canChangeVisibilityOrDelete}
              onChange={(e) => setCalendarId(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg disabled:bg-stone-100"
            >
              {writableCalendars.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div>
          <label htmlFor="event-title" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
            Title
          </label>
          <input
            id="event-title"
            type="text"
            required
            disabled={!canEditSelected}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg disabled:bg-stone-100"
            placeholder="Event title"
          />
        </div>

        <div className="flex items-center gap-2">
          <input
            id="event-all-day"
            type="checkbox"
            disabled={!canEditSelected}
            checked={allDay}
            onChange={(e) => handleAllDayToggle(e.target.checked)}
            className="rounded border-stone-300"
          />
          <label htmlFor="event-all-day" className="text-sm text-[var(--text-secondary)]">
            All-day
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="event-start" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Start
            </label>
            <input
              id="event-start"
              type={allDay ? "date" : "datetime-local"}
              required
              disabled={!canEditSelected}
              value={startValue}
              onChange={(e) => setStartValue(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg disabled:bg-stone-100"
            />
          </div>
          <div>
            <label htmlFor="event-end" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              End
            </label>
            <input
              id="event-end"
              type={allDay ? "date" : "datetime-local"}
              required
              disabled={!canEditSelected}
              value={endValue}
              onChange={(e) => setEndValue(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg disabled:bg-stone-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="event-timezone" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Timezone
            </label>
            <select
              id="event-timezone"
              disabled={!canEditSelected}
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg disabled:bg-stone-100"
            >
              {timezoneOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="event-recurrence" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Recurrence
            </label>
            <select
              id="event-recurrence"
              disabled={!canEditSelected}
              value={recurrence}
              onChange={(e) => setRecurrence(e.target.value as RecurrenceRule)}
              className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg disabled:bg-stone-100"
            >
              {Object.entries(RECURRENCE_LABELS).map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="event-visibility" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
            Visibility
          </label>
          <select
            id="event-visibility"
            disabled={!canChangeVisibilityOrDelete}
            value={visibilityOverride}
            onChange={(e) => setVisibilityOverride(e.target.value as "" | EventVisibility)}
            className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg disabled:bg-stone-100"
          >
            <option value="">Inherit from Calendar ({VISIBILITY_LABELS[inheritedVisibility]})</option>
            <option value="private">Private</option>
            <option value="household_view">Household View</option>
            <option value="household_edit">Household Edit</option>
          </select>
        </div>

        <div>
          <label htmlFor="event-description" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
            Description
          </label>
          <textarea
            id="event-description"
            rows={3}
            disabled={!canEditSelected}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg disabled:bg-stone-100"
            placeholder="Optional notes"
          />
        </div>

        <div className="pt-2 flex items-center justify-between gap-2">
          {editingEvent && canChangeVisibilityOrDelete ? (
            <button
              type="button"
              disabled={saving}
              onClick={handleDelete}
              className="px-3 py-2 text-sm text-rose-700 border border-rose-200 rounded-lg hover:bg-rose-50 disabled:opacity-50"
            >
              Delete
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-sm border border-[var(--border-subtle)] rounded-lg hover:bg-[var(--bg-elevated)]"
            >
              {canEditSelected ? "Cancel" : "Close"}
            </button>
            {canEditSelected && (
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-sm font-medium bg-stone-900 text-white rounded-lg hover:bg-stone-800 disabled:opacity-50"
              >
                {saving ? "Saving…" : editingEvent ? "Save Changes" : "Create Event"}
              </button>
            )}
          </div>
        </div>
      </form>
    </aside>
  );
}
