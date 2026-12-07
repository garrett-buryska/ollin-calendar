import { useEffect, useMemo, useRef, useState } from "react";
import { AppearanceProfile, ClockFormat } from "../types/appearance";
import { BusyBlock, CalendarEvent, CalendarMember, CalendarMode, CalendarTask, VISIBILITY_BADGES } from "../types/calendar";
import { pad2, toLocalDateInput, formatEventTimeRange } from "../utils/date";

const HOUR_HEIGHT = 48;
const SNAP_MINUTES = 15;
const HOURS = Array.from({ length: 24 }, (_, i) => i);

const SECONDARY_TIMEZONES = [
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

interface TimeGridViewProps {
  mode: Extract<CalendarMode, "day" | "3day" | "work_week" | "week">;
  days: Date[];
  events: CalendarEvent[];
  busyBlocks?: BusyBlock[];
  currentMember: CalendarMember;
  appearance: AppearanceProfile;
  secondaryTimezone: string;
  onChangeSecondaryTimezone: (tz: string) => void;
  onSelectEvent: (ev: CalendarEvent) => void;
  onDragCreate: (start: Date, end: Date) => void;
  onUpdateEventTime: (ev: CalendarEvent, start: Date, end: Date) => Promise<void>;
  tasks?: CalendarTask[];
  draggingTask?: CalendarTask | null;
  onScheduleTask?: (taskId: string, start: Date, end: Date) => Promise<void>;
  onUpdateTaskTime?: (task: CalendarTask, start: Date, end: Date) => Promise<void>;
  onToggleTaskComplete?: (task: CalendarTask) => Promise<void>;
}

type DragState =
  | {
      kind: "create";
      dayIndex: number;
      anchorMinutes: number;
      currentMinutes: number;
    }
  | {
      kind: "move";
      event: CalendarEvent;
      originDayIndex: number;
      currentDayIndex: number;
      pointerOffsetMinutes: number;
      durationMinutes: number;
      startMinutes: number;
      moved: boolean;
    }
  | {
      kind: "resize";
      event: CalendarEvent;
      dayIndex: number;
      startMinutes: number;
      endMinutes: number;
      moved: boolean;
    }
  | {
      kind: "move_task";
      task: CalendarTask;
      originDayIndex: number;
      currentDayIndex: number;
      pointerOffsetMinutes: number;
      durationMinutes: number;
      startMinutes: number;
      moved: boolean;
    }
  | {
      kind: "resize_task";
      task: CalendarTask;
      dayIndex: number;
      startMinutes: number;
      endMinutes: number;
      moved: boolean;
    };

function parseMinutesOfDay(hhmm: string, fallback: number): number {
  const [h, m] = hhmm.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return fallback;
  return h * 60 + m;
}

function clampMinutes(mins: number, min = 0, max = 24 * 60): number {
  if (!Number.isFinite(mins)) return min;
  return Math.max(min, Math.min(max, mins));
}

function snapMinutes(mins: number): number {
  return Math.round(mins / SNAP_MINUTES) * SNAP_MINUTES;
}

function formatHourLabel(hour: number, clockFormat: ClockFormat): string {
  if (clockFormat === "24h") return `${pad2(hour)}:00`;
  if (hour === 0) return "12 AM";
  if (hour < 12) return `${hour} AM`;
  if (hour === 12) return "12 PM";
  return `${hour - 12} PM`;
}

function formatSecondaryHour(hour: number, timezone: string, clockFormat: ClockFormat, refDay: Date): string {
  const ref = new Date(refDay.getFullYear(), refDay.getMonth(), refDay.getDate(), hour, 0, 0, 0);
  try {
    return ref.toLocaleTimeString([], {
      timeZone: timezone,
      hour: clockFormat === "24h" ? "2-digit" : "numeric",
      minute: "2-digit",
      hour12: clockFormat === "12h",
    });
  } catch {
    return `${pad2(hour)}:00`;
  }
}

function dateFromDayAndMinutes(day: Date, minutes: number): Date {
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, 0, 0, 0);
  d.setMinutes(minutes);
  return d;
}

function isSameLocalDay(iso: string, day: Date): boolean {
  const s = new Date(iso);
  return (
    s.getFullYear() === day.getFullYear() &&
    s.getMonth() === day.getMonth() &&
    s.getDate() === day.getDate()
  );
}

function eventStartsOnDay(ev: CalendarEvent, day: Date): boolean {
  return isSameLocalDay(ev.start_at, day);
}

function allDaySpansDay(ev: CalendarEvent, day: Date): boolean {
  if (!ev.all_day) return false;
  const dayUTC = `${day.getFullYear()}-${pad2(day.getMonth() + 1)}-${pad2(day.getDate())}`;
  const startUTC = new Date(ev.start_at).toISOString().slice(0, 10);
  const endUTC = new Date(ev.end_at).toISOString().slice(0, 10);
  return dayUTC >= startUTC && dayUTC <= endUTC;
}

export function TimeGridView({
  mode,
  days,
  events,
  busyBlocks = [],
  currentMember,
  appearance,
  secondaryTimezone,
  onChangeSecondaryTimezone,
  onSelectEvent,
  onDragCreate,
  onUpdateEventTime,
  tasks = [],
  draggingTask = null,
  onScheduleTask,
  onUpdateTaskTime,
  onToggleTaskComplete,
}: TimeGridViewProps) {
  const [now, setNow] = useState(() => new Date());
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [dropPreview, setDropPreview] = useState<{ dayIndex: number; startMinutes: number; durationMinutes: number } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const gridBodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const workStartMin = useMemo(() => parseMinutesOfDay(appearance.working_hours_start, 9 * 60), [appearance.working_hours_start]);
  const workEndMin = useMemo(() => parseMinutesOfDay(appearance.working_hours_end, 17 * 60), [appearance.working_hours_end]);

  const todayKey = toLocalDateInput(now);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  const localTimezone = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "Local";
    } catch {
      return "Local";
    }
  }, []);

  const timedEventsByDay = useMemo(() => {
    return days.map((day) => events.filter((ev) => !ev.all_day && eventStartsOnDay(ev, day)));
  }, [days, events]);

  const timeBlocksByDay = useMemo(() => {
    return days.map((day) =>
      tasks.filter((t) => Boolean(t.scheduled_start && t.scheduled_end && isSameLocalDay(t.scheduled_start, day))),
    );
  }, [days, tasks]);

  const allDayEventsByDay = useMemo(() => {
    return days.map((day) => events.filter((ev) => allDaySpansDay(ev, day)));
  }, [days, events]);

  const allDayBusyByDay = useMemo(() => {
    return days.map((day) => {
      const dayUTC = `${day.getFullYear()}-${pad2(day.getMonth() + 1)}-${pad2(day.getDate())}`;
      return busyBlocks.filter((b) => {
        if (!b.all_day) return false;
        const startUTC = b.start_at.slice(0, 10);
        const endUTC = b.end_at.slice(0, 10);
        return dayUTC >= startUTC && dayUTC <= endUTC;
      });
    });
  }, [days, busyBlocks]);

  const hasAllDayEvents =
    allDayEventsByDay.some((list) => list.length > 0) || allDayBusyByDay.some((list) => list.length > 0);

  function updateDrag(next: DragState | null) {
    dragRef.current = next;
    setDragState(next);
  }

  function pointerToGridCoords(
    clientX: number,
    clientY: number,
    fallbackDayIndex: number,
    maxMinutes = 24 * 60 - SNAP_MINUTES,
  ): { dayIndex: number; minutes: number } {
    const el = gridBodyRef.current;
    if (!el) return { dayIndex: fallbackDayIndex, minutes: 9 * 60 };
    const rect = el.getBoundingClientRect();
    const safeY = Number.isFinite(clientY) ? clientY : rect.top + 9 * HOUR_HEIGHT;
    const relY = rect.height > 0 ? safeY - rect.top : safeY;
    const minutes = clampMinutes(snapMinutes((relY / HOUR_HEIGHT) * 60), 0, maxMinutes);

    let dayIndex = fallbackDayIndex;
    if (rect.width > 0 && days.length > 1 && Number.isFinite(clientX)) {
      const colWidth = rect.width / days.length;
      const idx = Math.floor((clientX - rect.left) / colWidth);
      dayIndex = Math.max(0, Math.min(days.length - 1, idx));
    }
    return { dayIndex, minutes };
  }

  useEffect(() => {
    function handleMouseMove(e: MouseEvent) {
      const cur = dragRef.current;
      if (!cur) return;
      const fallbackDay = cur.kind === "move" || cur.kind === "move_task" ? cur.currentDayIndex : cur.dayIndex;
      const maxM = cur.kind === "resize" || cur.kind === "resize_task" ? 24 * 60 : 24 * 60 - SNAP_MINUTES;
      const { dayIndex, minutes } = pointerToGridCoords(e.clientX, e.clientY, fallbackDay, maxM);

      if (cur.kind === "create") {
        updateDrag({ ...cur, currentMinutes: clampMinutes(minutes + SNAP_MINUTES, SNAP_MINUTES, 24 * 60) });
      } else if (cur.kind === "move" || cur.kind === "move_task") {
        const nextStart = clampMinutes(snapMinutes(minutes - cur.pointerOffsetMinutes), 0, 24 * 60 - cur.durationMinutes);
        const moved = nextStart !== cur.startMinutes || dayIndex !== cur.originDayIndex || cur.moved;
        updateDrag({ ...cur, currentDayIndex: dayIndex, startMinutes: nextStart, moved });
      } else if (cur.kind === "resize" || cur.kind === "resize_task") {
        const nextEnd = clampMinutes(snapMinutes(minutes), cur.startMinutes + SNAP_MINUTES, 24 * 60);
        const moved = nextEnd !== cur.endMinutes || cur.moved;
        updateDrag({ ...cur, endMinutes: nextEnd, moved });
      }
    }

    function handleMouseUp() {
      const cur = dragRef.current;
      if (!cur) return;
      updateDrag(null);

      if (cur.kind === "create") {
        const day = days[cur.dayIndex];
        const minM = Math.min(cur.anchorMinutes, cur.currentMinutes);
        const maxM = Math.max(cur.anchorMinutes, cur.currentMinutes);
        const endM = maxM > minM ? maxM : clampMinutes(minM + 60, SNAP_MINUTES, 24 * 60);
        onDragCreate(dateFromDayAndMinutes(day, minM), dateFromDayAndMinutes(day, endM));
      } else if (cur.kind === "move") {
        if (!cur.moved) {
          onSelectEvent(cur.event);
          return;
        }
        const targetDay = days[cur.currentDayIndex];
        const newStart = dateFromDayAndMinutes(targetDay, cur.startMinutes);
        const newEnd = dateFromDayAndMinutes(targetDay, cur.startMinutes + cur.durationMinutes);
        void onUpdateEventTime(cur.event, newStart, newEnd);
      } else if (cur.kind === "resize") {
        if (!cur.moved) return;
        const day = days[cur.dayIndex];
        const newStart = dateFromDayAndMinutes(day, cur.startMinutes);
        const newEnd = dateFromDayAndMinutes(day, cur.endMinutes);
        void onUpdateEventTime(cur.event, newStart, newEnd);
      } else if (cur.kind === "move_task") {
        if (!cur.moved) return;
        const targetDay = days[cur.currentDayIndex];
        const newStart = dateFromDayAndMinutes(targetDay, cur.startMinutes);
        const newEnd = dateFromDayAndMinutes(targetDay, cur.startMinutes + cur.durationMinutes);
        void onUpdateTaskTime?.(cur.task, newStart, newEnd);
      } else if (cur.kind === "resize_task") {
        if (!cur.moved) return;
        const day = days[cur.dayIndex];
        const newStart = dateFromDayAndMinutes(day, cur.startMinutes);
        const newEnd = dateFromDayAndMinutes(day, cur.endMinutes);
        void onUpdateTaskTime?.(cur.task, newStart, newEnd);
      }
    }

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  });

  const railColsClass = secondaryTimezone ? "grid-cols-[3.5rem_3.5rem_1fr]" : "grid-cols-[3.5rem_1fr]";

  return (
    <div
      data-view-mode={mode}
      data-working-hours={`${appearance.working_hours_start}-${appearance.working_hours_end}`}
      className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl overflow-hidden flex flex-col"
    >
      {/* Top header with timezone selector and day labels */}
      <div className={`grid ${railColsClass} border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70`}>
        <div className="p-1.5 border-r border-[var(--border-subtle)]/70 flex flex-col justify-center items-center gap-1">
          <span className="text-[10px] font-medium text-[var(--text-muted)] truncate max-w-full" title={localTimezone}>
            {localTimezone.split("/").pop()?.replace(/_/g, " ")}
          </span>
          <select
            aria-label="Secondary timezone"
            value={secondaryTimezone}
            onChange={(e) => onChangeSecondaryTimezone(e.target.value)}
            className="w-full text-[10px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded px-0.5 py-0.5 text-[var(--text-secondary)]"
          >
            <option value="">2nd TZ</option>
            {SECONDARY_TIMEZONES.map((tz) => (
              <option key={tz} value={tz}>
                {tz.split("/").pop()?.replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </div>

        {secondaryTimezone && (
          <div className="p-1.5 border-r border-[var(--border-subtle)]/70 flex items-center justify-center text-[10px] font-medium text-[var(--text-muted)] truncate">
            {secondaryTimezone.split("/").pop()?.replace(/_/g, " ")}
          </div>
        )}

        <div className="grid" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
          {days.map((day) => {
            const key = toLocalDateInput(day);
            const isToday = key === todayKey;
            return (
              <div
                key={key}
                data-weekday-header
                className="px-2 py-2 text-center border-r last:border-r-0 border-[var(--border-subtle)]/60"
              >
                <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                  {day.toLocaleDateString(undefined, { weekday: "short" })}
                </div>
                <div
                  className={`inline-flex items-center justify-center h-6 w-6 rounded-full text-xs font-semibold mt-0.5 ${
                    isToday ? "bg-[var(--accent)] text-white" : "text-[var(--text-primary)]"
                  }`}
                >
                  {day.getDate()}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* All-day events strip */}
      {hasAllDayEvents && (
        <div className={`grid ${railColsClass} border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50`}>
          <div className="px-1.5 py-1 text-[10px] text-[var(--text-muted)] border-r border-[var(--border-subtle)]/70 flex items-center justify-end">
            All day
          </div>
          {secondaryTimezone && <div className="border-r border-[var(--border-subtle)]/70" />}
          <div className="grid" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
            {days.map((day, idx) => (
              <div key={toLocalDateInput(day)} className="p-1 space-y-1 border-r last:border-r-0 border-[var(--border-subtle)]/60">
                {allDayEventsByDay[idx].map((ev) => {
                  const accent = ev.color || ev.calendar_color;
                  return (
                    <button
                      key={`${ev.id}-${ev.start_at}`}
                      type="button"
                      onClick={() => onSelectEvent(ev)}
                      style={accent ? { borderLeftColor: accent, borderLeftWidth: "3px" } : undefined}
                      className={`w-full text-left text-xs px-1.5 py-0.5 rounded truncate block ${VISIBILITY_BADGES[ev.visibility]}`}
                    >
                      {ev.title}
                    </button>
                  );
                })}
                {allDayBusyByDay[idx].map((block, bIdx) => (
                  <div
                    key={`${block.member_id}-${block.start_at}-${bIdx}`}
                    data-testid="busy-block"
                    className="w-full text-left text-[10px] font-medium px-1.5 py-0.5 rounded truncate text-[var(--text-secondary)] bg-stone-500/15 border border-dashed border-stone-400/70"
                  >
                    Busy · {block.member_name || "Household"}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Scrollable 24-hour time grid */}
      <div className="overflow-y-auto max-h-[680px]">
        <div className={`grid ${railColsClass} relative`}>
          {/* Primary hour rail */}
          <div className="border-r border-[var(--border-subtle)]/70 select-none">
            {HOURS.map((h) => (
              <div
                key={h}
                style={{ height: `${HOUR_HEIGHT}px` }}
                className="pr-1.5 text-right text-[10px] text-[var(--text-muted)] -mt-1.5"
              >
                {h > 0 ? formatHourLabel(h, appearance.clock_format) : ""}
              </div>
            ))}
          </div>

          {/* Optional secondary timezone rail */}
          {secondaryTimezone && (
            <div data-testid="secondary-timezone-rail" className="border-r border-[var(--border-subtle)]/70 select-none bg-[var(--bg-elevated)]/30">
              {HOURS.map((h) => (
                <div
                  key={h}
                  style={{ height: `${HOUR_HEIGHT}px` }}
                  className="pr-1 text-right text-[10px] text-[var(--text-muted)] -mt-1.5"
                >
                  {h > 0 ? formatSecondaryHour(h, secondaryTimezone, appearance.clock_format, days[0] ?? now) : ""}
                </div>
              ))}
            </div>
          )}

          {/* Day columns */}
          <div
            ref={gridBodyRef}
            className="grid relative select-none"
            style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
          >
            {days.map((day, dayIndex) => {
              const key = toLocalDateInput(day);
              const isToday = key === todayKey;
              const isWeekend = day.getDay() === 0 || day.getDay() === 6;
              const dimmedWeekend = appearance.dim_weekends && isWeekend;
              const dayTimedEvents = timedEventsByDay[dayIndex];
              const dayTimeBlocks = timeBlocksByDay[dayIndex];

              return (
                <div
                  key={key}
                  data-day-column={key}
                  data-weekend={isWeekend ? "true" : "false"}
                  onDragOver={(e) => {
                    if (!onScheduleTask) return;
                    e.preventDefault();
                    const { minutes } = pointerToGridCoords(e.clientX, e.clientY, dayIndex);
                    const duration = draggingTask?.duration_minutes ?? 30;
                    setDropPreview({
                      dayIndex,
                      startMinutes: clampMinutes(minutes, 0, 24 * 60 - SNAP_MINUTES),
                      durationMinutes: Math.max(SNAP_MINUTES, duration),
                    });
                  }}
                  onDragLeave={() => {
                    setDropPreview((prev) => (prev?.dayIndex === dayIndex ? null : prev));
                  }}
                  onDrop={(e) => {
                    if (!onScheduleTask) return;
                    e.preventDefault();
                    setDropPreview(null);
                    let taskId = draggingTask?.id ?? "";
                    let duration = draggingTask?.duration_minutes ?? 30;
                    const rawJson = e.dataTransfer?.getData("application/x-ollin-task");
                    if (rawJson) {
                      try {
                        const parsed = JSON.parse(rawJson) as { id?: string; duration_minutes?: number };
                        if (parsed.id) taskId = parsed.id;
                        if (parsed.duration_minutes) duration = parsed.duration_minutes;
                      } catch {
                        // Ignore malformed drag payload
                      }
                    } else if (!taskId) {
                      taskId = e.dataTransfer?.getData("text/plain") ?? "";
                    }
                    if (!taskId) return;
                    const { minutes } = pointerToGridCoords(e.clientX, e.clientY, dayIndex);
                    const startMin = clampMinutes(minutes, 0, 24 * 60 - SNAP_MINUTES);
                    const endMin = clampMinutes(startMin + Math.max(SNAP_MINUTES, duration), startMin + SNAP_MINUTES, 24 * 60);
                    void onScheduleTask(taskId, dateFromDayAndMinutes(day, startMin), dateFromDayAndMinutes(day, endMin));
                  }}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    const { minutes } = pointerToGridCoords(e.clientX, e.clientY, dayIndex);
                    updateDrag({
                      kind: "create",
                      dayIndex,
                      anchorMinutes: minutes,
                      currentMinutes: clampMinutes(minutes + SNAP_MINUTES, SNAP_MINUTES, 24 * 60),
                    });
                  }}
                  className={`relative border-r last:border-r-0 border-[var(--border-subtle)]/70 ${
                    dimmedWeekend ? "bg-[var(--bg-elevated)]/35" : ""
                  }`}
                  style={{ height: `${24 * HOUR_HEIGHT}px` }}
                >
                  {/* Hour slots */}
                  {HOURS.map((h) => {
                    const isWorking = h * 60 >= workStartMin && h * 60 < workEndMin;
                    return (
                      <div
                        key={h}
                        data-hour={h}
                        data-working-hour={isWorking ? "true" : "false"}
                        style={{ height: `${HOUR_HEIGHT}px` }}
                        className={`border-b border-[var(--border-subtle)]/40 ${
                          isWorking ? "" : "bg-[var(--bg-elevated)]/40"
                        }`}
                      />
                    );
                  })}

                  {/* Live current-time indicator */}
                  {isToday && (
                    <div
                      data-testid="current-time-indicator"
                      style={{ top: `${(nowMinutes / 60) * HOUR_HEIGHT}px` }}
                      className="absolute inset-x-0 z-20 pointer-events-none flex items-center"
                    >
                      <span className="h-2 w-2 rounded-full bg-rose-500 -ml-1 shrink-0" />
                      <div className="h-0.5 flex-1 bg-rose-500" />
                    </div>
                  )}

                  {/* Drag-to-create ghost preview */}
                  {dragState?.kind === "create" && dragState.dayIndex === dayIndex && (
                    <div
                      data-testid="drag-create-preview"
                      style={{
                        top: `${(Math.min(dragState.anchorMinutes, dragState.currentMinutes) / 60) * HOUR_HEIGHT}px`,
                        height: `${Math.max(
                          12,
                          ((Math.abs(dragState.currentMinutes - dragState.anchorMinutes) || 15) / 60) * HOUR_HEIGHT,
                        )}px`,
                      }}
                      className="absolute inset-x-1 z-10 rounded-md bg-[var(--accent)]/20 border border-[var(--accent)] pointer-events-none"
                    />
                  )}

                  {/* Task drop-to-schedule preview */}
                  {dropPreview && dropPreview.dayIndex === dayIndex && (
                    <div
                      data-testid="task-drop-preview"
                      style={{
                        top: `${(dropPreview.startMinutes / 60) * HOUR_HEIGHT}px`,
                        height: `${Math.max(18, (dropPreview.durationMinutes / 60) * HOUR_HEIGHT)}px`,
                      }}
                      className="absolute inset-x-1 z-20 rounded-md border-2 border-dashed border-[var(--accent)] bg-[var(--accent)]/15 pointer-events-none"
                    />
                  )}

                  {/* Anonymized Household Free/Busy overlay blocks */}
                  {busyBlocks
                    .filter((b) => !b.all_day && toLocalDateInput(new Date(b.start_at)) === key)
                    .map((block, idx) => {
                      const bStart = new Date(block.start_at);
                      const bEnd = new Date(block.end_at);
                      const startMin = bStart.getHours() * 60 + bStart.getMinutes();
                      const durationMin = Math.max(15, Math.round((bEnd.getTime() - bStart.getTime()) / 60_000));
                      const topPx = (startMin / 60) * HOUR_HEIGHT;
                      const heightPx = Math.max(18, (durationMin / 60) * HOUR_HEIGHT);
                      return (
                        <div
                          key={`${block.member_id}-${block.start_at}-${idx}`}
                          data-testid="busy-block"
                          style={{ top: `${topPx}px`, height: `${heightPx}px` }}
                          className="absolute inset-x-1 z-[5] rounded-md px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] bg-stone-500/15 border border-dashed border-stone-400/70 pointer-events-none truncate"
                        >
                          Busy · {block.member_name || "Household"}
                        </div>
                      );
                    })}

                  {/* Timed Events */}
                  {dayTimedEvents.map((ev) => {
                    const start = new Date(ev.start_at);
                    const end = new Date(ev.end_at);
                    const baseStartMin = start.getHours() * 60 + start.getMinutes();
                    const baseDurationMin = Math.max(15, Math.round((end.getTime() - start.getTime()) / 60_000));

                    const isMovingThis = dragState?.kind === "move" && dragState.event.id === ev.id;
                    const isResizingThis = dragState?.kind === "resize" && dragState.event.id === ev.id;

                    if (isMovingThis && dragState.currentDayIndex !== dayIndex) {
                      return null;
                    }

                    const displayStartMin = isMovingThis ? dragState.startMinutes : baseStartMin;
                    const displayDurationMin = isResizingThis
                      ? Math.max(15, dragState.endMinutes - dragState.startMinutes)
                      : baseDurationMin;

                    const topPx = (displayStartMin / 60) * HOUR_HEIGHT;
                    const heightPx = Math.max(24, (displayDurationMin / 60) * HOUR_HEIGHT);
                    const accent = ev.color || ev.calendar_color;
                    const canEdit = ev.owner_id === currentMember.id || ev.visibility === "household_edit";

                    return (
                      <div
                        key={`${ev.id}-${ev.start_at}`}
                        data-event-id={ev.id}
                        role="button"
                        tabIndex={0}
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onSelectEvent(ev);
                          }
                        }}
                        onMouseDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          if (!canEdit) {
                            onSelectEvent(ev);
                            return;
                          }
                          const { minutes } = pointerToGridCoords(e.clientX, e.clientY, dayIndex);
                          updateDrag({
                            kind: "move",
                            event: ev,
                            originDayIndex: dayIndex,
                            currentDayIndex: dayIndex,
                            pointerOffsetMinutes: Math.max(0, minutes - baseStartMin),
                            durationMinutes: baseDurationMin,
                            startMinutes: baseStartMin,
                            moved: false,
                          });
                        }}
                        style={{
                          top: `${topPx}px`,
                          height: `${heightPx}px`,
                          ...(accent ? { borderLeftColor: accent, borderLeftWidth: "3px" } : {}),
                        }}
                        className={`absolute inset-x-1 z-10 rounded-md border border-[var(--border-subtle)] px-1.5 py-1 text-left overflow-hidden shadow-xs ${
                          canEdit ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
                        } ${VISIBILITY_BADGES[ev.visibility]}`}
                      >
                        <div className="text-xs font-medium truncate">{ev.title}</div>
                        <div className="text-[10px] opacity-80 truncate">
                          {formatEventTimeRange(ev.start_at, ev.end_at, ev.all_day, appearance.clock_format)}
                          {ev.location ? ` · ${ev.location}` : ""}
                        </div>
                        {canEdit && (
                          <div
                            data-testid={`resize-handle-${ev.id}`}
                            aria-label={`Resize ${ev.title}`}
                            onMouseDown={(e) => {
                              if (e.button !== 0) return;
                              e.stopPropagation();
                              updateDrag({
                                kind: "resize",
                                event: ev,
                                dayIndex,
                                startMinutes: baseStartMin,
                                endMinutes: baseStartMin + baseDurationMin,
                                moved: false,
                              });
                            }}
                            className="absolute inset-x-0 bottom-0 h-2 cursor-ns-resize hover:bg-black/10"
                          />
                        )}
                      </div>
                    );
                  })}

                  {/* Moving event preview when dragged into this column from another column */}
                  {dragState?.kind === "move" &&
                    dragState.currentDayIndex === dayIndex &&
                    dragState.originDayIndex !== dayIndex && (
                      <div
                        style={{
                          top: `${(dragState.startMinutes / 60) * HOUR_HEIGHT}px`,
                          height: `${Math.max(24, (dragState.durationMinutes / 60) * HOUR_HEIGHT)}px`,
                        }}
                        className="absolute inset-x-1 z-20 rounded-md border-2 border-[var(--accent)] bg-[var(--accent)]/15 px-1.5 py-1 text-xs font-medium pointer-events-none"
                      >
                        {dragState.event.title}
                      </div>
                    )}

                  {/* Scheduled Task Time Blocks */}
                  {dayTimeBlocks.map((task) => {
                    const start = new Date(task.scheduled_start!);
                    const end = new Date(task.scheduled_end!);
                    const baseStartMin = start.getHours() * 60 + start.getMinutes();
                    const baseDurationMin = Math.max(15, Math.round((end.getTime() - start.getTime()) / 60_000));

                    const isMovingThis = dragState?.kind === "move_task" && dragState.task.id === task.id;
                    const isResizingThis = dragState?.kind === "resize_task" && dragState.task.id === task.id;

                    if (isMovingThis && dragState.currentDayIndex !== dayIndex) {
                      return null;
                    }

                    const displayStartMin = isMovingThis ? dragState.startMinutes : baseStartMin;
                    const displayDurationMin = isResizingThis
                      ? Math.max(15, dragState.endMinutes - dragState.startMinutes)
                      : baseDurationMin;

                    const topPx = (displayStartMin / 60) * HOUR_HEIGHT;
                    const heightPx = Math.max(24, (displayDurationMin / 60) * HOUR_HEIGHT);
                    const accent = task.calendar_color || "var(--accent)";

                    return (
                      <div
                        key={`task-block-${task.id}`}
                        data-time-block-id={task.id}
                        onClick={(e) => e.stopPropagation()}
                        onMouseDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          const { minutes } = pointerToGridCoords(e.clientX, e.clientY, dayIndex);
                          updateDrag({
                            kind: "move_task",
                            task,
                            originDayIndex: dayIndex,
                            currentDayIndex: dayIndex,
                            pointerOffsetMinutes: Math.max(0, minutes - baseStartMin),
                            durationMinutes: baseDurationMin,
                            startMinutes: baseStartMin,
                            moved: false,
                          });
                        }}
                        style={{
                          top: `${topPx}px`,
                          height: `${heightPx}px`,
                          borderLeftColor: accent,
                          borderLeftWidth: "3px",
                        }}
                        className={`absolute inset-x-1 z-10 rounded-md border border-dashed border-[var(--accent)]/60 bg-[var(--bg-elevated)] px-1.5 py-1 text-left overflow-hidden shadow-xs cursor-grab active:cursor-grabbing ${
                          task.completed ? "opacity-65" : ""
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            aria-label={`Complete time block ${task.title}`}
                            checked={task.completed}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => void onToggleTaskComplete?.(task)}
                            className="rounded border-stone-300 cursor-pointer shrink-0"
                          />
                          <span className={`text-xs font-medium truncate ${task.completed ? "line-through text-[var(--text-muted)]" : "text-[var(--text-primary)]"}`}>
                            {task.title}
                          </span>
                        </div>
                        <div className="text-[10px] text-[var(--text-secondary)] truncate">
                          {formatEventTimeRange(task.scheduled_start!, task.scheduled_end!, false, appearance.clock_format)}
                        </div>
                        <div
                          data-testid={`resize-task-handle-${task.id}`}
                          aria-label={`Resize ${task.title}`}
                          onMouseDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            updateDrag({
                              kind: "resize_task",
                              task,
                              dayIndex,
                              startMinutes: baseStartMin,
                              endMinutes: baseStartMin + baseDurationMin,
                              moved: false,
                            });
                          }}
                          className="absolute inset-x-0 bottom-0 h-2 cursor-ns-resize hover:bg-black/10"
                        />
                      </div>
                    );
                  })}

                  {/* Moving task preview when dragged into another column */}
                  {dragState?.kind === "move_task" &&
                    dragState.currentDayIndex === dayIndex &&
                    dragState.originDayIndex !== dayIndex && (
                      <div
                        style={{
                          top: `${(dragState.startMinutes / 60) * HOUR_HEIGHT}px`,
                          height: `${Math.max(24, (dragState.durationMinutes / 60) * HOUR_HEIGHT)}px`,
                        }}
                        className="absolute inset-x-1 z-20 rounded-md border-2 border-dashed border-[var(--accent)] bg-[var(--accent)]/15 px-1.5 py-1 text-xs font-medium pointer-events-none"
                      >
                        {dragState.task.title}
                      </div>
                    )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
