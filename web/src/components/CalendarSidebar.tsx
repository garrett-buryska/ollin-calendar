import { FormEvent, useState } from "react";
import {
  CALENDAR_PALETTE,
  Calendar,
  EventVisibility,
  VISIBILITY_LABELS,
} from "../types/calendar";
import { MiniMonth } from "./MiniMonth";

interface CalendarSidebarProps {
  currentMemberId: string;
  anchorDate: Date;
  onSelectDate: (date: Date) => void;
  calendars: Calendar[];
  hiddenCalendarIds: Set<string>;
  onToggleCalendar: (cal: Calendar) => void;
  onCreateCalendar: (input: { name: string; color: string; visibility: EventVisibility }) => Promise<void>;
  onUpdateCalendar: (id: string, input: { name: string; color: string; visibility: EventVisibility }) => Promise<void>;
  onDeleteCalendar: (id: string) => Promise<void>;
  onReorderCalendars: (calendarIds: string[]) => Promise<void>;
}

export function CalendarSidebar({
  currentMemberId,
  anchorDate,
  onSelectDate,
  calendars,
  hiddenCalendarIds,
  onToggleCalendar,
  onCreateCalendar,
  onUpdateCalendar,
  onDeleteCalendar,
  onReorderCalendars,
}: CalendarSidebarProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingCalendar, setEditingCalendar] = useState<Calendar | null>(null);
  const [name, setName] = useState("");
  const [color, setColor] = useState(CALENDAR_PALETTE[0]);
  const [visibility, setVisibility] = useState<EventVisibility>("private");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ownCalendars = calendars.filter((c) => c.owner_id === currentMemberId);
  const sharedCalendars = calendars.filter((c) => c.owner_id !== currentMemberId);

  function openCreate() {
    setEditingCalendar(null);
    setName("");
    setColor(CALENDAR_PALETTE[0]);
    setVisibility("private");
    setError(null);
    setFormOpen(true);
  }

  function openEdit(cal: Calendar) {
    setEditingCalendar(cal);
    setName(cal.name);
    setColor(cal.color || CALENDAR_PALETTE[0]);
    setVisibility(cal.visibility);
    setError(null);
    setFormOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError("Calendar name is required");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (editingCalendar) {
        await onUpdateCalendar(editingCalendar.id, { name: name.trim(), color, visibility });
      } else {
        await onCreateCalendar({ name: name.trim(), color, visibility });
      }
      setFormOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save calendar");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!editingCalendar) return;
    setSaving(true);
    setError(null);
    try {
      await onDeleteCalendar(editingCalendar.id);
      setFormOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete calendar");
    } finally {
      setSaving(false);
    }
  }

  async function moveOwnCalendar(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= ownCalendars.length) return;
    const ids = ownCalendars.map((c) => c.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    await onReorderCalendars(ids);
  }

  return (
    <aside
      aria-label="Calendar sidebar"
      className="w-64 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col gap-6"
    >
      <MiniMonth anchorDate={anchorDate} onSelectDate={onSelectDate} />

      <section aria-label="Calendars" className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Calendars
          </h3>
          <button
            type="button"
            onClick={openCreate}
            className="text-xs font-medium text-[var(--accent)] hover:underline"
          >
            + New Calendar
          </button>
        </div>

        {formOpen && (
          <form
            onSubmit={handleSubmit}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 space-y-2.5"
          >
            {error && <div className="text-xs text-rose-700">{error}</div>}
            <div>
              <label htmlFor="cal-name" className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                Calendar name
              </label>
              <input
                id="cal-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Work"
                className="w-full px-2.5 py-1.5 text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-md"
              />
            </div>

            <div>
              <span className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">Color</span>
              <div className="flex items-center gap-1.5">
                {CALENDAR_PALETTE.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    aria-label={`Color ${swatch}`}
                    onClick={() => setColor(swatch)}
                    className={`h-4 w-4 rounded-full border ${
                      color === swatch ? "ring-2 ring-offset-1 ring-stone-800 border-white" : "border-transparent"
                    }`}
                    style={{ backgroundColor: swatch }}
                  />
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="cal-visibility" className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                Default visibility
              </label>
              <select
                id="cal-visibility"
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as EventVisibility)}
                className="w-full px-2 py-1.5 text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-md"
              >
                {Object.entries(VISIBILITY_LABELS).map(([val, label]) => (
                  <option key={val} value={val}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between pt-1">
              {editingCalendar && ownCalendars.length > 1 ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleDelete}
                  className="text-xs text-rose-700 hover:underline disabled:opacity-50"
                >
                  Delete
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="px-2 py-1 text-xs rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-2.5 py-1 text-xs font-medium rounded bg-stone-900 text-white hover:bg-stone-800 disabled:opacity-50"
                >
                  {editingCalendar ? "Save Calendar" : "Create Calendar"}
                </button>
              </div>
            </div>
          </form>
        )}

        <ul className="space-y-1">
          {ownCalendars.map((cal, idx) => {
            const visible = !hiddenCalendarIds.has(cal.id);
            return (
              <li
                key={cal.id}
                className="group flex items-center justify-between gap-1.5 px-1.5 py-1 rounded-md hover:bg-[var(--bg-elevated)]"
              >
                <label className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer min-w-0 flex-1">
                  <input
                    type="checkbox"
                    aria-label={`Toggle ${cal.name}`}
                    checked={visible}
                    onChange={() => onToggleCalendar(cal)}
                    className="rounded border-stone-300"
                    style={{ accentColor: cal.color }}
                  />
                  <span
                    className="h-2.5 w-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: cal.color }}
                  />
                  <span className="truncate">{cal.name}</span>
                </label>
                <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                  {idx > 0 && (
                    <button
                      type="button"
                      aria-label={`Move ${cal.name} up`}
                      onClick={() => void moveOwnCalendar(idx, -1)}
                      className="px-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      ↑
                    </button>
                  )}
                  {idx < ownCalendars.length - 1 && (
                    <button
                      type="button"
                      aria-label={`Move ${cal.name} down`}
                      onClick={() => void moveOwnCalendar(idx, 1)}
                      className="px-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      ↓
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`Edit ${cal.name}`}
                    onClick={() => openEdit(cal)}
                    className="px-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    ✎
                  </button>
                </div>
              </li>
            );
          })}
        </ul>

        {sharedCalendars.length > 0 && (
          <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] px-1">
              Household
            </div>
            <ul className="space-y-1">
              {sharedCalendars.map((cal) => {
                const visible = !hiddenCalendarIds.has(cal.id);
                return (
                  <li
                    key={cal.id}
                    className="flex items-center gap-2 px-1.5 py-1 rounded-md hover:bg-[var(--bg-elevated)]"
                  >
                    <label className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer min-w-0 flex-1">
                      <input
                        type="checkbox"
                        aria-label={`Toggle ${cal.name}`}
                        checked={visible}
                        onChange={() => onToggleCalendar(cal)}
                        className="rounded border-stone-300"
                        style={{ accentColor: cal.color }}
                      />
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: cal.color }}
                      />
                      <span className="truncate">{cal.name}</span>
                      {cal.owner_name && (
                        <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                          · {cal.owner_name}
                        </span>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>
    </aside>
  );
}
