import {
  AppearanceProfile,
  CURATED_THEMES,
  ClockFormat,
  Density,
  WeekStartDay,
} from "../types/appearance";

interface AppearanceStudioProps {
  open: boolean;
  onClose: () => void;
  profile: AppearanceProfile;
  onChange: (patch: Partial<AppearanceProfile>) => void;
  saving: boolean;
  error: string | null;
}

export function AppearanceStudio({
  open,
  onClose,
  profile,
  onChange,
  saving,
  error,
}: AppearanceStudioProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/40" role="presentation" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Appearance Studio"
        className="w-full max-w-md h-full bg-[var(--bg-surface)] text-[var(--text-primary)] border-l border-[var(--border-subtle)] shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div>
            <h2 className="font-editorial text-lg font-semibold">Appearance Studio</h2>
            <p className="text-xs text-[var(--text-muted)]">
              Customize your theme, typography, density, and cockpit preferences.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close Appearance Studio"
            onClick={onClose}
            className="px-2.5 py-1 text-sm rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {error && (
            <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {error}
            </div>
          )}

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                Curated Themes
              </h3>
              {saving && <span className="text-[11px] text-[var(--text-muted)]">Saving…</span>}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {CURATED_THEMES.map((theme) => {
                const active = profile.theme === theme.id;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onChange({ theme: theme.id })}
                    className={`text-left rounded-xl border p-3 transition-all ${
                      active
                        ? "border-[var(--accent)] ring-2 ring-[var(--accent)]/30 bg-[var(--bg-elevated)]/60"
                        : "border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span className="text-sm font-semibold">{theme.name}</span>
                      <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                        {theme.polarity}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 mb-2">
                      {theme.swatches.map((hex) => (
                        <span
                          key={hex}
                          className="h-4 w-4 rounded-full border border-black/15"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                      <span className="text-[11px] text-[var(--text-muted)] ml-auto">{theme.fontLabel}</span>
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-snug">{theme.description}</p>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              Accent & Density
            </h3>
            <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] p-3.5 bg-[var(--bg-canvas)]/40">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="custom-accent-hex" className="text-xs font-medium text-[var(--text-secondary)]">
                  Custom accent
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="custom-accent-hex"
                    aria-label="Custom accent hex"
                    type="text"
                    placeholder="Theme default"
                    value={profile.accent_color}
                    onChange={(e) => onChange({ accent_color: e.target.value })}
                    className="w-28 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs"
                  />
                  {profile.accent_color && (
                    <button
                      type="button"
                      onClick={() => onChange({ accent_color: "" })}
                      className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] underline"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3">
                <label htmlFor="ui-density" className="text-xs font-medium text-[var(--text-secondary)]">
                  UI density
                </label>
                <select
                  id="ui-density"
                  aria-label="UI density"
                  value={profile.density}
                  onChange={(e) => onChange({ density: e.target.value as Density })}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs"
                >
                  <option value="compact">Compact</option>
                  <option value="comfortable">Comfortable</option>
                  <option value="spacious">Spacious</option>
                </select>
              </div>
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              Time & Grid Preferences
            </h3>
            <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] p-3.5 bg-[var(--bg-canvas)]/40">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="clock-format" className="text-xs font-medium text-[var(--text-secondary)]">
                  Clock format
                </label>
                <select
                  id="clock-format"
                  aria-label="Clock format"
                  value={profile.clock_format}
                  onChange={(e) => onChange({ clock_format: e.target.value as ClockFormat })}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs"
                >
                  <option value="12h">12h</option>
                  <option value="24h">24h</option>
                </select>
              </div>

              <div className="flex items-center justify-between gap-3">
                <label htmlFor="week-start-day" className="text-xs font-medium text-[var(--text-secondary)]">
                  Week starts on
                </label>
                <select
                  id="week-start-day"
                  aria-label="Week starts on"
                  value={profile.week_start_day}
                  onChange={(e) => onChange({ week_start_day: e.target.value as WeekStartDay })}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs"
                >
                  <option value="sunday">Sunday</option>
                  <option value="monday">Monday</option>
                  <option value="saturday">Saturday</option>
                </select>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Working hours</span>
                <div className="flex items-center gap-1.5">
                  <input
                    aria-label="Working hours start"
                    type="time"
                    value={profile.working_hours_start}
                    onChange={(e) => onChange({ working_hours_start: e.target.value })}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs"
                  />
                  <span className="text-xs text-[var(--text-muted)]">–</span>
                  <input
                    aria-label="Working hours end"
                    type="time"
                    value={profile.working_hours_end}
                    onChange={(e) => onChange({ working_hours_end: e.target.value })}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs"
                  />
                </div>
              </div>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Dim weekends</span>
                <input
                  type="checkbox"
                  checked={profile.dim_weekends}
                  onChange={(e) => onChange({ dim_weekends: e.target.checked })}
                  className="rounded border-[var(--border-subtle)]"
                />
              </label>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Show declined events</span>
                <input
                  type="checkbox"
                  checked={profile.show_declined_events}
                  onChange={(e) => onChange({ show_declined_events: e.target.checked })}
                  className="rounded border-[var(--border-subtle)]"
                />
              </label>
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
