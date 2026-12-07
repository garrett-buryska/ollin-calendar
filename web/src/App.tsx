import { CSSProperties, useEffect, useState } from "react";
import { AppearanceStudio } from "./components/AppearanceStudio";
import { CalendarMember, CalendarView } from "./components/CalendarView";
import {
  AppearanceProfile,
  DEFAULT_APPEARANCE_PROFILE,
  getThemePolarity,
  normalizeAccentHex,
} from "./types/appearance";

export function resolveCoreOrigin(loc: Pick<Location, "protocol" | "hostname" | "port">): string {
  const host = loc.hostname.trim();
  if (!host || !host.includes(".") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return "";
  }
  const rest = host.slice(host.indexOf(".") + 1);
  if (!rest) {
    return "";
  }
  const port = loc.port ? `:${loc.port}` : "";
  return `${loc.protocol}//ollin.${rest}${port}`;
}

export function App() {
  const [me, setMe] = useState<CalendarMember | null>(null);
  const [members, setMembers] = useState<CalendarMember[]>([]);
  const [householdCount, setHouseholdCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [studioOpen, setStudioOpen] = useState(false);
  const [appearance, setAppearance] = useState<AppearanceProfile>(DEFAULT_APPEARANCE_PROFILE);
  const [appearanceSaving, setAppearanceSaving] = useState(false);
  const [appearanceError, setAppearanceError] = useState<string | null>(null);
  const coreOrigin = typeof window !== "undefined" ? resolveCoreOrigin(window.location) : "";

  useEffect(() => {
    if (!coreOrigin) return;
    if (document.querySelector('script[data-ollin-launcher="true"]')) return;
    const script = document.createElement("script");
    script.src = `${coreOrigin}/launcher.js`;
    script.defer = true;
    script.dataset.ollinLauncher = "true";
    document.head.appendChild(script);
  }, [coreOrigin]);

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        const meRes = await fetch("/api/me", {
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!meRes.ok) {
          throw new Error("Authentication required via Ollin Core");
        }
        const meData = (await meRes.json()) as { member: CalendarMember };
        setMe(meData.member);

        const membersRes = await fetch("/api/members", {
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (membersRes.ok) {
          const membersData = (await membersRes.json()) as { members: CalendarMember[] };
          const list = membersData.members ?? [];
          setMembers(list);
          setHouseholdCount(list.length);
        }

        const appearanceRes = await fetch("/api/appearance", {
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (appearanceRes.ok) {
          const appearanceData = (await appearanceRes.json()) as { appearance?: AppearanceProfile };
          if (appearanceData.appearance) {
            setAppearance(appearanceData.appearance);
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Failed to load identity");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void load();
    return () => {
      controller.abort();
    };
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-stone-500 text-sm">
        Loading Ollin Calendar…
      </div>
    );
  }

  if (error || !me) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="max-w-md w-full bg-white border border-stone-200 rounded-xl p-6 text-center space-y-2">
          <h1 className="text-lg font-semibold text-stone-900">Ollin Calendar</h1>
          <p className="text-sm text-rose-700">{error ?? "Unable to verify Member identity."}</p>
        </div>
      </div>
    );
  }

  async function handleAppearanceChange(patch: Partial<AppearanceProfile>) {
    const next = { ...appearance, ...patch };
    setAppearance(next);
    setAppearanceError(null);

    if (patch.accent_color !== undefined && normalizeAccentHex(patch.accent_color) === null) {
      return;
    }

    setAppearanceSaving(true);
    try {
      const res = await fetch("/api/appearance", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          theme: next.theme,
          accent_color: next.accent_color.trim(),
          density: next.density,
          clock_format: next.clock_format,
          week_start_day: next.week_start_day,
          working_hours_start: next.working_hours_start,
          working_hours_end: next.working_hours_end,
          dim_weekends: next.dim_weekends,
          show_declined_events: next.show_declined_events,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Failed to save appearance preferences");
      }
      const data = (await res.json()) as { appearance?: AppearanceProfile };
      if (data.appearance) {
        setAppearance(data.appearance);
      }
    } catch (err) {
      setAppearanceError(err instanceof Error ? err.message : "Failed to save appearance preferences");
    } finally {
      setAppearanceSaving(false);
    }
  }

  const validAccent = normalizeAccentHex(appearance.accent_color) || "";
  const rootStyle: CSSProperties | undefined = validAccent
    ? ({
        "--accent": validAccent,
        "--accent-soft": `color-mix(in srgb, ${validAccent} 16%, transparent)`,
      } as CSSProperties)
    : undefined;
  const launcherTheme = getThemePolarity(appearance.theme);

  return (
    <div
      className="min-h-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]"
      data-theme={appearance.theme}
      data-density={appearance.density}
      style={rootStyle}
    >
      <header className="bg-[var(--bg-surface)] border-b border-[var(--border-subtle)]">
        <div className="px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label="Toggle sidebar"
              onClick={() => setSidebarOpen((open) => !open)}
              className="px-2 py-1 text-sm border border-[var(--border-subtle)] rounded-md hover:bg-[var(--bg-elevated)]"
            >
              ☰
            </button>
            <span className="font-editorial text-lg font-semibold text-[var(--text-primary)] tracking-tight">
              Ollin Calendar
            </span>
            {householdCount !== null && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                {householdCount} Household {householdCount === 1 ? "Member" : "Members"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
            <button
              type="button"
              onClick={() => setStudioOpen(true)}
              className="px-2.5 py-1 text-xs font-medium border border-[var(--border-subtle)] rounded-md hover:bg-[var(--bg-elevated)] text-[var(--text-primary)]"
            >
              Appearance
            </button>
            <span className="font-medium text-[var(--text-primary)]">{me.username}</span>
            <span className="text-xs px-2 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--text-secondary)] capitalize">
              {me.role}
            </span>
            <ollin-app-launcher theme={launcherTheme} core-url={coreOrigin || undefined} />
          </div>
        </div>
      </header>
      <CalendarView
        currentMember={me}
        members={members}
        sidebarOpen={sidebarOpen}
        appearance={appearance}
        onChangeAppearance={handleAppearanceChange}
      />
      <AppearanceStudio
        open={studioOpen}
        onClose={() => setStudioOpen(false)}
        profile={appearance}
        onChange={handleAppearanceChange}
        saving={appearanceSaving}
        error={appearanceError}
      />
    </div>
  );
}

export default App;
