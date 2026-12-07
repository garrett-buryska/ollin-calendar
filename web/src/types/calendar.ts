export type EventVisibility = "private" | "household_view" | "household_edit";
export type RecurrenceRule = "none" | "daily" | "weekly" | "monthly" | "yearly";
export type CalendarMode = "day" | "3day" | "work_week" | "week" | "month" | "agenda" | "year";
export type RSVPStatus = "pending" | "going" | "maybe" | "declined";

export interface EventRSVP {
  event_id: string;
  member_id: string;
  member_name?: string;
  status: RSVPStatus;
  invited_by: string;
  created_at?: string;
  updated_at?: string;
}

export interface BusyBlock {
  member_id: string;
  member_name?: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
}

export interface Calendar {
  id: string;
  owner_id: string;
  owner_name?: string;
  name: string;
  color: string;
  visibility: EventVisibility;
  sort_order: number;
  is_visible: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface CalendarInput {
  name: string;
  color: string;
  visibility: EventVisibility;
}

export interface CalendarEvent {
  id: string;
  calendar_id?: string;
  calendar_name?: string;
  calendar_color?: string;
  owner_id: string;
  owner_name?: string;
  last_edited_by?: string;
  last_edited_by_name?: string;
  title: string;
  description: string;
  location?: string;
  meeting_url?: string;
  color?: string;
  start_at: string;
  end_at: string;
  series_start_at?: string;
  series_end_at?: string;
  all_day: boolean;
  timezone: string;
  rsvp_status?: RSVPStatus;
  rsvps?: EventRSVP[];
  visibility: EventVisibility;
  visibility_override?: EventVisibility | null;
  recurrence?: RecurrenceRule;
  created_at: string;
  updated_at: string;
}

export interface CalendarMember {
  id: string;
  username: string;
  role: "admin" | "member";
}

export const VISIBILITY_LABELS: Record<EventVisibility, string> = {
  private: "Private",
  household_view: "Household View",
  household_edit: "Household Edit",
};

export const VISIBILITY_BADGES: Record<EventVisibility, string> = {
  private: "bg-stone-100 text-stone-700",
  household_view: "bg-sky-50 text-sky-800",
  household_edit: "bg-emerald-50 text-emerald-800",
};

export const RECURRENCE_LABELS: Record<RecurrenceRule, string> = {
  none: "Does not repeat",
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  yearly: "Yearly",
};

export const RSVP_LABELS: Record<RSVPStatus, string> = {
  pending: "Pending",
  going: "Going",
  maybe: "Maybe",
  declined: "Declined",
};

export const CALENDAR_PALETTE = [
  "#1d4ed8",
  "#0f766e",
  "#b45309",
  "#be123c",
  "#6d28d9",
  "#374151",
];

export async function fetchJSON<T>(url: string, init?: RequestInit, fallbackError = "Request failed"): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || fallbackError);
  }
  return data;
}
