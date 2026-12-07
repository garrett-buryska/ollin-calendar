import { describe, expect, it } from "vitest";
import { parseQuickAdd } from "./quickAddParser";

const REF_DATE = new Date(2026, 11, 6, 10, 0, 0, 0); // Sun Dec 6, 2026 10:00 local

describe("parseQuickAdd", () => {
  it("extracts title, todo: intent, #calendar, and @location with non-overlapping spans", () => {
    const res = parseQuickAdd('todo: Buy groceries #Personal @"Whole Foods"', {
      referenceDate: REF_DATE,
      calendars: [{ id: "cal-1", name: "Personal", color: "#1d4ed8" }],
    });

    expect(res.intent).toBe("task");
    expect(res.title).toBe("Buy groceries");
    expect(res.calendarName).toBe("Personal");
    expect(res.calendarId).toBe("cal-1");
    expect(res.location).toBe("Whole Foods");
    expect(res.spans.map((s) => ({ kind: s.kind, text: s.text }))).toEqual([
      { kind: "intent", text: "todo:" },
      { kind: "calendar", text: "#Personal" },
      { kind: "location", text: '@"Whole Foods"' },
    ]);
  });

  it("extracts relative dates (today, tomorrow, weekdays, in N days/weeks)", () => {
    // REF_DATE is Sunday Dec 6, 2026
    expect(parseQuickAdd("Standup today", { referenceDate: REF_DATE })).toMatchObject({
      title: "Standup",
      date: "2026-12-06",
      allDay: true,
    });
    expect(parseQuickAdd("Dentist tomorrow", { referenceDate: REF_DATE })).toMatchObject({
      title: "Dentist",
      date: "2026-12-07",
      allDay: true,
    });
    expect(parseQuickAdd("Sync on tuesday", { referenceDate: REF_DATE })).toMatchObject({
      title: "Sync",
      date: "2026-12-08",
    });
    expect(parseQuickAdd("Review next monday", { referenceDate: REF_DATE })).toMatchObject({
      title: "Review",
      date: "2026-12-14",
    });
    expect(parseQuickAdd("Follow up in 3 days", { referenceDate: REF_DATE })).toMatchObject({
      title: "Follow up",
      date: "2026-12-09",
    });
    expect(parseQuickAdd("Retro in 2 weeks", { referenceDate: REF_DATE })).toMatchObject({
      title: "Retro",
      date: "2026-12-20",
    });
  });

  it("extracts explicit dates (ISO, slash, and month-day formats)", () => {
    expect(parseQuickAdd("Release 2026-12-20", { referenceDate: REF_DATE })).toMatchObject({
      title: "Release",
      date: "2026-12-20",
    });
    expect(parseQuickAdd("Party on 12/25", { referenceDate: REF_DATE })).toMatchObject({
      title: "Party",
      date: "2026-12-25",
    });
    expect(parseQuickAdd("Tax prep 01/15/2027", { referenceDate: REF_DATE })).toMatchObject({
      title: "Tax prep",
      date: "2027-01-15",
    });
    expect(parseQuickAdd("Flight Dec 18th", { referenceDate: REF_DATE })).toMatchObject({
      title: "Flight",
      date: "2026-12-18",
    });
    expect(parseQuickAdd("15 Jan Conference", { referenceDate: REF_DATE })).toMatchObject({
      title: "Conference",
      date: "2027-01-15",
    });
  });

  it("extracts single times, time ranges, and durations", () => {
    const single = parseQuickAdd("Coffee at 2:30pm tomorrow", { referenceDate: REF_DATE });
    expect(single).toMatchObject({
      title: "Coffee",
      date: "2026-12-07",
      startTimeMinutes: 14 * 60 + 30,
      endTimeMinutes: 15 * 60 + 30,
      durationMinutes: 60,
      allDay: false,
    });

    const range = parseQuickAdd("Workshop 9am-11:30am on 2026-12-10", { referenceDate: REF_DATE });
    expect(range).toMatchObject({
      title: "Workshop",
      date: "2026-12-10",
      startTimeMinutes: 9 * 60,
      endTimeMinutes: 11 * 60 + 30,
      durationMinutes: 150,
      allDay: false,
    });

    const mil = parseQuickAdd("Deploy from 14:00 to 15:15 today", { referenceDate: REF_DATE });
    expect(mil).toMatchObject({
      title: "Deploy",
      date: "2026-12-06",
      startTimeMinutes: 14 * 60,
      endTimeMinutes: 15 * 60 + 15,
      durationMinutes: 75,
      allDay: false,
    });

    const dur = parseQuickAdd("1:1 with Alex at 3pm for 45m", { referenceDate: REF_DATE });
    expect(dur).toMatchObject({
      title: "1:1 with Alex",
      startTimeMinutes: 15 * 60,
      endTimeMinutes: 15 * 60 + 45,
      durationMinutes: 45,
      allDay: false,
    });

    const compoundDur = parseQuickAdd("Deep work 1h30m", { referenceDate: REF_DATE });
    expect(compoundDur).toMatchObject({
      title: "Deep work",
      durationMinutes: 90,
    });
  });

  it("extracts deterministic RFC 5545 recurrence rules without stealing weekday from date", () => {
    expect(parseQuickAdd("Standup daily at 9am", { referenceDate: REF_DATE })).toMatchObject({
      title: "Standup",
      rrule: "FREQ=DAILY",
      startTimeMinutes: 9 * 60,
    });

    expect(parseQuickAdd("Sync every Mon, Wed, Fri at 10am", { referenceDate: REF_DATE })).toMatchObject({
      title: "Sync",
      rrule: "FREQ=WEEKLY;BYDAY=MO,WE,FR",
      startTimeMinutes: 10 * 60,
      date: null,
    });

    expect(parseQuickAdd("1:1 every 2 weeks on Tuesday", { referenceDate: REF_DATE })).toMatchObject({
      title: "1:1",
      rrule: "FREQ=WEEKLY;INTERVAL=2",
      date: "2026-12-08",
    });

    expect(parseQuickAdd("Journal every weekday at 8am", { referenceDate: REF_DATE })).toMatchObject({
      title: "Journal",
      rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
      startTimeMinutes: 8 * 60,
    });

    expect(parseQuickAdd("Rent due monthly", { referenceDate: REF_DATE })).toMatchObject({
      title: "Rent due",
      rrule: "FREQ=MONTHLY",
    });

    expect(parseQuickAdd("Anniversary yearly", { referenceDate: REF_DATE })).toMatchObject({
      title: "Anniversary",
      rrule: "FREQ=YEARLY",
    });
  });

  it("handles edge cases: empty input, noon/midnight, meridiem inference, invalid dates, and exact span slices", () => {
    const empty = parseQuickAdd("   ", { referenceDate: REF_DATE });
    expect(empty.title).toBe("");
    expect(empty.spans).toEqual([]);
    expect(empty.intent).toBe("event");

    const noon = parseQuickAdd("Lunch at noon #Work @Cafe", { referenceDate: REF_DATE });
    expect(noon).toMatchObject({
      title: "Lunch",
      startTimeMinutes: 12 * 60,
      endTimeMinutes: 13 * 60,
      calendarName: "Work",
      location: "Cafe",
    });

    const inferred = parseQuickAdd("Sprint 9-11am", { referenceDate: REF_DATE });
    expect(inferred).toMatchObject({
      title: "Sprint",
      startTimeMinutes: 9 * 60,
      endTimeMinutes: 11 * 60,
      durationMinutes: 120,
    });

    const invalidDate = parseQuickAdd("Check 2026-02-30", { referenceDate: REF_DATE });
    expect(invalidDate.date).toBeNull();
    expect(invalidDate.title).toBe("Check 2026-02-30");

    const raw = "todo:Pay bills tomorrow at 5pm for 30m #Home @Desk";
    const full = parseQuickAdd(raw, { referenceDate: REF_DATE });
    expect(full.intent).toBe("task");
    expect(full.title).toBe("Pay bills");
    for (const span of full.spans) {
      expect(raw.slice(span.start, span.end)).toBe(span.text);
    }
  });
});
