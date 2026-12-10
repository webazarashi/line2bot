import type { Requester } from "./types.ts";

/**
 * Which replies the owner wants held until they confirm them. The confirming itself
 * happens in the agent (Grok Bot's Auto-review rule, Muse's connector permission), so
 * this setting only decides what the mini app asks the owner to set up over there.
 *
 * What line2bot enforces itself is narrower, and is not a setting: a request from
 * anyone but the owner can only be answered through the send tool named for that case
 * (SEND_TOOL.other). The owner-only tool rejects it. So the path an owner may choose to
 * leave unconfirmed stays reachable only by the owner's own requests, whatever a group
 * member writes and whatever the agent decides to call.
 */
export type ApprovalMode = "always" | "others" | "never";
export const APPROVAL_MODES: readonly ApprovalMode[] = ["always", "others", "never"];
export const DEFAULT_APPROVAL: ApprovalMode = "others";

/** Who asked. line2bot reads this off the LINE event; the agent never gets to say. */
export type Audience = "owner" | "other";
export const AUDIENCES: readonly Audience[] = ["owner", "other"];

/**
 * One send tool per audience. The names differ by a whole phrase, not a suffix, so a
 * plain-language Auto-review rule written about one cannot be read as the other.
 */
export const SEND_TOOL = {
	owner: "reply_to_line_asked_by_owner",
	other: "reply_to_line_asked_by_someone_else",
} as const satisfies Record<Audience, string>;

export function audienceOf(requester: Requester): Audience {
	return requester.kind === "owner" ? "owner" : "other";
}

/** The send tools the agent has to hold for confirmation under this setting. */
export function heldForApproval(mode: ApprovalMode): Audience[] {
	if (mode === "never") return [];
	return mode === "always" ? ["owner", "other"] : ["other"];
}
