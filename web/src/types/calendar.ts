export type EventVisibility = "private" | "household_view" | "household_edit";
export type RecurrenceScope = "this_event" | "this_and_following" | "all_events";
export type CalendarMode = "day" | "3day" | "work_week" | "week" | "month" | "agenda" | "year";
export type RSVPStatus = "pending" | "going" | "maybe" | "declined";
export type TaskPriority = "low" | "medium" | "high";

export interface CalendarTask {
  id: string;
  owner_id: string;
  title: string;
  priority: TaskPriority;
  due_date: string | null;
  duration_minutes: number;
  completed: boolean;
  completed_at: string | null;
  calendar_id: string | null;
  calendar_name?: string;
  calendar_color?: string;
  scheduled_start: string | null;
  scheduled_end: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskInput {
  title: string;
  priority: TaskPriority;
  due_date: string | null;
  duration_minutes: number;
}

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
  occurrence_at?: string;
  series_start_at?: string;
  series_end_at?: string;
  is_exception?: boolean;
  all_day: boolean;
  timezone: string;
  rsvp_status?: RSVPStatus;
  rsvps?: EventRSVP[];
  visibility: EventVisibility;
  visibility_override?: EventVisibility | null;
  rrule?: string;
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

export const RRULE_FREQ_LABELS: Record<"" | "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY", string> = {
  "": "Does not repeat",
  DAILY: "Daily",
  WEEKLY: "Weekly",
  MONTHLY: "Monthly",
  YEARLY: "Yearly",
};

export const RSVP_LABELS: Record<RSVPStatus, string> = {
  pending: "Pending",
  going: "Going",
  maybe: "Maybe",
  declined: "Declined",
};

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};

export const TASK_PRIORITY_BADGES: Record<TaskPriority, string> = {
  high: "bg-rose-100 text-rose-800",
  medium: "bg-amber-100 text-amber-800",
  low: "bg-stone-100 text-stone-700",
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
