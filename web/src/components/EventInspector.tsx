import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  CALENDAR_PALETTE,
  Calendar,
  CalendarEvent,
  CalendarMember,
  EventVisibility,
  RRULE_FREQ_LABELS,
  RSVPStatus,
  RSVP_LABELS,
  RecurrenceScope,
  VISIBILITY_LABELS,
} from "../types/calendar";
import { toLocalDateInput, toLocalDateTimeInput, toUTCDateInput } from "../utils/date";
import {
  MonthlyMode,
  RRuleConfig,
  RRuleEndType,
  RRuleFreq,
  WEEKDAY_CODES,
  buildRRuleFromConfig,
  formatOrdinalWeekdayLabel,
  parseRRuleToConfig,
} from "../utils/rrule";

interface EventInspectorProps {
  open: boolean;
  onClose: () => void;
  currentMember: CalendarMember;
  members?: CalendarMember[];
  calendars: Calendar[];
  editingEvent: CalendarEvent | null;
  initialDate: Date;
  initialStart?: Date | null;
  initialEnd?: Date | null;
  onSave: (payload: Record<string, unknown>, editingId: string | null) => Promise<void>;
  onDelete: (id: string, scope?: RecurrenceScope, occurrenceAt?: string) => Promise<void>;
  onInviteMember?: (eventId: string, memberId: string) => Promise<void>;
  onUninviteMember?: (eventId: string, memberId: string) => Promise<void>;
  onUpdateRSVP?: (eventId: string, status: RSVPStatus) => Promise<void>;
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

function isSafeMeetingURL(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function EventInspector({
  open,
  onClose,
  currentMember,
  members = [],
  calendars,
  editingEvent,
  initialDate,
  initialStart,
  initialEnd,
  onSave,
  onDelete,
  onInviteMember,
  onUninviteMember,
  onUpdateRSVP,
}: EventInspectorProps) {
  const writableCalendars = useMemo(
    () => calendars.filter((c) => c.owner_id === currentMember.id || c.visibility === "household_edit"),
    [calendars, currentMember.id],
  );

  const [calendarId, setCalendarId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [location, setLocation] = useState("");
  const [meetingUrl, setMeetingUrl] = useState("");
  const [colorOverride, setColorOverride] = useState("");
  const [allDay, setAllDay] = useState(false);
  const [startValue, setStartValue] = useState("");
  const [endValue, setEndValue] = useState("");
  const [timezone, setTimezone] = useState(getLocalTimezone);
  const [visibilityOverride, setVisibilityOverride] = useState<"" | EventVisibility>("");
  const [rruleConfig, setRRuleConfig] = useState<RRuleConfig>(() => parseRRuleToConfig("", initialDate));
  const [pendingScopeAction, setPendingScopeAction] = useState<"edit" | "delete" | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setPendingScopeAction(null);
    if (editingEvent) {
      setCalendarId(editingEvent.calendar_id ?? writableCalendars[0]?.id ?? "");
      setTitle(editingEvent.title);
      setDescription(editingEvent.description ?? "");
      setLocation(editingEvent.location ?? "");
      setMeetingUrl(editingEvent.meeting_url ?? "");
      setColorOverride(editingEvent.color ?? "");
      setAllDay(editingEvent.all_day);
      const start = new Date(editingEvent.start_at);
      const end = new Date(editingEvent.end_at);
      setStartValue(editingEvent.all_day ? toUTCDateInput(start) : toLocalDateTimeInput(start));
      setEndValue(editingEvent.all_day ? toUTCDateInput(end) : toLocalDateTimeInput(end));
      setTimezone(editingEvent.timezone || getLocalTimezone());
      setVisibilityOverride(editingEvent.visibility_override ?? "");
      setRRuleConfig(parseRRuleToConfig(editingEvent.rrule, start));
    } else {
      const defaultCal = writableCalendars[0];
      setCalendarId(defaultCal?.id ?? "");
      setTitle("");
      setDescription("");
      setLocation("");
      setMeetingUrl("");
      setColorOverride("");
      setAllDay(false);
      const s = initialStart ? new Date(initialStart) : new Date(initialDate);
      if (!initialStart) s.setHours(9, 0, 0, 0);
      const e = initialEnd ? new Date(initialEnd) : new Date(s);
      if (!initialEnd) e.setHours(s.getHours() + 1, s.getMinutes(), 0, 0);
      setStartValue(toLocalDateTimeInput(s));
      setEndValue(toLocalDateTimeInput(e));
      setTimezone(getLocalTimezone());
      setVisibilityOverride("");
      setRRuleConfig(parseRRuleToConfig("", s));
    }
  }, [open, editingEvent, initialDate, initialStart, initialEnd, writableCalendars]);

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

  function buildSavePayload(scope?: RecurrenceScope): Record<string, unknown> {
    let startISO = allDay
      ? new Date(`${startValue.slice(0, 10)}T00:00:00Z`).toISOString()
      : new Date(startValue).toISOString();
    let endISO = allDay
      ? new Date(`${endValue.slice(0, 10)}T23:59:59Z`).toISOString()
      : new Date(endValue).toISOString();

    if (scope === "all_events" && editingEvent?.series_start_at && editingEvent?.series_end_at) {
      const origStart = new Date(editingEvent.start_at);
      const origEnd = new Date(editingEvent.end_at);
      const origStartVal = editingEvent.all_day ? toUTCDateInput(origStart) : toLocalDateTimeInput(origStart);
      const origEndVal = editingEvent.all_day ? toUTCDateInput(origEnd) : toLocalDateTimeInput(origEnd);
      if (startValue === origStartVal && endValue === origEndVal) {
        startISO = editingEvent.series_start_at;
        endISO = editingEvent.series_end_at;
      }
    }

    const refDate = new Date(startISO);
    const rruleStr = buildRRuleFromConfig(rruleConfig, refDate);

    const payload: Record<string, unknown> = {
      calendar_id: calendarId || undefined,
      title: title.trim(),
      description: description.trim(),
      location: location.trim(),
      meeting_url: meetingUrl.trim(),
      color: colorOverride.trim(),
      start_at: startISO,
      end_at: endISO,
      all_day: allDay,
      timezone,
      visibility: effectiveVisibility,
      visibility_override: visibilityOverride === "" ? null : visibilityOverride,
      rrule: rruleStr,
    };
    if (scope && editingEvent) {
      payload.scope = scope;
      payload.occurrence_at = editingEvent.occurrence_at ?? editingEvent.start_at;
    }
    return payload;
  }

  async function executeSave(scope?: RecurrenceScope) {
    setFormError(null);
    setSaving(true);
    try {
      await onSave(buildSavePayload(scope), editingEvent?.id ?? null);
      setPendingScopeAction(null);
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save event");
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (editingEvent && editingEvent.rrule) {
      setPendingScopeAction("edit");
      return;
    }
    await executeSave();
  }

  async function executeDelete(scope?: RecurrenceScope) {
    if (!editingEvent) return;
    setFormError(null);
    setSaving(true);
    try {
      const occAt = editingEvent.occurrence_at ?? editingEvent.start_at;
      await onDelete(editingEvent.id, scope, scope ? occAt : undefined);
      setPendingScopeAction(null);
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to delete event");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!editingEvent) return;
    if (editingEvent.rrule) {
      setPendingScopeAction("delete");
      return;
    }
    await executeDelete();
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
            <label htmlFor="event-location" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Location
            </label>
            <input
              id="event-location"
              type="text"
              disabled={!canEditSelected}
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg disabled:bg-stone-100"
              placeholder="Room, address, or place"
            />
          </div>
          <div>
            <label htmlFor="event-meeting-url" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Meeting URL
            </label>
            <input
              id="event-meeting-url"
              type="url"
              disabled={!canEditSelected}
              value={meetingUrl}
              onChange={(e) => setMeetingUrl(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg disabled:bg-stone-100"
              placeholder="https://meet.example.com/..."
            />
            {meetingUrl.trim() && isSafeMeetingURL(meetingUrl) && (
              <a
                href={meetingUrl.trim()}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 mt-1 text-xs font-medium text-[var(--accent)] hover:underline"
              >
                Join meeting →
              </a>
            )}
          </div>
        </div>

        <div>
          <span className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">Color override</span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canEditSelected}
              onClick={() => setColorOverride("")}
              className={`px-2 py-1 text-xs rounded border ${
                colorOverride === ""
                  ? "border-[var(--accent)] text-[var(--accent)] font-medium"
                  : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
              }`}
            >
              Default
            </button>
            {CALENDAR_PALETTE.map((hex) => (
              <button
                key={hex}
                type="button"
                disabled={!canEditSelected}
                aria-label={`Color ${hex}`}
                onClick={() => setColorOverride(hex)}
                className={`h-6 w-6 rounded-full border-2 transition-transform ${
                  colorOverride.toLowerCase() === hex.toLowerCase() ? "border-[var(--text-primary)] scale-110" : "border-transparent"
                }`}
                style={{ backgroundColor: hex }}
              />
            ))}
            <input
              type="text"
              aria-label="Custom color hex"
              disabled={!canEditSelected}
              value={colorOverride}
              onChange={(e) => setColorOverride(e.target.value)}
              placeholder="#hex"
              className="w-20 px-2 py-1 text-xs bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded"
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
              value={rruleConfig.freq}
              onChange={(e) => setRRuleConfig((prev) => ({ ...prev, freq: e.target.value as RRuleFreq }))}
              className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg disabled:bg-stone-100"
            >
              {Object.entries(RRULE_FREQ_LABELS).map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {rruleConfig.freq !== "" && (
          <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-3">
            <div className="flex items-center gap-2">
              <label htmlFor="rrule-interval" className="text-xs font-medium text-[var(--text-secondary)]">
                Repeat every
              </label>
              <input
                id="rrule-interval"
                type="number"
                min={1}
                max={99}
                disabled={!canEditSelected}
                value={rruleConfig.interval}
                onChange={(e) =>
                  setRRuleConfig((prev) => ({ ...prev, interval: Math.max(1, parseInt(e.target.value, 10) || 1) }))
                }
                className="w-16 px-2 py-1 text-sm bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded"
              />
              <span className="text-xs text-[var(--text-secondary)]">
                {rruleConfig.freq === "DAILY"
                  ? "day(s)"
                  : rruleConfig.freq === "WEEKLY"
                    ? "week(s)"
                    : rruleConfig.freq === "MONTHLY"
                      ? "month(s)"
                      : "year(s)"}
              </span>
            </div>

            {rruleConfig.freq === "WEEKLY" && (
              <div>
                <span className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Repeat on</span>
                <div className="flex flex-wrap gap-1">
                  {WEEKDAY_CODES.map((code) => {
                    const active = rruleConfig.byDay.includes(code);
                    return (
                      <button
                        key={code}
                        type="button"
                        disabled={!canEditSelected}
                        onClick={() =>
                          setRRuleConfig((prev) => ({
                            ...prev,
                            byDay: active ? prev.byDay.filter((d) => d !== code) : [...prev.byDay, code],
                          }))
                        }
                        aria-pressed={active}
                        className={`px-2 py-1 text-xs rounded border ${
                          active
                            ? "bg-stone-900 text-white border-stone-900"
                            : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)]"
                        }`}
                      >
                        {code}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {rruleConfig.freq === "MONTHLY" && (
              <div>
                <label htmlFor="rrule-monthly-mode" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Monthly on
                </label>
                <select
                  id="rrule-monthly-mode"
                  disabled={!canEditSelected}
                  value={rruleConfig.monthlyMode}
                  onChange={(e) => setRRuleConfig((prev) => ({ ...prev, monthlyMode: e.target.value as MonthlyMode }))}
                  className="w-full px-2.5 py-1.5 text-sm bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded"
                >
                  <option value="monthday">Same day of month</option>
                  <option value="weekday">
                    {formatOrdinalWeekdayLabel(startValue ? new Date(startValue) : initialDate)}
                  </option>
                </select>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="rrule-ends" className="text-xs font-medium text-[var(--text-secondary)]">
                Ends
              </label>
              <select
                id="rrule-ends"
                disabled={!canEditSelected}
                value={rruleConfig.endType}
                onChange={(e) => setRRuleConfig((prev) => ({ ...prev, endType: e.target.value as RRuleEndType }))}
                className="px-2.5 py-1 text-sm bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded"
              >
                <option value="never">Never</option>
                <option value="count">After</option>
                <option value="until">On date</option>
              </select>

              {rruleConfig.endType === "count" && (
                <div className="flex items-center gap-1.5">
                  <input
                    id="rrule-count"
                    aria-label="Occurrences"
                    type="number"
                    min={1}
                    max={999}
                    disabled={!canEditSelected}
                    value={rruleConfig.count}
                    onChange={(e) =>
                      setRRuleConfig((prev) => ({ ...prev, count: Math.max(1, parseInt(e.target.value, 10) || 1) }))
                    }
                    className="w-16 px-2 py-1 text-sm bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded"
                  />
                  <span className="text-xs text-[var(--text-secondary)]">occurrences</span>
                </div>
              )}

              {rruleConfig.endType === "until" && (
                <input
                  id="rrule-until"
                  aria-label="End date"
                  type="date"
                  disabled={!canEditSelected}
                  value={rruleConfig.untilDate}
                  onChange={(e) => setRRuleConfig((prev) => ({ ...prev, untilDate: e.target.value }))}
                  className="px-2 py-1 text-sm bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded"
                />
              )}
            </div>
          </div>
        )}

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

        {editingEvent && editingEvent.rsvp_status && onUpdateRSVP && (
          <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--text-secondary)]">Your RSVP</span>
              <span className="text-xs font-medium px-2 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--text-primary)]">
                {RSVP_LABELS[editingEvent.rsvp_status]}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {(["pending", "going", "maybe", "declined"] as const).map((status) => {
                const active = editingEvent.rsvp_status === status;
                return (
                  <button
                    key={status}
                    type="button"
                    disabled={saving}
                    onClick={async () => {
                      setFormError(null);
                      try {
                        await onUpdateRSVP(editingEvent.id, status);
                      } catch (err) {
                        setFormError(err instanceof Error ? err.message : "Failed to update RSVP");
                      }
                    }}
                    className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                      active
                        ? "bg-[var(--accent)] text-white border-[var(--accent)]"
                        : "bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]"
                    }`}
                  >
                    {RSVP_LABELS[status]}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {editingEvent && members.some((m) => m.id !== editingEvent.owner_id) && (
          <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
            <span className="block text-xs font-medium text-[var(--text-secondary)]">
              Household Invites & RSVPs
            </span>
            <div className="space-y-1.5">
              {members
                .filter((m) => m.id !== editingEvent.owner_id)
                .map((m) => {
                  const existing = editingEvent.rsvps?.find((r) => r.member_id === m.id);
                  const isInvited = Boolean(existing);
                  if (!canEditSelected && !isInvited) return null;
                  return (
                    <div key={m.id} className="flex items-center justify-between gap-2 text-xs">
                      {canEditSelected && onInviteMember && onUninviteMember ? (
                        <label className="flex items-center gap-2 cursor-pointer text-[var(--text-primary)]">
                          <input
                            type="checkbox"
                            aria-label={`Invite ${m.username}`}
                            checked={isInvited}
                            disabled={saving}
                            onChange={async () => {
                              setFormError(null);
                              try {
                                if (isInvited) {
                                  await onUninviteMember(editingEvent.id, m.id);
                                } else {
                                  await onInviteMember(editingEvent.id, m.id);
                                }
                              } catch (err) {
                                setFormError(err instanceof Error ? err.message : "Failed to update invite");
                              }
                            }}
                            className="rounded border-stone-300"
                          />
                          <span>{m.username}</span>
                        </label>
                      ) : (
                        <span className="text-[var(--text-primary)]">{m.username}</span>
                      )}
                      {existing && (
                        <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                          {RSVP_LABELS[existing.status]}
                        </span>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {pendingScopeAction && (
          <div
            role="dialog"
            aria-label={pendingScopeAction === "edit" ? "Edit recurring event" : "Delete recurring event"}
            className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] space-y-2"
          >
            <p className="text-sm font-medium text-[var(--text-primary)]">
              {pendingScopeAction === "edit" ? "Edit recurring event" : "Delete recurring event"}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  pendingScopeAction === "edit" ? executeSave("this_event") : executeDelete("this_event")
                }
                className="px-3 py-1.5 text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] rounded-lg hover:bg-[var(--bg-canvas)]"
              >
                This event
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  pendingScopeAction === "edit"
                    ? executeSave("this_and_following")
                    : executeDelete("this_and_following")
                }
                className="px-3 py-1.5 text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] rounded-lg hover:bg-[var(--bg-canvas)]"
              >
                This and following
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  pendingScopeAction === "edit" ? executeSave("all_events") : executeDelete("all_events")
                }
                className="px-3 py-1.5 text-xs font-medium bg-stone-900 text-white rounded-lg hover:bg-stone-800"
              >
                All events
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => setPendingScopeAction(null)}
                className="px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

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
