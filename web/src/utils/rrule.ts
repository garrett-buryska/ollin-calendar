export type RRuleFreq = "" | "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
export type RRuleEndType = "never" | "count" | "until";
export type MonthlyMode = "monthday" | "weekday";

export interface RRuleConfig {
  freq: RRuleFreq;
  interval: number;
  byDay: string[]; // e.g. ["MO", "WE"] or ["2TU"]
  byMonthDay: number[];
  monthlyMode: MonthlyMode;
  endType: RRuleEndType;
  count: number;
  untilDate: string; // YYYY-MM-DD
}

export const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

export function getWeekdayCode(date: Date): string {
  return WEEKDAY_CODES[date.getDay()] ?? "MO";
}

function getNthWeekdayOfMonth(date: Date): number {
  return Math.floor((date.getDate() - 1) / 7) + 1;
}

export function getOrdinalWeekdaySpec(date: Date): string {
  return `${getNthWeekdayOfMonth(date)}${getWeekdayCode(date)}`;
}

export function formatOrdinalWeekdayLabel(date: Date): string {
  const nth = getNthWeekdayOfMonth(date);
  const ordinals = ["1st", "2nd", "3rd", "4th", "5th"];
  const dayName = date.toLocaleDateString(undefined, { weekday: "long" });
  return `${ordinals[nth - 1] ?? `${nth}th`} ${dayName}`;
}

export function parseRRuleToConfig(raw: string | undefined, referenceDate: Date): RRuleConfig {
  const base: RRuleConfig = {
    freq: "",
    interval: 1,
    byDay: [],
    byMonthDay: [],
    monthlyMode: "monthday",
    endType: "never",
    count: 5,
    untilDate: referenceDate.toISOString().slice(0, 10),
  };
  if (!raw || !raw.trim()) return base;

  const clean = raw.trim().replace(/^RRULE:/i, "");
  for (const part of clean.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toUpperCase();
    const val = part.slice(eq + 1).trim();
    if (key === "FREQ" && (val === "DAILY" || val === "WEEKLY" || val === "MONTHLY" || val === "YEARLY")) {
      base.freq = val;
    } else if (key === "INTERVAL") {
      const n = parseInt(val, 10);
      if (n >= 1) base.interval = n;
    } else if (key === "BYDAY") {
      base.byDay = val.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
      if (base.byDay.some((d) => /^-?\d+[A-Z]{2}$/.test(d))) {
        base.monthlyMode = "weekday";
      }
    } else if (key === "BYMONTHDAY") {
      base.byMonthDay = val
        .split(",")
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => !Number.isNaN(n) && n !== 0);
      base.monthlyMode = "monthday";
    } else if (key === "COUNT") {
      const n = parseInt(val, 10);
      if (n >= 1) {
        base.endType = "count";
        base.count = n;
      }
    } else if (key === "UNTIL") {
      const m = val.match(/^(\d{4})(\d{2})(\d{2})/);
      if (m) {
        base.endType = "until";
        base.untilDate = `${m[1]}-${m[2]}-${m[3]}`;
      }
    }
  }
  return base;
}

export function buildRRuleFromConfig(cfg: RRuleConfig, referenceDate: Date): string {
  if (!cfg.freq) return "";
  const parts = [`FREQ=${cfg.freq}`];
  if (cfg.interval > 1) {
    parts.push(`INTERVAL=${Math.floor(cfg.interval)}`);
  }
  if (cfg.freq === "WEEKLY" && cfg.byDay.length > 0) {
    const ordered = WEEKDAY_CODES.filter((d) => cfg.byDay.includes(d));
    if (ordered.length > 0) {
      parts.push(`BYDAY=${ordered.join(",")}`);
    }
  }
  if (cfg.freq === "MONTHLY") {
    if (cfg.monthlyMode === "weekday") {
      parts.push(`BYDAY=${getOrdinalWeekdaySpec(referenceDate)}`);
    } else if (cfg.byMonthDay.length > 0) {
      parts.push(`BYMONTHDAY=${cfg.byMonthDay.join(",")}`);
    }
  }
  if (cfg.endType === "count" && cfg.count >= 1) {
    parts.push(`COUNT=${Math.floor(cfg.count)}`);
  } else if (cfg.endType === "until" && cfg.untilDate) {
    const compact = cfg.untilDate.replace(/-/g, "");
    if (/^\d{8}$/.test(compact)) {
      parts.push(`UNTIL=${compact}T235959Z`);
    }
  }
  return parts.join(";");
}
