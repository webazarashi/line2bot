import { z } from "zod";
import {
	parseBotName,
	parseJobId,
	parseJobRef,
	parseLineGroupId,
	parseLineMessageId,
	parseLineUserId,
	parseSavedBotName,
	parseTokenRowId,
	parseWebhookEventId,
} from "./domain/ids.ts";
import { ANSWER_BUTTONS_MAX, ANSWER_TEXT_MAX, EVENT_STATUSES } from "./domain/types.ts";

function branded<T>(parse: (s: string) => T | null, what: string) {
	return z.string().transform((s, ctx) => {
		const value = parse(s);
		if (value !== null) return value;
		ctx.addIssue({ code: "custom", message: `not a ${what}` });
		return z.NEVER;
	});
}

export const zLineUserId = branded(parseLineUserId, "LINE user id");
export const zLineGroupId = branded(parseLineGroupId, "LINE group id");
export const zJobId = branded(parseJobId, "job id");
export const zJobRef = branded(parseJobRef, "job ref");
export const zWebhookEventId = branded(parseWebhookEventId, "webhook event id");
export const zLineMessageId = branded(parseLineMessageId, "LINE message id");
/** A nickname the owner sends now. */
export const zBotName = branded(parseBotName, "bot name");
/** A nickname read back from D1 or a stored job. */
export const zSavedBotName = branded(parseSavedBotName, "saved bot name");
export const zTokenRowId = z.number().transform((n, ctx) => {
	const value = parseTokenRowId(n);
	if (value !== null) return value;
	ctx.addIssue({ code: "custom", message: "not a token row id" });
	return z.NEVER;
});

export const zAccess = z.enum(["none", "read", "readwrite"]);
/** The calendar keeps at least read, so "none" is not on offer any more. */
export const zCalendarAccess = z.enum(["read", "readwrite"]);
/** Rows written before the calendar lost its "none" read back as the lowest level left. */
export const zStoredCalendarAccess = zAccess.transform((access) => (access === "none" ? "read" : access));
export const zAgentKind = z.enum(["muse", "grok"]);
export const zConnectionFailure = z.enum(["agent_key_invalid", "agent_paused"]);
export const zFailReason = z.enum(["wake_rejected", ...zConnectionFailure.options, "agent_busy", "dispatch_exhausted", "member_unknown", "no_answer", "owner_left", "owner_unlinked", "requester_left", "owner_blocked", "unsent"]);

export const zAgentButton = z.object({ label: z.string().min(1).max(20), value: z.string().min(1).max(200) });
export const zEventStatus = z.enum(EVENT_STATUSES);
const zDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A card as stored with its job, after the MCP boundary has read the agent's input (server.ts). */
export const zAnswerCard = z.object({
	type: z.literal("event"),
	status: zEventStatus,
	title: z.string(),
	when: z.union([
		z.object({ allDay: z.literal(true), start: zDay, end: zDay.optional() }),
		z.object({ allDay: z.literal(false), start: z.number(), end: z.number().optional() }),
	]),
	location: z.string().optional(),
	note: z.string().optional(),
	url: z.string().optional(),
});
export const zAgentAnswer = z.object({
	text: z.string().min(1).max(ANSWER_TEXT_MAX),
	buttons: z.array(zAgentButton).max(ANSWER_BUTTONS_MAX),
	card: zAnswerCard.optional(),
});
