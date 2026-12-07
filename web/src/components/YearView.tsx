import { WeekStartDay, rotateWeekdays, weekStartOffset } from "../types/appearance";
import { CalendarEvent } from "../types/calendar";
import { toLocalDateInput } from "../utils/date";

interface YearViewProps {
  year: number;
  weekStartDay: WeekStartDay;
  eventsByDay: Map<string, CalendarEvent[]>;
  onSelectDay: (day: Date) => void;
}

const SHORT_WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"];

export function YearView({ year, weekStartDay, eventsByDay, onSelectDay }: YearViewProps) {
  const headers = rotateWeekdays(SHORT_WEEKDAYS, weekStartDay);
  const todayKey = toLocalDateInput(new Date());

  return (
    <div
      data-view-mode="year"
      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4"
    >
      {Array.from({ length: 12 }, (_, month) => {
        const firstOfMonth = new Date(year, month, 1);
        const offset = weekStartOffset(firstOfMonth, weekStartDay);
        const start = new Date(year, month, 1 - offset);
        const cells = Array.from({ length: 42 }, (_, i) => {
          const d = new Date(start);
          d.setDate(start.getDate() + i);
          return d;
        });

        return (
          <div
            key={month}
            className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-3 space-y-2"
          >
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] px-1">
              {firstOfMonth.toLocaleDateString(undefined, { month: "long" })}
            </h3>
            <div className="grid grid-cols-7 text-center text-[10px] font-medium text-[var(--text-muted)]">
              {headers.map((h, i) => (
                <div key={`${h}-${i}`} className="py-0.5">
                  {h}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-0.5 text-center">
              {cells.map((day) => {
                const key = toLocalDateInput(day);
                const inMonth = day.getMonth() === month;
                const isToday = key === todayKey;
                const hasEvents = (eventsByDay.get(key)?.length ?? 0) > 0;

                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => onSelectDay(day)}
                    className={`h-7 w-7 mx-auto rounded-full text-[11px] flex flex-col items-center justify-center transition-colors relative ${
                      isToday
                        ? "bg-[var(--accent)] text-white font-semibold"
                        : inMonth
                          ? "text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
                          : "text-[var(--text-muted)]/40 hover:bg-[var(--bg-elevated)]"
                    }`}
                  >
                    <span>{day.getDate()}</span>
                    {hasEvents && !isToday && (
                      <span className="h-1 w-1 rounded-full bg-[var(--accent)] absolute bottom-0.5" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
