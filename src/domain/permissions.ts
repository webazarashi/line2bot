/**
 * What the owner lets their agent do **for other people**. One table, read by the prompt,
 * the mini app and the agent-side rules the mini app hands over, so the words cannot drift
 * apart.
 *
 * These levels only ever narrow a request that came from someone other than the owner.
 * The owner's own requests are not limited here: what stops those is the confirmation the
 * owner set up in Muse or Grok Bot.
 *
 * The calendar always has at least read: an agent that cannot look at the calendar has
 * nothing to answer a LINE request with. Everything else can be shut off.
 */
export type Access = "none" | "read" | "readwrite";
export type CalendarAccess = Exclude<Access, "none">;
export type Permissions = { calendar: CalendarAccess; actions: Access };

/** The category a level applies to. Same three levels either way, so the rows read alike. */
export type Category = keyof Permissions;
export const CATEGORIES: readonly Category[] = ["calendar", "actions"];

/** Every level, in one order, for a row that shows all three and locks the ones it forbids. */
export const ACCESS_LEVELS: readonly Access[] = ["none", "read", "readwrite"];
/** What each row may actually be set to. The calendar cannot be shut off. */
export const CALENDAR_LEVELS: readonly CalendarAccess[] = ["read", "readwrite"];
export const ACTION_LEVELS: readonly Access[] = ACCESS_LEVELS;

export const ACCESS_LABEL: Record<Access, string> = { none: "操作禁止", read: "閲覧のみ", readwrite: "操作を許可" };

/** Square, white-backed marks for the three levels. The label carries the meaning, so `alt` is empty. */
export const ACCESS_ICON: Record<Access, string> = {
	none: "/icons/perm-none.webp",
	read: "/icons/perm-read.webp",
	readwrite: "/icons/perm-operate.webp",
};

export const CATEGORY_LABEL: Record<Category, string> = { calendar: "カレンダー", actions: "メールなど" };
export const CATEGORY_HELP: Record<Category, string> = {
	calendar: "予定を見る、入れる",
	actions: "メールの送信や予約など、カレンダー以外の操作",
};

/** New owners start able to read, and nothing more. */
export const DEFAULT_PERMISSIONS: Permissions = { calendar: "read", actions: "read" };

/** Reads as what it is: the limit on everyone except the owner. */
export function permissionSummary(permissions: Permissions): string {
	return `あなた以外からの依頼 — ${CATEGORY_LABEL.calendar}: ${ACCESS_LABEL[permissions.calendar]} / ${CATEGORY_LABEL.actions}: ${ACCESS_LABEL[permissions.actions]}`;
}
