import { z } from "zod";
import { type ChatKey, dmChatKey, groupChatKey } from "../domain/ids.ts";
import { stripSelfMentions } from "../domain/mention.ts";
import { zLineGroupId, zLineMessageId, zLineUserId, zWebhookEventId } from "../schemas.ts";

const zChat = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("dm"), userId: zLineUserId }),
	z.object({ kind: z.literal("group"), groupId: zLineGroupId }),
]);

const common = { id: zWebhookEventId, timestamp: z.number(), replyToken: z.string().nullable() };

export const inboundEventSchema = z.discriminatedUnion("t", [
	z.object({
		...common,
		t: z.literal("text"),
		chat: zChat,
		sender: zLineUserId.nullable(),
		messageId: zLineMessageId,
		quoteToken: z.string().nullable(),
		text: z.string(),
		mentioned: z.boolean(),
		quotedMessageId: zLineMessageId.nullable(),
	}),
	z.object({ ...common, t: z.literal("postback"), chat: zChat, sender: zLineUserId.nullable(), data: z.string() }),
	z.object({ ...common, t: z.literal("follow"), userId: zLineUserId }),
	z.object({ ...common, t: z.literal("unfollow"), userId: zLineUserId }),
	z.object({ ...common, t: z.literal("join"), groupId: zLineGroupId }),
	z.object({ ...common, t: z.literal("leave"), groupId: zLineGroupId }),
	z.object({ ...common, t: z.literal("memberLeft"), groupId: zLineGroupId, userIds: z.array(zLineUserId) }),
	z.object({ ...common, t: z.literal("unsend"), chat: zChat, messageId: zLineMessageId }),
]);

export type InboundEvent = z.output<typeof inboundEventSchema>;
export type Chat = z.output<typeof zChat>;

export function chatKeyOf(ev: InboundEvent): ChatKey {
	switch (ev.t) {
		case "follow":
		case "unfollow":
			return dmChatKey(ev.userId);
		case "join":
		case "leave":
		case "memberLeft":
			return groupChatKey(ev.groupId);
		default:
			return ev.chat.kind === "dm" ? dmChatKey(ev.chat.userId) : groupChatKey(ev.chat.groupId);
	}
}

const lineSource = z.discriminatedUnion("type", [
	z.object({ type: z.literal("user"), userId: zLineUserId }),
	z.object({ type: z.literal("group"), groupId: zLineGroupId, userId: zLineUserId.optional() }),
	z.object({ type: z.literal("room") }),
]);

const lineCommon = {
	webhookEventId: zWebhookEventId,
	timestamp: z.number(),
	source: lineSource,
	replyToken: z.string().optional(),
};

const lineEvent = z.discriminatedUnion("type", [
	z.object({
		...lineCommon,
		type: z.literal("message"),
		message: z.union([
			z.object({
				type: z.literal("text"),
				id: zLineMessageId,
				text: z.string(),
				quoteToken: z.string().optional(),
				quotedMessageId: zLineMessageId.optional(),
				mention: z
					.object({
						mentionees: z.array(
							z.object({ index: z.number().int().min(0), length: z.number().int().min(0), isSelf: z.boolean().optional() }),
						),
					})
					.optional(),
			}),
			z.object({ type: z.string() }),
		]),
	}),
	z.object({ ...lineCommon, type: z.literal("postback"), postback: z.object({ data: z.string() }) }),
	z.object({ ...lineCommon, type: z.literal("follow") }),
	z.object({ ...lineCommon, type: z.literal("unfollow") }),
	z.object({ ...lineCommon, type: z.literal("join") }),
	z.object({ ...lineCommon, type: z.literal("leave") }),
	z.object({
		...lineCommon,
		type: z.literal("memberLeft"),
		left: z.object({ members: z.array(z.object({ userId: zLineUserId })) }),
	}),
	z.object({ ...lineCommon, type: z.literal("unsend"), unsend: z.object({ messageId: zLineMessageId }) }),
]);

const envelope = z.object({ destination: z.string(), events: z.array(z.unknown()) });

type LineEvent = z.output<typeof lineEvent>;

function toInbound(ev: LineEvent): InboundEvent | null {
	const src = ev.source;
	if (src.type === "room") return null;
	const base = { id: ev.webhookEventId, timestamp: ev.timestamp, replyToken: ev.replyToken ?? null };
	const chat: Chat = src.type === "user" ? { kind: "dm", userId: src.userId } : { kind: "group", groupId: src.groupId };
	const sender = src.userId ?? null;
	switch (ev.type) {
		case "message": {
			const m = ev.message;
			if (!("id" in m)) return null;
			const { mentioned, text } = stripSelfMentions(
				m.text,
				(m.mention?.mentionees ?? []).map((x) => ({ index: x.index, length: x.length, isSelf: x.isSelf === true })),
			);
			const quotedMessageId = m.quotedMessageId ?? null;
			if (chat.kind === "group" && !mentioned && quotedMessageId === null) return null;
			return { ...base, t: "text", chat, sender, messageId: m.id, quoteToken: m.quoteToken ?? null, text, mentioned, quotedMessageId };
		}
		case "postback":
			return { ...base, t: "postback", chat, sender, data: ev.postback.data };
		case "follow":
		case "unfollow":
			return src.type === "user" ? { ...base, t: ev.type, userId: src.userId } : null;
		case "join":
		case "leave":
			return src.type === "group" ? { ...base, t: ev.type, groupId: src.groupId } : null;
		case "memberLeft":
			return src.type === "group" ? { ...base, t: "memberLeft", groupId: src.groupId, userIds: ev.left.members.map((m) => m.userId) } : null;
		case "unsend":
			return { ...base, t: "unsend", chat, messageId: ev.unsend.messageId };
	}
}

export function parseWebhook(body: string): InboundEvent[] | null {
	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		return null;
	}
	const env = envelope.safeParse(json);
	if (!env.success) return null;
	const events: InboundEvent[] = [];
	for (const raw of env.data.events) {
		const parsed = lineEvent.safeParse(raw);
		const ev = parsed.success ? toInbound(parsed.data) : null;
		if (ev) events.push(ev);
	}
	return events;
}
