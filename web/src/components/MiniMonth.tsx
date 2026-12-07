import { useEffect, useMemo, useState } from "react";
import { WeekStartDay, weekStartDayToIndex } from "../types/appearance";

interface MiniMonthProps {
  anchorDate: Date;
  onSelectDate: (date: Date) => void;
  weekStartDay?: WeekStartDay;
}

const MINI_WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"];

export function MiniMonth({ anchorDate, onSelectDate, weekStartDay = "sunday" }: MiniMonthProps) {
  const [viewMonth, setViewMonth] = useState(() => new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1));
  const startDayIdx = weekStartDayToIndex(weekStartDay);

  useEffect(() => {
    setViewMonth(new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1));
  }, [anchorDate]);

  const cells = useMemo(() => {
    const first = new Date(viewMonth.getFullYear(), viewMonth.getMonth(), 1);
    const offset = (first.getDay() - startDayIdx + 7) % 7;
    const start = new Date(first);
    start.setDate(first.getDate() - offset);
    return Array.from({ length: 42 }, (_, idx) => {
      const d = new Date(start);
      d.setDate(start.getDate() + idx);
      return d;
    });
  }, [viewMonth, startDayIdx]);

  const weekdayLabels = useMemo(
    () => Array.from({ length: 7 }, (_, i) => MINI_WEEKDAYS[(startDayIdx + i) % 7]),
    [startDayIdx],
  );

  const monthLabel = viewMonth.toLocaleDateString(undefined, { month: "short", year: "numeric" });
  const todayKey = new Date().toDateString();
  const anchorKey = anchorDate.toDateString();

  return (
    <section aria-label="Mini month" className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          {monthLabel}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Previous mini month"
            onClick={() => setViewMonth((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1))}
            className="px-1.5 py-0.5 text-xs rounded hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
          >
            ‹
          </button>
          <button
            type="button"
            aria-label="Next mini month"
            onClick={() => setViewMonth((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1))}
            className="px-1.5 py-0.5 text-xs rounded hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
          >
            ›
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 text-center text-[10px] font-medium text-[var(--text-muted)]">
        {weekdayLabels.map((d, i) => (
          <div key={i} className="py-0.5">
            {d}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-0.5 text-center">
        {cells.map((day) => {
          const inMonth = day.getMonth() === viewMonth.getMonth();
          const isSelected = day.toDateString() === anchorKey;
          const isToday = day.toDateString() === todayKey;
          return (
            <button
              key={day.toISOString()}
              type="button"
              onClick={() => onSelectDate(day)}
              className={`h-6 w-6 mx-auto rounded-full text-[11px] flex items-center justify-center transition-colors ${
                isSelected
                  ? "bg-[var(--accent)] text-white font-semibold"
                  : isToday
                    ? "bg-[var(--accent-soft)] text-[var(--accent)] font-semibold"
                    : inMonth
                      ? "text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
                      : "text-[var(--text-muted)]/60 hover:bg-[var(--bg-elevated)]"
              }`}
            >
              {day.getDate()}
            </button>
          );
        })}
      </div>
    </section>
  );
}
