import { ClockFormat } from "../types/appearance";
import { CalendarEvent, VISIBILITY_BADGES, VISIBILITY_LABELS } from "../types/calendar";
import { toLocalDateInput } from "../utils/date";

interface AgendaViewProps {
  days: Date[];
  eventsByDay: Map<string, CalendarEvent[]>;
  clockFormat: ClockFormat;
  onSelectEvent: (ev: CalendarEvent) => void;
  onCreateOnDay: (day: Date) => void;
}

function formatAgendaTime(ev: CalendarEvent, clockFormat: ClockFormat): string {
  if (ev.all_day) return "All day";
  const start = new Date(ev.start_at);
  const end = new Date(ev.end_at);
  const opts: Intl.DateTimeFormatOptions = {
    hour: clockFormat === "24h" ? "2-digit" : "numeric",
    minute: "2-digit",
    hour12: clockFormat === "12h",
  };
  return `${start.toLocaleTimeString([], opts)} – ${end.toLocaleTimeString([], opts)}`;
}

export function AgendaView({ days, eventsByDay, clockFormat, onSelectEvent, onCreateOnDay }: AgendaViewProps) {
  const nonEmptyDays = days.filter((day) => (eventsByDay.get(toLocalDateInput(day))?.length ?? 0) > 0);
  const todayKey = toLocalDateInput(new Date());

  return (
    <div
      data-view-mode="agenda"
      className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl divide-y divide-[var(--border-subtle)]/70 overflow-hidden"
    >
      {nonEmptyDays.length === 0 ? (
        <div className="p-10 text-center space-y-2">
          <p className="text-sm text-[var(--text-muted)]">No events scheduled in this range.</p>
          <button
            type="button"
            onClick={() => onCreateOnDay(days[0] ?? new Date())}
            className="px-3 py-1.5 text-xs font-medium bg-[var(--accent)] text-white rounded-lg hover:opacity-90"
          >
            + Schedule Event
          </button>
        </div>
      ) : (
        nonEmptyDays.map((day) => {
          const key = toLocalDateInput(day);
          const dayEvents = eventsByDay.get(key) ?? [];
          const isToday = key === todayKey;

          return (
            <div key={key} className="p-4 flex flex-col sm:flex-row gap-3 sm:gap-6">
              <div className="sm:w-40 shrink-0 flex sm:flex-col items-baseline sm:items-start gap-2 sm:gap-0.5">
                <span
                  className={`text-xs font-semibold uppercase tracking-wider ${
                    isToday ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                  }`}
                >
                  {day.toLocaleDateString(undefined, { weekday: "short" })}
                </span>
                <span className="text-sm font-medium text-[var(--text-primary)]">
                  {day.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                </span>
              </div>

              <div className="flex-1 space-y-2">
                {dayEvents.map((ev) => {
                  const accent = ev.color || ev.calendar_color;
                  return (
                    <button
                      key={`${ev.id}-${ev.start_at}`}
                      type="button"
                      onClick={() => onSelectEvent(ev)}
                      style={accent ? { borderLeftColor: accent, borderLeftWidth: "3px" } : undefined}
                      className="w-full text-left border border-[var(--border-subtle)] rounded-lg p-3 hover:bg-[var(--bg-elevated)]/60 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-sm text-[var(--text-primary)] truncate">{ev.title}</div>
                        <div className="text-xs text-[var(--text-muted)] truncate">
                          {formatAgendaTime(ev, clockFormat)}
                          {ev.location ? ` · ${ev.location}` : ""}
                          {ev.owner_name ? ` · ${ev.owner_name}` : ""}
                        </div>
                      </div>
                      <span className={`text-xs px-2 py-0.5 rounded-full shrink-0 ${VISIBILITY_BADGES[ev.visibility]}`}>
                        {VISIBILITY_LABELS[ev.visibility]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
