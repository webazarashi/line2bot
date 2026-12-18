import { runDurableObjectAlarm } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { expect, vi } from "vitest";
import { z } from "zod";
import type { LineGroupId, LineUserId } from "../../src/domain/ids.ts";
import type { Permissions } from "../../src/domain/permissions.ts";
import { issueMcpToken } from "../../src/mcp/tokens.ts";
import { issueWatchKey, watchUrl } from "../../src/watch.ts";
import { untilAborted } from "../timeouts.ts";
import { config, freshDb, user } from "./helpers.ts";

export type Call = { url: URL; method: string; auth: string | null; body: unknown };
export type ReplyCall = { replyToken: string; messages: { type: string; text?: string; altText?: string; quoteToken?: string; sender?: { name: string }; contents?: unknown }[] };

export const GROK_URL = "https://grok.test/automations/webhook/test-routine";
export const GROK_KEY = "crsr_test_key";

export function groupName(groupId: string): string {
	return `グループ${groupId.slice(-4)}`;
}

function isReply(body: unknown): body is ReplyCall {
	return typeof body === "object" && body !== null && "replyToken" in body && "messages" in body;
}

export function fakeNetwork() {
	const calls: Call[] = [];
	const absent = new Set<string>();
	const goneGroups = new Set<string>();
	let summaryStatus = 200;
	let memberStatus: number | "network error" = 200;
	const sentIds: string[][] = [];
	let nextMessageId = 70_000;
	let grokStatus: number | "hang" = 200;
	let grokBody: unknown = { success: false };
	let replyStatus: number | "network error" | "hang" = 200;
	let relayStatus: number | "network error" = 202;
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const req = new Request(input, init);
		const url = new URL(req.url);
		const text = req.method === "GET" ? "" : await req.text();
		const body: unknown = text.startsWith("{") ? JSON.parse(text) : text;
		calls.push({ url, method: req.method, auth: req.headers.get("authorization"), body });
		if (url.origin === config.lineApiBase) {
			if (url.pathname === "/v2/bot/message/reply") {
				if (replyStatus === "network error") throw new TypeError("Network connection lost.");
				if (replyStatus === "hang") return untilAborted(req.signal);
				if (replyStatus !== 200 || !isReply(body)) return Response.json({ message: "Invalid reply token" }, { status: replyStatus });
				const ids = body.messages.map(() => String(nextMessageId++));
				sentIds.push(ids);
				return Response.json({ sentMessages: ids.map((id) => ({ id })) });
			}
			if (url.pathname === "/v2/bot/chat/loading/start") return Response.json({}, { status: 202 });
			if (url.pathname.includes("/member/")) {
				const userId = url.pathname.split("/").at(-1) ?? "";
				if (memberStatus === "network error") throw new TypeError("Network connection lost.");
				if (memberStatus !== 200) return Response.json({ message: "error" }, { status: memberStatus });
				return absent.has(userId) ? Response.json({ message: "Not found" }, { status: 404 }) : Response.json({ userId, displayName: "x" });
			}
			const summary = /^\/v2\/bot\/group\/([^/]+)\/summary$/.exec(url.pathname)?.[1];
			if (summary) {
				if (goneGroups.has(summary)) return Response.json({ message: "Not found" }, { status: 404 });
				if (summaryStatus !== 200) return Response.json({ message: "error" }, { status: summaryStatus });
				return Response.json({ groupId: summary, groupName: groupName(summary), pictureUrl: `https://profile.line-scdn.net/${summary}` });
			}
		}
		if (url.origin === config.lineLoginBase && url.pathname === "/oauth2/v2.1/verify" && typeof body === "string") {
			const form = new URLSearchParams(body);
			const sub = /^idt:(U[0-9a-f]{32})$/.exec(form.get("id_token") ?? "")?.[1];
			if (!sub || form.get("client_id") !== config.miniappChannelId) return Response.json({ error: "invalid_request", error_description: "Invalid IdToken." }, { status: 400 });
			return Response.json({ iss: "https://access.line.me", sub, aud: config.miniappChannelId, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) });
		}
		if (url.href === config.museRelay?.url) {
			if (relayStatus === "network error") throw new TypeError("Network connection lost.");
			return Response.json({}, { status: relayStatus });
		}
		if (url.href === GROK_URL) {
			if (grokStatus === "hang") return untilAborted(req.signal);
			return grokStatus === 200 ? Response.json({ success: true, runUuid: `run-${calls.length}` }) : Response.json(grokBody, { status: grokStatus });
		}
		return new Response("unexpected", { status: 599 });
	});
	return {
		calls,
		sentIds,
		relayAnswers: (status: number | "network error") => {
			relayStatus = status;
		},
		replies: (): ReplyCall[] => calls.flatMap((c) => (c.url.pathname === "/v2/bot/message/reply" && isReply(c.body) ? [c.body] : [])),
		wakes: (): { request_id: string; prompt: string; type: string; v: number }[] =>
			calls.flatMap((c) => {
				const b = c.body;
				if (c.url.href !== GROK_URL || typeof b !== "object" || b === null || !("request_id" in b) || !("prompt" in b)) return [];
				return [{ request_id: String(b.request_id), prompt: String(b.prompt), type: "type" in b ? String(b.type) : "", v: "v" in b ? Number(b.v) : 0 }];
			}),
		wakeCalls: () => calls.filter((c) => c.url.href === GROK_URL),
		loadings: () => calls.filter((c) => c.url.pathname === "/v2/bot/chat/loading/start"),
		setAbsent: (userId: string) => absent.add(userId),
		setGroupGone: (groupId: string) => goneGroups.add(groupId),
		setSummaryStatus: (status: number) => {
			summaryStatus = status;
		},
		setMemberStatus: (status: number | "network error") => {
			memberStatus = status;
		},
		memberChecks: () => calls.filter((c) => c.url.pathname.includes("/member/")).map((c) => c.url.pathname.split("/").at(-1)),
		setGrokStatus: (status: number | "hang", body: unknown = { success: false }) => {
			grokStatus = status;
			grokBody = body;
		},
		setReplyStatus: (status: number | "network error" | "hang") => {
			replyStatus = status;
		},
	};
}

export async function linkedUser(id: LineUserId, name: string): Promise<void> {
	const store = await freshDb();
	await store.putUser(user(id, name), Date.now());
	await store.putConnection(id, { kind: "grok", webhookUrl: GROK_URL, webhookKey: GROK_KEY }, Date.now());
}

/** A Muse owner as the mini app leaves one: connected, holding an MCP key and a watch URL. */
export async function museOwner(id: LineUserId, name: string, permissions?: Permissions): Promise<{ token: string; watchUrl: string }> {
	const store = await freshDb();
	await store.putUser(user(id, name, "muse", permissions), Date.now());
	await store.putConnection(id, { kind: "muse" }, Date.now());
	const token = await issueMcpToken(env.DB, id, "muse", Date.now());
	return { token, watchUrl: watchUrl(config.publicBaseUrl, await issueWatchKey(env.DB, id, Date.now())) };
}

export type WatchReply = { status: number; pending: string[] | null; cacheControl: string | null };

/** What Muse's hook sees: the request_ids still waiting, or null when the URL is not found. */
export async function readWatch(url: string): Promise<WatchReply> {
	const res = await exports.default.fetch(url);
	const cacheControl = res.headers.get("cache-control");
	if (res.status !== 200) return { status: res.status, pending: null, cacheControl };
	const body: unknown = await res.json();
	const pending = typeof body === "object" && body !== null && "pending" in body && Array.isArray(body.pending) ? body.pending.map(String) : null;
	expect(Object.keys(body ?? {})).toEqual(["pending"]);
	return { status: res.status, pending, cacheControl };
}

let eventSeq = 0;
export function eventId(): string {
	eventSeq += 1;
	return `01JEVENT${String(eventSeq).padStart(18, "0")}`;
}

function common(replyToken: string | null) {
	return { webhookEventId: eventId(), timestamp: Date.now(), mode: "active", deliveryContext: { isRedelivery: false }, ...(replyToken ? { replyToken } : {}) };
}

let messageSeq = 1000;
export function dmText(from: LineUserId, text: string, replyToken: string) {
	messageSeq += 1;
	return { ...common(replyToken), type: "message", source: { type: "user", userId: from }, message: { type: "text", id: String(messageSeq), quoteToken: `qt-${messageSeq}`, text } };
}

export function groupMention(group: LineGroupId, from: LineUserId, text: string, replyToken: string, quotedMessageId?: string) {
	messageSeq += 1;
	const mention = `@bot ${text}`;
	return {
		...common(replyToken),
		type: "message",
		source: { type: "group", groupId: group, userId: from },
		message: {
			type: "text",
			id: String(messageSeq),
			quoteToken: `qt-${messageSeq}`,
			text: mention,
			mention: { mentionees: [{ index: 0, length: 4, type: "user", userId: "Ubot", isSelf: true }] },
			...(quotedMessageId ? { quotedMessageId } : {}),
		},
	};
}

export function groupQuote(group: LineGroupId, from: LineUserId, text: string, replyToken: string, quotedMessageId: string) {
	messageSeq += 1;
	return {
		...common(replyToken),
		type: "message",
		source: { type: "group", groupId: group, userId: from },
		message: { type: "text", id: String(messageSeq), quoteToken: `qt-${messageSeq}`, text, quotedMessageId },
	};
}

export function postback(source: { type: "user"; userId: LineUserId } | { type: "group"; groupId: LineGroupId; userId?: LineUserId }, data: string, replyToken: string) {
	return { ...common(replyToken), type: "postback", source, postback: { data } };
}

export function leave(group: LineGroupId) {
	return { ...common(null), type: "leave", source: { type: "group", groupId: group } };
}

export function memberLeft(group: LineGroupId, ...users: LineUserId[]) {
	return { ...common(null), type: "memberLeft", source: { type: "group", groupId: group }, left: { members: users.map((userId) => ({ type: "user", userId })) } };
}

export function unsend(from: LineUserId, messageId: string) {
	return { ...common(null), type: "unsend", source: { type: "user", userId: from }, unsend: { messageId } };
}

export function unfollow(from: LineUserId) {
	return { ...common(null), type: "unfollow", source: { type: "user", userId: from } };
}

export async function sign(body: string, secret = config.channelSecret): Promise<string> {
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
	return btoa(String.fromCharCode(...mac));
}

export async function postWebhook(...events: unknown[]): Promise<Response> {
	const body = JSON.stringify({ destination: "Ubot", events });
	return exports.default.fetch("https://line2bot.test/webhook", { method: "POST", headers: { "x-line-signature": await sign(body) }, body });
}

const toolResult = z.object({
	result: z.object({
		structuredContent: z.record(z.string(), z.unknown()).optional(),
		content: z.array(z.object({ type: z.string(), text: z.string() })),
		isError: z.boolean().optional(),
	}),
});

export function rpc(token: string | null, body: unknown, extra: Record<string, string> = {}): Promise<Response> {
	const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...extra };
	if (token) headers.authorization = `Bearer ${token}`;
	return exports.default.fetch("https://line2bot.test/mcp", { method: "POST", headers, body: JSON.stringify(body) });
}

export async function callTool(token: string, name: string, args: Record<string, unknown>) {
	const res = await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
	expect(res.status).toBe(200);
	const data = (await res.text()).split("\n").find((line) => line.startsWith("data: ")) ?? "data: null";
	const { result } = toolResult.parse(JSON.parse(data.slice("data: ".length)));
	if (!result.isError) expect(JSON.parse(result.content[0]?.text ?? "null")).toEqual(result.structuredContent);
	return result;
}

export function chat(key: string) {
	return exports.ChatDO.getByName(key);
}

export async function runAlarm(key: string): Promise<boolean> {
	return runDurableObjectAlarm(chat(key));
}

export function postbackData(message: ReplyCall["messages"][number] | undefined): string[] {
	const contents = message?.contents;
	if (typeof contents !== "object" || contents === null || !("footer" in contents)) return [];
	const footer = contents.footer;
	if (typeof footer !== "object" || footer === null || !("contents" in footer) || !Array.isArray(footer.contents)) return [];
	return footer.contents.flatMap((b: unknown) =>
		typeof b === "object" && b !== null && "action" in b && typeof b.action === "object" && b.action !== null && "data" in b.action ? [String(b.action.data)] : [],
	);
}

export function buttonFor(message: ReplyCall["messages"][number] | undefined, label: string): string {
	const contents = message?.contents;
	const footer = typeof contents === "object" && contents !== null && "footer" in contents ? contents.footer : null;
	const buttons: unknown[] = typeof footer === "object" && footer !== null && "contents" in footer && Array.isArray(footer.contents) ? footer.contents : [];
	for (const b of buttons) {
		const action = typeof b === "object" && b !== null && "action" in b ? b.action : null;
		if (typeof action === "object" && action !== null && "label" in action && action.label === label && "data" in action) return String(action.data);
	}
	throw new Error(`no button labelled ${label}`);
}

export { env };
