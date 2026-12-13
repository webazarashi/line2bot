/**
 * What the owner lets their agent do. One table, read by the prompt, the mini app and
 * the agent-side rules the mini app hands over, so the words cannot drift apart.
 *
 * The calendar always has at least read: an agent that cannot look at the calendar has
 * nothing to answer a LINE request with. Everything else can be shut off.
 */
export type Access = "none" | "read" | "readwrite";
export type CalendarAccess = Exclude<Access, "none">;
export type Permissions = { calendar: CalendarAccess; actions: Access };

export const CALENDAR_LEVELS: readonly CalendarAccess[] = ["read", "readwrite"];
export const ACTION_LEVELS: readonly Access[] = ["none", "read", "readwrite"];

export const CALENDAR_LABEL: Record<CalendarAccess, string> = { read: "閲覧のみ", readwrite: "閲覧と編集" };
export const ACTION_LABEL: Record<Access, string> = { none: "操作禁止", read: "閲覧のみ", readwrite: "閲覧と編集を許可" };

/** New owners start able to read, and nothing more. */
export const DEFAULT_PERMISSIONS: Permissions = { calendar: "read", actions: "read" };

export function permissionSummary(permissions: Permissions): string {
	return `カレンダー: ${CALENDAR_LABEL[permissions.calendar]} / そのほかの操作: ${ACTION_LABEL[permissions.actions]}`;
}
