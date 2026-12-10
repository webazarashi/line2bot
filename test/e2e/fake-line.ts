import { createHmac, randomBytes } from "node:crypto";
import { bearer, listen, sendJson, type Listening } from "./http.ts";

export type Source = { type: "user"; userId: string } | { type: "group"; groupId: string; userId?: string };
export type WebhookEvent = {
	type: string;
	mode: "active";
	timestamp: number;
	webhookEventId: string;
	deliveryContext: { isRedelivery: boolean };
	source: Source;
	replyToken?: string;
	[field: string]: unknown;
};
export type LineMessage = { type: string; sender?: { name?: string; iconUrl?: string }; [field: string]: unknown };
export type SentMessage = { id: string; quoteToken?: string };
export type ReplyCall = {
	at: number;
	replyToken: string;
	chat: string | null;
	status: number;
	error: string | null;
	messages: LineMessage[];
	sentMessages: SentMessage[];
};
export type ApiCall = { at: number; method: string; path: string; status: number; body: string };
export type Postback = { label: string; data: string; displayText?: string };

type IssuedToken = { chat: string; issuedAt: number; used: boolean };
type Group = { name: string; members: Set<string> };

export type FakeLineOptions = {
	channelSecret: string;
	accessToken: string;
	loginChannelId: string;
	botUserId: string;
	tokenTtlMs: number;
};

export const BOT_MENTION = "@line2bot";
const QUOTABLE = new Set(["text", "textV2", "sticker", "image", "video", "template", "flex"]);

export function lineUserId(): string {
	return `U${randomBytes(16).toString("hex")}`;
}

export function lineGroupId(): string {
	return `C${randomBytes(16).toString("hex")}`;
}

export function sign(body: string, channelSecret: string): string {
	return createHmac("sha256", channelSecret).update(body, "utf8").digest("base64");
}

export function chatKey(source: Source): string {
	return source.type === "user" ? `u:${source.userId}` : `g:${source.groupId}`;
}

export class FakeLine {
	readonly options: FakeLineOptions;
	readonly calls: ApiCall[] = [];
	readonly replies: ReplyCall[] = [];
	target: string | null = null;
	private server: Listening | null = null;
	private readonly tokens = new Map<string, IssuedToken>();
	private readonly quoteTokens = new Map<string, string>();
	private readonly groups = new Map<string, Group>();
	private messageSeq = 0;

	constructor(options: FakeLineOptions) {
		this.options = options;
	}

	get url(): string {
		if (!this.server) throw new Error("fake LINE is not started");
		return this.server.url;
	}

	async start(): Promise<this> {
		this.server = await listen(async (req, res, body) => {
			const url = new URL(req.url ?? "/", "http://fake");
			const reply = (status: number, payload: unknown) => {
				this.calls.push({ at: Date.now(), method: req.method ?? "", path: url.pathname, status, body });
				sendJson(res, status, payload);
			};
			if (url.pathname === "/oauth2/v2.1/verify" && req.method === "POST") {
				const [status, payload] = this.verify(new URLSearchParams(body));
				return reply(status, payload);
			}
			if (bearer(req) !== this.options.accessToken) {
				return reply(401, { message: "Authentication failed. Confirm that the access token in the authorization header is valid." });
			}
			const member = /^\/v2\/bot\/group\/([^/]+)\/member\/([^/]+)$/.exec(url.pathname);
			const summary = /^\/v2\/bot\/group\/([^/]+)\/summary$/.exec(url.pathname);
			if (req.method === "POST" && url.pathname === "/v2/bot/message/reply") {
				const [status, payload] = this.reply(body);
				return reply(status, payload);
			}
			if (req.method === "POST" && url.pathname === "/v2/bot/chat/loading/start") {
				const { chatId, loadingSeconds } = parseJson(body) ?? {};
				const validSeconds = loadingSeconds === undefined || (Number.isInteger(loadingSeconds) && loadingSeconds >= 5 && loadingSeconds <= 60 && loadingSeconds % 5 === 0);
				if (typeof chatId !== "string" || !/^U[0-9a-f]{32}$/.test(chatId) || !validSeconds) {
					return reply(400, { message: "The request body has 1 error(s)", details: [{ message: "invalid chatId or loadingSeconds", property: "chatId" }] });
				}
				return reply(202, {});
			}
			if (req.method === "GET" && member) {
				const [, groupId, userId] = member;
				const group = this.groups.get(groupId);
				if (!group?.members.has(userId)) return reply(404, { message: "Not found" });
				return reply(200, { displayName: `member-${userId.slice(1, 7)}`, userId, pictureUrl: "https://profile.line-scdn.net/fake" });
			}
			if (req.method === "GET" && summary) {
				const group = this.groups.get(summary[1]);
				if (!group) return reply(404, { message: "Not found" });
				return reply(200, { groupId: summary[1], groupName: group.name, pictureUrl: "https://profile.line-scdn.net/fake-group" });
			}
			return reply(404, { message: "Not found" });
		});
		return this;
	}

	async close(): Promise<void> {
		await this.server?.close();
		this.server = null;
	}

	setGroup(groupId: string, name: string, members: string[]): void {
		this.groups.set(groupId, { name, members: new Set(members) });
	}

	removeMember(groupId: string, userId: string): void {
		this.groups.get(groupId)?.members.delete(userId);
	}

	removeGroup(groupId: string): void {
		this.groups.delete(groupId);
	}

	text(source: Source, text: string, extra: { quotedMessageId?: string } = {}): WebhookEvent {
		const mentionAt = text.indexOf(BOT_MENTION);
		const quoteToken = randomBytes(24).toString("base64url");
		this.quoteTokens.set(quoteToken, chatKey(source));
		return this.event("message", source, true, {
			message: {
				id: this.nextMessageId(),
				type: "text",
				quoteToken,
				text,
				...(mentionAt >= 0 && {
					mention: {
						mentionees: [{ index: mentionAt, length: BOT_MENTION.length, type: "user", userId: this.options.botUserId, isSelf: true }],
					},
				}),
				...(extra.quotedMessageId && { quotedMessageId: extra.quotedMessageId }),
			},
		});
	}

	postback(source: Source, data: string): WebhookEvent {
		return this.event("postback", source, true, { postback: { data } });
	}

	follow(userId: string): WebhookEvent {
		return this.event("follow", { type: "user", userId }, true, { follow: { isUnblocked: false } });
	}

	unfollow(userId: string): WebhookEvent {
		return this.event("unfollow", { type: "user", userId }, false);
	}

	join(groupId: string): WebhookEvent {
		return this.event("join", { type: "group", groupId }, true);
	}

	leave(groupId: string): WebhookEvent {
		return this.event("leave", { type: "group", groupId }, false);
	}

	memberLeft(groupId: string, userIds: string[]): WebhookEvent {
		return this.event("memberLeft", { type: "group", groupId }, false, {
			left: { members: userIds.map((userId) => ({ type: "user", userId })) },
		});
	}

	unsend(source: Source, messageId: string): WebhookEvent {
		return this.event("unsend", source, false, { unsend: { messageId } });
	}

	async send(events: WebhookEvent[], options: { redelivery?: boolean } = {}): Promise<void> {
		const payload = events.map((event) => (options.redelivery ? { ...event, deliveryContext: { isRedelivery: true } } : event));
		const body = JSON.stringify({ destination: this.options.botUserId, events: payload });
		const res = await this.post(body, sign(body, this.options.channelSecret));
		if (res.status !== 200) {
			throw new Error(`POST /webhook answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
		}
	}

	post(body: string, signature: string): Promise<Response> {
		if (!this.target) throw new Error("fake LINE has no webhook target");
		return fetch(`${this.target}/webhook`, {
			method: "POST",
			headers: { "content-type": "application/json; charset=utf-8", "x-line-signature": signature },
			body,
		});
	}

	repliesTo(event: WebhookEvent): ReplyCall[] {
		return this.replies.filter((call) => call.replyToken === event.replyToken);
	}

	delivered(event: WebhookEvent): ReplyCall | undefined {
		return this.repliesTo(event).find((call) => call.status === 200);
	}

	findSent(needle: string): { call: ReplyCall; message: LineMessage; id: string } | undefined {
		for (const call of this.replies) {
			if (call.status !== 200) continue;
			const index = call.messages.findIndex((message) => JSON.stringify(message).includes(needle));
			if (index >= 0) return { call, message: call.messages[index], id: call.sentMessages[index].id };
		}
		return undefined;
	}

	private event(type: string, source: Source, withToken: boolean, fields: Record<string, unknown> = {}): WebhookEvent {
		const event: WebhookEvent = {
			type,
			mode: "active",
			timestamp: Date.now(),
			webhookEventId: ulid(),
			deliveryContext: { isRedelivery: false },
			source,
			...fields,
		};
		if (withToken) {
			event.replyToken = randomBytes(16).toString("hex");
			this.tokens.set(event.replyToken, { chat: chatKey(source), issuedAt: Date.now(), used: false });
		}
		return event;
	}

	private reply(body: string): [number, unknown] {
		const request = parseJson(body);
		const replyToken = typeof request?.replyToken === "string" ? request.replyToken : "";
		const messages: LineMessage[] = Array.isArray(request?.messages) ? request.messages : [];
		const issued = this.tokens.get(replyToken);
		const call: ReplyCall = { at: Date.now(), replyToken, chat: issued?.chat ?? null, status: 400, error: null, messages, sentMessages: [] };
		this.replies.push(call);
		const fail = (message: string): [number, unknown] => {
			call.error = message;
			return [400, message === "Invalid reply token" ? { message } : { message: "The request body has 1 error(s)", details: [{ message }] }];
		};
		if (!issued || issued.used || Date.now() - issued.issuedAt > this.options.tokenTtlMs) return fail("Invalid reply token");
		const problem = messageProblem(messages, (token) => this.quoteTokens.get(token) === issued.chat);
		if (problem) return fail(problem);
		issued.used = true;
		call.status = 200;
		call.sentMessages = messages.map((message) => {
			const sent: SentMessage = { id: this.nextMessageId() };
			if (QUOTABLE.has(message.type)) {
				sent.quoteToken = randomBytes(24).toString("base64url");
				this.quoteTokens.set(sent.quoteToken, issued.chat);
			}
			return sent;
		});
		return [200, { sentMessages: call.sentMessages }];
	}

	private verify(form: URLSearchParams): [number, unknown] {
		const idToken = form.get("id_token") ?? "";
		const match = /^idt:(U[0-9a-f]{32})$/.exec(idToken);
		if (!match) return [400, { error: "invalid_request", error_description: "Invalid IdToken." }];
		if (form.get("client_id") !== this.options.loginChannelId) {
			return [400, { error: "invalid_request", error_description: "Invalid IdToken Audience." }];
		}
		const iat = Math.floor(Date.now() / 1000);
		return [200, { iss: "https://access.line.me", sub: match[1], aud: this.options.loginChannelId, exp: iat + 3600, iat, amr: ["linesso"] }];
	}

	private nextMessageId(): string {
		this.messageSeq += 1;
		return String(580000000000000000n + BigInt(this.messageSeq));
	}
}

function messageProblem(messages: LineMessage[], quoteTokenOk: (token: string) => boolean): string | null {
	if (messages.length < 1 || messages.length > 5) return "messages must hold 1 to 5 items";
	for (const message of messages) {
		const name = message.sender?.name;
		if (name !== undefined && (name.length > 20 || name.includes("LINE"))) return `invalid sender.name: ${name}`;
		if (message.type === "text" && (typeof message.text !== "string" || message.text.length > 5000)) return "text must be 1 to 5000 chars";
		if (typeof message.quoteToken === "string" && !quoteTokenOk(message.quoteToken)) return "invalid quoteToken";
	}
	for (const action of postbacks(messages)) {
		if (action.data.length > 300) return `postback data over 300 chars: ${action.data}`;
	}
	return null;
}

export function postbacks(value: unknown): Postback[] {
	if (Array.isArray(value)) return value.flatMap(postbacks);
	if (!value || typeof value !== "object") return [];
	const record = value as Record<string, unknown>;
	const own = record.type === "postback" && typeof record.data === "string" ? [record as unknown as Postback] : [];
	return [...own, ...Object.values(record).flatMap(postbacks)];
}

function parseJson(body: string): Record<string, any> | null {
	try {
		return JSON.parse(body);
	} catch {
		return null;
	}
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function ulid(): string {
	let time = Date.now();
	let head = "";
	for (let i = 0; i < 10; i++) {
		head = CROCKFORD[time % 32] + head;
		time = Math.floor(time / 32);
	}
	const tail = Array.from(randomBytes(16), (byte) => CROCKFORD[byte % 32]).join("");
	return head + tail;
}
