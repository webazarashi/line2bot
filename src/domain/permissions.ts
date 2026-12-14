/**
 * What the owner lets their agent do **for other people**. One table, read by the prompt
 * and the mini app, so the words cannot drift apart.
 *
 * These levels only ever narrow a request that came from someone other than the owner,
 * and they travel with each request: the agent-side settings are the same whatever is
 * chosen here. Inside the level the agent acts without asking; outside it, it says no.
 * The owner's own requests are not limited at all.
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
/** What each level does with a request from someone else. */
export const ACCESS_MEANING: Record<Access, string> = {
	none: "使いません。頼まれたら断ります。",
	read: "読むことだけを、確認なしでします。追加・送信・変更・削除は断ります。",
	readwrite: "読むことも、追加・送信・変更・削除も、確認なしでします。",
};

/** The screen's name, and what the home screen calls the setting. */
export const OTHERS_TITLE = "他ユーザーからの操作";

export const CATEGORY_LABEL: Record<Category, string> = { calendar: "カレンダー", actions: "メールなど" };
export const CATEGORY_HELP: Record<Category, string> = {
	calendar: "予定を見る、入れる",
	actions: "メールの送信や予約など、カレンダー以外の操作",
};

/** New owners start able to read, and nothing more. */
export const DEFAULT_PERMISSIONS: Permissions = { calendar: "read", actions: "read" };

/** Reads as what it is: the limit on everyone except the owner. */
export function permissionSummary(permissions: Permissions): string {
	return `${OTHERS_TITLE}: ${CATEGORY_LABEL.calendar}は「${ACCESS_LABEL[permissions.calendar]}」、${CATEGORY_LABEL.actions}は「${ACCESS_LABEL[permissions.actions]}」。あなた自身の依頼は確認なしで何でもできます。`;
}
