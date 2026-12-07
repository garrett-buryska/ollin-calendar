export type ThemeId =
  | "chrono-editorial"
  | "midnight-obsidian"
  | "nordic-mist"
  | "warm-terracotta"
  | "forest-study"
  | "high-contrast";

export type Density = "compact" | "comfortable" | "spacious";
export type ClockFormat = "12h" | "24h";
export type WeekStartDay = "sunday" | "monday" | "saturday";
export type LauncherPolarity = "light" | "dark";

export interface AppearanceProfile {
  member_id: string;
  theme: ThemeId;
  accent_color: string;
  density: Density;
  clock_format: ClockFormat;
  week_start_day: WeekStartDay;
  working_hours_start: string;
  working_hours_end: string;
  dim_weekends: boolean;
  show_declined_events: boolean;
}

export interface CuratedTheme {
  id: ThemeId;
  name: string;
  polarity: LauncherPolarity;
  description: string;
  swatches: [string, string, string];
  fontLabel: string;
}

export const CURATED_THEMES: CuratedTheme[] = [
  {
    id: "chrono-editorial",
    name: "Chrono Editorial",
    polarity: "light",
    description: "Warm paper canvas, crisp ivory cards, and editorial serif headings.",
    swatches: ["#f7f4ee", "#fffdf9", "#1d4ed8"],
    fontLabel: "Newsreader + Inter",
  },
  {
    id: "midnight-obsidian",
    name: "Midnight Obsidian",
    polarity: "dark",
    description: "Deep slate-black cockpit with electric sky accents for late-night focus.",
    swatches: ["#0b0d12", "#131722", "#38bdf8"],
    fontLabel: "Space Grotesk + Inter",
  },
  {
    id: "nordic-mist",
    name: "Nordic Mist",
    polarity: "light",
    description: "Cool alabaster surfaces with glacier teal highlights and airy geometry.",
    swatches: ["#f3f6f8", "#ffffff", "#0284c7"],
    fontLabel: "Plus Jakarta Sans + Inter",
  },
  {
    id: "warm-terracotta",
    name: "Warm Terracotta",
    polarity: "light",
    description: "Sunlit linen, clay accents, and expressive serif warmth.",
    swatches: ["#fbf6f0", "#fffaf4", "#c2410c"],
    fontLabel: "Fraunces + Inter",
  },
  {
    id: "forest-study",
    name: "Forest Study",
    polarity: "dark",
    description: "Quiet pine and moss surfaces paired with crisp emerald contrast.",
    swatches: ["#0d1712", "#13221a", "#34d399"],
    fontLabel: "Newsreader + Inter",
  },
  {
    id: "high-contrast",
    name: "High Contrast",
    polarity: "dark",
    description: "Pure black canvas, razor-sharp borders, and high-visibility amber.",
    swatches: ["#000000", "#0a0a0a", "#facc15"],
    fontLabel: "System Sans",
  },
];

export const DEFAULT_APPEARANCE_PROFILE: AppearanceProfile = {
  member_id: "",
  theme: "chrono-editorial",
  accent_color: "",
  density: "comfortable",
  clock_format: "12h",
  week_start_day: "sunday",
  working_hours_start: "09:00",
  working_hours_end: "17:00",
  dim_weekends: true,
  show_declined_events: true,
};

export function getThemePolarity(themeId: ThemeId): LauncherPolarity {
  const found = CURATED_THEMES.find((t) => t.id === themeId);
  return found?.polarity ?? "light";
}

export function weekStartDayToIndex(day: WeekStartDay): number {
  if (day === "monday") return 1;
  if (day === "saturday") return 6;
  return 0;
}

export function weekStartOffset(date: Date, weekStartDay: WeekStartDay): number {
  return (date.getDay() - weekStartDayToIndex(weekStartDay) + 7) % 7;
}

export function rotateWeekdays<T>(items: T[], weekStartDay: WeekStartDay): T[] {
  const startIdx = weekStartDayToIndex(weekStartDay);
  return Array.from({ length: items.length }, (_, i) => items[(startIdx + i) % items.length]);
}

const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function normalizeAccentHex(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return "";
  return HEX_COLOR_RE.test(trimmed) ? trimmed : null;
}
