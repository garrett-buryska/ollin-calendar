export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function toLocalDateInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function toUTCDateInput(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function toLocalDateTimeInput(d: Date): string {
  return `${toLocalDateInput(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatEventTimeRange(
  startAt: string,
  endAt: string,
  allDay: boolean,
  clockFormat: "12h" | "24h" = "12h",
): string {
  if (allDay) return "All day";
  const start = new Date(startAt);
  const end = new Date(endAt);
  const opts: Intl.DateTimeFormatOptions = {
    hour: clockFormat === "24h" ? "2-digit" : "numeric",
    minute: "2-digit",
    hour12: clockFormat === "12h",
  };
  return `${start.toLocaleTimeString([], opts)} – ${end.toLocaleTimeString([], opts)}`;
}
