import type { FakeAgent } from "./fake-agent.ts";
import { postbacks, type FakeLine, type Postback, type ReplyCall } from "./fake-line.ts";

export type Ctx = {
	line: FakeLine;
	agent: FakeAgent;
	worker: string;
	workerName: string;
	replyWindowMs: number;
	app: AppClient;
};

export const PICKUP_LABEL = "結果を見る";
export const RAW_LINE_ID = /[UCR][0-9a-f]{32}/;
const PERMISSIONS = { calendar: "read", actions: "none" };

export function check(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

export function botLabel(botName: string): string {
	return `${botName}さんのbot`;
}

export class AppClient {
	readonly base: string;

	constructor(base: string) {
		this.base = base;
	}

	async session(userId: string): Promise<string> {
		const { session } = await this.call(null, "POST", "/api/session", { idToken: `idt:${userId}` });
		check(typeof session === "string", "POST /api/session returned no session string");
		return session;
	}

	async call(session: string | null, method: string, path: string, body?: unknown): Promise<any> {
		const res = await this.raw(session, method, path, body);
		const text = await res.text();
		if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}: ${text.slice(0, 300)}`);
		return text ? JSON.parse(text) : null;
	}

	raw(session: string | null, method: string, path: string, body?: unknown): Promise<Response> {
		return fetch(`${this.base}${path}`, {
			method,
			headers: {
				...(session && { authorization: `Bearer ${session}` }),
				...(body !== undefined && { "content-type": "application/json" }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	}
}

export type GrokUser = { userId: string; botName: string; session: string; routine: string; bearer: string };

// Both follow the mini app's order: take the handoff keys for the prompt, then save
// what the agent answered with.
export async function linkGrok(ctx: Ctx, userId: string, botName: string): Promise<GrokUser> {
	const session = await saveSettings(ctx, userId, botName);
	const { token } = await ctx.app.call(session, "POST", "/api/me/mcp-token", { kind: "grok" });
	check(typeof token === "string", "POST /api/me/mcp-token returned no token");
	const routine = ctx.agent.addRoutine(botName);
	ctx.agent.setMcpBearer(routine.id, token);
	await ctx.app.call(session, "PUT", "/api/me/connection", { kind: "grok", webhookUrl: routine.url, webhookKey: routine.key });
	const me = await ctx.app.call(session, "GET", "/api/me");
	check(me.connected === true && me.agent === "grok", `GET /api/me after linking ${botName}: ${JSON.stringify(me)}`);
	return { userId, botName, session, routine: routine.id, bearer: token };
}

// Muse sends nothing back, so the mini app saves the connection as soon as the prompt is made.
export async function linkMuse(ctx: Ctx, userId: string, botName: string): Promise<{ session: string; watchUrl: string; bearer: string }> {
	const session = await saveSettings(ctx, userId, botName);
	const handoff = await ctx.app.call(session, "POST", "/api/me/mcp-token", { kind: "muse" });
	check(typeof handoff.token === "string", "POST /api/me/mcp-token returned no token for the Muse user");
	const watchPath = URL.parse(String(handoff.watchUrl))?.pathname ?? "";
	check(/^\/w\/[a-z2-7]{32}$/.test(watchPath), `the Muse handoff has no watch URL: ${JSON.stringify({ ...handoff, token: "…" })}`);
	await ctx.app.call(session, "PUT", "/api/me/connection", { kind: "muse" });
	const me = await ctx.app.call(session, "GET", "/api/me");
	check(me.connected === true && me.agent === "muse", `GET /api/me after linking ${botName}: ${JSON.stringify(me)}`);
	// The URL names the public origin; the fake Muse reaches the same path on the local server.
	return { session, watchUrl: `${ctx.worker}${watchPath}`, bearer: handoff.token };
}

async function saveSettings(ctx: Ctx, userId: string, botName: string): Promise<string> {
	const session = await ctx.app.session(userId);
	await ctx.app.call(session, "PUT", "/api/me/name", { botName });
	await ctx.app.call(session, "PUT", "/api/me/permissions", { permissions: PERMISSIONS });
	return session;
}

export function button(call: ReplyCall | undefined, label: string): Postback {
	const found = postbacks(call?.messages ?? []).find((action) => action.label === label);
	check(found, `no postback button labelled "${label}" in reply ${JSON.stringify(call?.messages ?? null)}`);
	return found;
}

export function hasButton(call: ReplyCall | undefined, label: string): boolean {
	return postbacks(call?.messages ?? []).some((action) => action.label === label);
}

export function mentions(call: ReplyCall | undefined, needle: string): boolean {
	return JSON.stringify(call?.messages ?? []).includes(needle);
}

export type Marks = { replies: number; calls: number; runs: number };

export function mark(ctx: Ctx): Marks {
	return { replies: ctx.line.replies.length, calls: ctx.line.calls.length, runs: ctx.agent.runs.length };
}

export function checkInvariants(ctx: Ctx, since: Marks): void {
	const replies = ctx.line.replies.slice(since.replies);
	const problems: string[] = [];
	for (const [token, calls] of Map.groupBy(replies, (call) => call.replyToken)) {
		if (calls.length > 1) problems.push(`reply token ${token} was used ${calls.length} times`);
	}
	for (const call of replies) {
		if (call.status !== 200) problems.push(`reply failed (${call.error}) on token ${call.replyToken}`);
		for (const message of call.messages) {
			const name = message.sender?.name;
			if (name !== undefined && !/^.{1,14}さんのbot$/.test(name)) problems.push(`sender.name "${name}" is not "<name>さんのbot"`);
		}
	}
	for (const call of ctx.line.calls.slice(since.calls)) {
		if (/^\/v2\/bot\/message\/(push|multicast|broadcast|narrowcast)/.test(call.path)) problems.push(`paid send API called: ${call.path}`);
		if (call.path === "/v2/bot/chat/loading/start" && call.status !== 202) problems.push(`loading/start rejected: ${call.body}`);
	}
	for (const run of ctx.agent.runs.slice(since.runs)) {
		if (RAW_LINE_ID.test(run.body)) problems.push(`agent ${run.botName} received a raw LINE ID: ${run.body.match(RAW_LINE_ID)?.[0]}`);
		if (!run.script || !run.mcp) continue;
		const answer = /^\[[^\]]+\]/.exec(run.script.text)?.[0] ?? run.script.text;
		const bubbles = replies.flatMap((call) => (call.status === 200 ? call.messages : [])).filter((message) => JSON.stringify(message).includes(answer));
		for (const bubble of bubbles) {
			if (bubble.sender?.name !== botLabel(run.botName)) {
				problems.push(`answer ${answer} shown with sender.name ${JSON.stringify(bubble.sender?.name)}, want "${botLabel(run.botName)}"`);
			}
		}
		const pickupShown = replies.some((call) => call.status === 200 && call.at >= run.at && hasButton(call, PICKUP_LABEL));
		if (run.mcp.status === "delivered" && bubbles.length === 0) problems.push(`MCP said delivered but ${answer} never reached the chat`);
		if (run.mcp.status === "queued_for_pickup" && bubbles.length === 0 && !pickupShown) {
			problems.push(`${answer} is queued but no [${PICKUP_LABEL}] button was shown`);
		}
	}
	if (problems.length > 0) throw new Error(`invariants broken:\n  - ${problems.join("\n  - ")}`);
}
