import { FormEvent, ReactNode, RefObject, useMemo, useState } from "react";
import { Calendar } from "../types/calendar";
import { ParsedQuickAdd, QuickAddTokenKind, parseQuickAdd } from "../utils/quickAddParser";

interface QuickAddBarProps {
  calendars: Calendar[];
  anchorDate: Date;
  inputRef?: RefObject<HTMLInputElement | null>;
  onCreateEvent: (parsed: ParsedQuickAdd) => Promise<void>;
  onCreateTask: (parsed: ParsedQuickAdd) => Promise<void>;
}

const CHIP_STYLES: Record<QuickAddTokenKind, string> = {
  intent: "bg-amber-100 text-amber-900 border-amber-200",
  date: "bg-sky-100 text-sky-900 border-sky-200",
  time: "bg-indigo-100 text-indigo-900 border-indigo-200",
  duration: "bg-violet-100 text-violet-900 border-violet-200",
  recurrence: "bg-emerald-100 text-emerald-900 border-emerald-200",
  calendar: "bg-teal-100 text-teal-900 border-teal-200",
  location: "bg-rose-100 text-rose-900 border-rose-200",
};

export function QuickAddBar({
  calendars,
  anchorDate,
  inputRef,
  onCreateEvent,
  onCreateTask,
}: QuickAddBarProps) {
  const [value, setValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = useMemo(
    () => parseQuickAdd(value, { referenceDate: anchorDate, calendars }),
    [value, anchorDate, calendars],
  );

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!parsed.title.trim() || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      if (parsed.intent === "task") {
        await onCreateTask(parsed);
      } else {
        await onCreateEvent(parsed);
      }
      setValue("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create item");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl px-4 py-3 space-y-2"
      aria-label="Quick add"
    >
      <div className="flex items-center gap-2">
        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (error) setError(null);
          }}
          placeholder='Quick add: "Design review tomorrow 2pm-3pm #Work @Studio" or "todo: Call dentist"'
          aria-label="Quick add event or task"
          className="flex-1 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
        />
        <button
          type="submit"
          disabled={!parsed.title.trim() || submitting}
          className="px-3.5 py-1.5 text-sm font-medium rounded-lg bg-[var(--accent)] text-white hover:opacity-90 disabled:opacity-40 shrink-0"
        >
          {submitting ? "Adding…" : parsed.intent === "task" ? "Add Task" : "Add Event"}
        </button>
      </div>

      {value.trim().length > 0 && (
        <div className="space-y-1.5">
          {parsed.spans.length > 0 && (
            <div
              className="text-xs text-[var(--text-secondary)] font-mono flex flex-wrap items-center gap-0.5"
              aria-label="Quick add highlighted spans"
            >
              {(() => {
                const nodes: ReactNode[] = [];
                let cursor = 0;
                parsed.spans.forEach((span, idx) => {
                  if (span.start > cursor) {
                    nodes.push(<span key={`txt-${idx}`}>{value.slice(cursor, span.start)}</span>);
                  }
                  nodes.push(
                    <mark
                      key={`hl-${span.kind}-${span.start}`}
                      className={`px-1 rounded border ${CHIP_STYLES[span.kind]}`}
                    >
                      {value.slice(span.start, span.end)}
                    </mark>,
                  );
                  cursor = span.end;
                });
                if (cursor < value.length) {
                  nodes.push(<span key="txt-tail">{value.slice(cursor)}</span>);
                }
                return nodes;
              })()}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="Quick add preview">
            {parsed.title && (
              <span className="px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] font-medium">
                Title: {parsed.title}
              </span>
            )}
            {parsed.spans.map((span, idx) => (
              <span
                key={`${span.kind}-${span.start}-${idx}`}
                data-chip-kind={span.kind}
                className={`px-2 py-0.5 rounded-md border font-medium ${CHIP_STYLES[span.kind]}`}
              >
                {span.label}
              </span>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="text-xs text-rose-700" role="alert">
          {error}
        </div>
      )}
    </form>
  );
}
