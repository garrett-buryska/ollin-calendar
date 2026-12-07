import { toLocalDateInput } from "./date";

export type QuickAddIntent = "event" | "task";

export type QuickAddTokenKind =
  | "intent"
  | "date"
  | "time"
  | "duration"
  | "recurrence"
  | "calendar"
  | "location";

export interface QuickAddSpan {
  start: number;
  end: number;
  text: string;
  kind: QuickAddTokenKind;
  label: string;
}

export interface QuickAddCalendarOption {
  id: string;
  name: string;
}

export interface ParseQuickAddOptions {
  referenceDate?: Date;
  calendars?: QuickAddCalendarOption[];
}

export interface ParsedQuickAdd {
  raw: string;
  intent: QuickAddIntent;
  title: string;
  date: string | null; // YYYY-MM-DD (local)
  startTimeMinutes: number | null; // minutes from midnight [0, 1439]
  endTimeMinutes: number | null; // minutes from midnight [0, 1440]
  durationMinutes: number | null;
  allDay: boolean;
  startAt: Date | null;
  endAt: Date | null;
  rrule: string;
  calendarName: string | null;
  calendarId: string | null;
  location: string | null;
  spans: QuickAddSpan[];
}

export function parseLocalDateString(dateStr: string): Date {
  const [y, mo, d] = dateStr.split("-").map(Number);
  return new Date(y, mo - 1, d);
}

function buildTimedRange(
  dateStr: string,
  startMinutes: number,
  durationMinutes: number,
): { startAt: Date; endAt: Date } {
  const base = parseLocalDateString(dateStr);
  const startAt = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate(),
    Math.floor(startMinutes / 60),
    startMinutes % 60,
    0,
    0,
  );
  const endAt = new Date(startAt.getTime() + durationMinutes * 60_000);
  return { startAt, endAt };
}

function extractTaggedToken(
  input: string,
  re: RegExp,
  kind: "calendar" | "location",
  spans: QuickAddSpan[],
  formatLabel: (raw: string) => string,
): string | null {
  for (const m of input.matchAll(re)) {
    const full = m[1];
    const start = (m.index ?? 0) + m[0].indexOf(full);
    const end = start + full.length;
    if (overlaps(spans, start, end)) continue;
    const raw = unquote(full.slice(1));
    if (!raw) continue;
    spans.push({
      start,
      end,
      text: input.slice(start, end),
      kind,
      label: formatLabel(raw),
    });
    return raw;
  }
  return null;
}

function overlaps(spans: QuickAddSpan[], start: number, end: number): boolean {
  return spans.some((s) => start < s.end && end > s.start);
}

function unquote(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1).trim();
  }
  return value.trim();
}

const WEEKDAY_MAP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const MONTH_MAP: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

function addDaysLocal(base: Date, days: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days, 0, 0, 0, 0);
}

function isValidYMD(year: number, monthIndex: number, day: number): boolean {
  const d = new Date(year, monthIndex, day);
  return d.getFullYear() === year && d.getMonth() === monthIndex && d.getDate() === day;
}

function resolveFutureYear(monthIndex: number, day: number, ref: Date): number {
  const y = ref.getFullYear();
  const candidate = new Date(y, monthIndex, day);
  const refStart = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  if (candidate < refStart) return y + 1;
  return y;
}

function extractDate(
  input: string,
  ref: Date,
  spans: QuickAddSpan[],
): { date: string | null } {
  const patterns: {
    re: RegExp;
    resolve: (m: RegExpExecArray) => Date | null;
  }[] = [
    // ISO YYYY-MM-DD
    {
      re: /\b(?:on\s+)?(\d{4})-(\d{2})-(\d{2})\b/i,
      resolve: (m) => {
        const y = Number(m[1]);
        const mo = Number(m[2]) - 1;
        const d = Number(m[3]);
        return isValidYMD(y, mo, d) ? new Date(y, mo, d) : null;
      },
    },
    // MM/DD/YYYY or MM/DD
    {
      re: /\b(?:on\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/i,
      resolve: (m) => {
        const mo = Number(m[1]) - 1;
        const d = Number(m[2]);
        const y = m[3] ? Number(m[3]) : resolveFutureYear(mo, d, ref);
        return isValidYMD(y, mo, d) ? new Date(y, mo, d) : null;
      },
    },
    // Month Day(, Year) e.g. Dec 18th, December 18, 2026
    {
      re: /\b(?:on\s+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/i,
      resolve: (m) => {
        const mo = MONTH_MAP[m[1].toLowerCase()];
        const d = Number(m[2]);
        const y = m[3] ? Number(m[3]) : resolveFutureYear(mo, d, ref);
        return isValidYMD(y, mo, d) ? new Date(y, mo, d) : null;
      },
    },
    // Day Month(, Year) e.g. 15 Jan, 15th December 2026
    {
      re: /\b(?:on\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:,?\s+(\d{4}))?\b/i,
      resolve: (m) => {
        const d = Number(m[1]);
        const mo = MONTH_MAP[m[2].toLowerCase()];
        const y = m[3] ? Number(m[3]) : resolveFutureYear(mo, d, ref);
        return isValidYMD(y, mo, d) ? new Date(y, mo, d) : null;
      },
    },
    // in N days / weeks
    {
      re: /\bin\s+(\d+)\s+(day|days|week|weeks)\b/i,
      resolve: (m) => {
        const n = Number(m[1]);
        const unit = m[2].toLowerCase();
        return addDaysLocal(ref, unit.startsWith("week") ? n * 7 : n);
      },
    },
    // today / tomorrow / yesterday
    {
      re: /\b(today|tod|tomorrow|tom|tmrw|yesterday)\b/i,
      resolve: (m) => {
        const w = m[1].toLowerCase();
        if (w === "today" || w === "tod") return addDaysLocal(ref, 0);
        if (w === "yesterday") return addDaysLocal(ref, -1);
        return addDaysLocal(ref, 1);
      },
    },
    // next week / next month
    {
      re: /\bnext\s+(week|month)\b/i,
      resolve: (m) => {
        const unit = m[1].toLowerCase();
        if (unit === "week") return addDaysLocal(ref, 7);
        return new Date(ref.getFullYear(), ref.getMonth() + 1, ref.getDate());
      },
    },
    // (on|this|next) weekday
    {
      re: /\b(?:(on|this|next)\s+)?(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/i,
      resolve: (m) => {
        const mod = m[1]?.toLowerCase();
        const target = WEEKDAY_MAP[m[2].toLowerCase()];
        if (target === undefined) return null;
        let diff = (target - ref.getDay() + 7) % 7;
        if (mod === "next") {
          diff = diff === 0 ? 7 : diff + (target > ref.getDay() ? 7 : 0);
        }
        return addDaysLocal(ref, diff);
      },
    },
  ];

  for (const { re, resolve } of patterns) {
    const globalRe = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (const m of input.matchAll(globalRe)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (overlaps(spans, start, end)) continue;
      const resolved = resolve(m);
      if (!resolved) continue;
      const dateStr = toLocalDateInput(resolved);
      spans.push({
        start,
        end,
        text: input.slice(start, end),
        kind: "date",
        label: dateStr,
      });
      return { date: dateStr };
    }
  }
  return { date: null };
}

const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

function formatMinutesLabel(minutes: number): string {
  const norm = ((minutes % 1440) + 1440) % 1440;
  const h24 = Math.floor(norm / 60);
  const m = norm % 60;
  const suffix = h24 >= 12 ? "pm" : "am";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return m === 0 ? `${h12}${suffix}` : `${h12}:${String(m).padStart(2, "0")}${suffix}`;
}

function parseTimeToken(hourStr: string, minStr: string | undefined, meridiem: string | undefined): number | null {
  let hour = Number(hourStr);
  const min = minStr ? Number(minStr) : 0;
  if (Number.isNaN(hour) || Number.isNaN(min) || min < 0 || min > 59) return null;

  if (meridiem) {
    const mer = meridiem.toLowerCase();
    if (hour < 1 || hour > 12) return null;
    if (mer === "am") {
      if (hour === 12) hour = 0;
    } else if (mer === "pm") {
      if (hour !== 12) hour += 12;
    }
  } else {
    if (hour < 0 || hour > 23) return null;
  }
  return hour * 60 + min;
}

function extractTime(
  input: string,
  spans: QuickAddSpan[],
): { startTimeMinutes: number | null; endTimeMinutes: number | null } {
  // Time range: "from 9am to 10:30am", "9am-11:30am", "14:00 - 15:15"
  const rangeRe =
    /\b(?:from\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–|—|\bto\b)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/gi;
  for (const m of input.matchAll(rangeRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(spans, start, end)) continue;
    const hasMinOrMer1 = Boolean(m[2] || m[3]);
    const hasMinOrMer2 = Boolean(m[5] || m[6]);
    if (!hasMinOrMer1 && !hasMinOrMer2) continue;

    // Infer meridiem from end time if start omitted it (e.g. "9-11am")
    const mer1 = m[3] ?? (!m[2] && !m[5] ? m[6] : undefined);
    const sMin = parseTimeToken(m[1], m[2], mer1);
    const eMin = parseTimeToken(m[4], m[5], m[6]);
    if (sMin === null || eMin === null) continue;
    const resolvedEnd = eMin <= sMin ? eMin + 1440 : eMin;
    spans.push({
      start,
      end,
      text: input.slice(start, end),
      kind: "time",
      label: `${formatMinutesLabel(sMin)}–${formatMinutesLabel(resolvedEnd)}`,
    });
    return { startTimeMinutes: sMin, endTimeMinutes: resolvedEnd };
  }

  // Named times: noon / midnight
  const namedRe = /\b(?:at\s+)?(noon|midnight)\b/gi;
  for (const m of input.matchAll(namedRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(spans, start, end)) continue;
    const mins = m[1].toLowerCase() === "noon" ? 12 * 60 : 0;
    spans.push({
      start,
      end,
      text: input.slice(start, end),
      kind: "time",
      label: formatMinutesLabel(mins),
    });
    return { startTimeMinutes: mins, endTimeMinutes: null };
  }

  // Single time with am/pm OR "at HH:MM" / 24h HH:MM
  const singleRe = /\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\b(?:at\s+)?(\d{1,2}):(\d{2})\b/gi;
  for (const m of input.matchAll(singleRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(spans, start, end)) continue;
    const mins = m[3]
      ? parseTimeToken(m[1], m[2], m[3])
      : parseTimeToken(m[4], m[5], undefined);
    if (mins === null) continue;
    spans.push({
      start,
      end,
      text: input.slice(start, end),
      kind: "time",
      label: formatMinutesLabel(mins),
    });
    return { startTimeMinutes: mins, endTimeMinutes: null };
  }

  return { startTimeMinutes: null, endTimeMinutes: null };
}

function extractDuration(input: string, spans: QuickAddSpan[]): number | null {
  // Compound: "for 1h30m" or "1h 30m"
  const compoundRe = /\b(?:for\s+)?(\d+)\s*(?:h|hr|hrs|hour|hours)\s*(\d+)\s*(?:m|min|mins|minute|minutes)\b/gi;
  for (const m of input.matchAll(compoundRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(spans, start, end)) continue;
    const mins = Number(m[1]) * 60 + Number(m[2]);
    if (mins <= 0) continue;
    spans.push({
      start,
      end,
      text: input.slice(start, end),
      kind: "duration",
      label: `${mins}m`,
    });
    return mins;
  }

  // Single unit: "for 45m", "for 1.5h", "2 hours", "30min"
  const singleRe = /\b(?:for\s+)?(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes)\b/gi;
  for (const m of input.matchAll(singleRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(spans, start, end)) continue;
    const val = Number(m[1]);
    const unit = m[2].toLowerCase();
    const mins = Math.round(unit.startsWith("h") ? val * 60 : val);
    if (mins <= 0) continue;
    spans.push({
      start,
      end,
      text: input.slice(start, end),
      kind: "duration",
      label: `${mins}m`,
    });
    return mins;
  }

  return null;
}

function extractRecurrence(input: string, spans: QuickAddSpan[]): string {
  // "every Mon, Wed, Fri" or "every Tue and Thu" or "every Monday"
  const weekdayToken =
    "(?:sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)";
  const everyWeekdaysRe = new RegExp(
    `\\bevery\\s+(${weekdayToken}(?:\\s*(?:,|\\band\\b)\\s*${weekdayToken})*)\\b`,
    "gi",
  );
  for (const m of input.matchAll(everyWeekdaysRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(spans, start, end)) continue;
    const parts = m[1]
      .split(/\s*(?:,|\band\b)\s*/i)
      .map((p) => WEEKDAY_MAP[p.trim().toLowerCase()])
      .filter((idx) => idx !== undefined)
      .map((idx) => WEEKDAY_CODES[idx]);
    const unique = WEEKDAY_CODES.filter((c) => parts.includes(c));
    if (unique.length === 0) continue;
    const rrule = `FREQ=WEEKLY;BYDAY=${unique.join(",")}`;
    spans.push({ start, end, text: input.slice(start, end), kind: "recurrence", label: rrule });
    return rrule;
  }

  // "every N days/weeks/months/years"
  const intervalRe = /\bevery\s+(\d+)\s+(day|days|week|weeks|month|months|year|years)\b/gi;
  for (const m of input.matchAll(intervalRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(spans, start, end)) continue;
    const n = Math.max(1, Number(m[1]));
    const unit = m[2].toLowerCase();
    const freq = unit.startsWith("day")
      ? "DAILY"
      : unit.startsWith("week")
        ? "WEEKLY"
        : unit.startsWith("month")
          ? "MONTHLY"
          : "YEARLY";
    const rrule = n > 1 ? `FREQ=${freq};INTERVAL=${n}` : `FREQ=${freq}`;
    spans.push({ start, end, text: input.slice(start, end), kind: "recurrence", label: rrule });
    return rrule;
  }

  const simplePatterns: { re: RegExp; rrule: string; label: string }[] = [
    { re: /\b(?:every\s+weekday|weekdays)\b/gi, rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", label: "Weekdays" },
    { re: /\bbiweekly\b/gi, rrule: "FREQ=WEEKLY;INTERVAL=2", label: "Biweekly" },
    { re: /\b(?:every\s+day|everyday|daily)\b/gi, rrule: "FREQ=DAILY", label: "Daily" },
    { re: /\b(?:every\s+week|weekly)\b/gi, rrule: "FREQ=WEEKLY", label: "Weekly" },
    { re: /\b(?:every\s+month|monthly)\b/gi, rrule: "FREQ=MONTHLY", label: "Monthly" },
    { re: /\b(?:every\s+year|yearly|annually)\b/gi, rrule: "FREQ=YEARLY", label: "Yearly" },
  ];

  for (const { re, rrule, label } of simplePatterns) {
    for (const m of input.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (overlaps(spans, start, end)) continue;
      spans.push({ start, end, text: input.slice(start, end), kind: "recurrence", label });
      return rrule;
    }
  }

  return "";
}

function buildTitleFromRemaining(input: string, spans: QuickAddSpan[]): string {
  if (spans.length === 0) return input.trim().replace(/\s+/g, " ");
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const span of sorted) {
    if (span.start > cursor) {
      out += input.slice(cursor, span.start);
    }
    out += " ";
    cursor = Math.max(cursor, span.end);
  }
  if (cursor < input.length) {
    out += input.slice(cursor);
  }
  return out.replace(/\s+/g, " ").trim();
}

const DEFAULT_DURATION_MINUTES = 60;

export function parseQuickAdd(input: string, options: ParseQuickAddOptions = {}): ParsedQuickAdd {
  const ref = options.referenceDate ? new Date(options.referenceDate) : new Date();
  const calendars = options.calendars ?? [];
  const spans: QuickAddSpan[] = [];

  let intent: QuickAddIntent = "event";
  const intentMatch = input.match(/^\s*(todo:)/i);
  if (intentMatch) {
    const token = intentMatch[1];
    const start = intentMatch[0].indexOf(token);
    const end = start + token.length;
    intent = "task";
    spans.push({
      start,
      end,
      text: input.slice(start, end),
      kind: "intent",
      label: "Task",
    });
  }

  let calendarName: string | null = null;
  let calendarId: string | null = null;
  const rawCal = extractTaggedToken(
    input,
    /(?:^|\s)(#(?:"[^"]+"|'[^']+'|[\w-]+))/g,
    "calendar",
    spans,
    (raw) => {
      const matched =
        calendars.find((c) => c.name.toLowerCase() === raw.toLowerCase()) ??
        calendars.find((c) => c.name.toLowerCase().startsWith(raw.toLowerCase()));
      calendarName = matched ? matched.name : raw;
      calendarId = matched ? matched.id : null;
      return `#${calendarName}`;
    },
  );
  if (!rawCal) {
    calendarName = null;
    calendarId = null;
  }

  const location = extractTaggedToken(
    input,
    /(?:^|\s)(@(?:"[^"]+"|'[^']+'|[^\s,;]+))/g,
    "location",
    spans,
    (raw) => `@${raw}`,
  );

  const rrule = extractRecurrence(input, spans);
  const { startTimeMinutes, endTimeMinutes: rawEndTime } = extractTime(input, spans);
  const extractedDuration = extractDuration(input, spans);
  const { date } = extractDate(input, ref, spans);

  let durationMinutes: number | null = extractedDuration;
  let endTimeMinutes: number | null = rawEndTime;
  if (startTimeMinutes !== null) {
    if (endTimeMinutes !== null) {
      durationMinutes = endTimeMinutes - startTimeMinutes;
    } else {
      const dur = extractedDuration ?? DEFAULT_DURATION_MINUTES;
      durationMinutes = dur;
      endTimeMinutes = startTimeMinutes + dur;
    }
  }
  const allDay = date !== null && startTimeMinutes === null;

  let startAt: Date | null = null;
  let endAt: Date | null = null;
  if (date !== null && startTimeMinutes === null) {
    const base = parseLocalDateString(date);
    startAt = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 0, 0, 0, 0);
    endAt = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 23, 59, 59, 999);
  } else if (startTimeMinutes !== null) {
    const targetDate = date ?? toLocalDateInput(ref);
    const timed = buildTimedRange(targetDate, startTimeMinutes, durationMinutes ?? DEFAULT_DURATION_MINUTES);
    startAt = timed.startAt;
    endAt = timed.endAt;
  }

  spans.sort((a, b) => a.start - b.start);
  const title = buildTitleFromRemaining(input, spans);

  return {
    raw: input,
    intent,
    title,
    date,
    startTimeMinutes,
    endTimeMinutes,
    durationMinutes,
    allDay,
    startAt,
    endAt,
    rrule,
    calendarName,
    calendarId,
    location,
    spans,
  };
}
