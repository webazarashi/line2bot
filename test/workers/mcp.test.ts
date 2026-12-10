import { exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { SEND_TOOL } from "../../src/domain/approval.ts";
import type { LineUserId } from "../../src/domain/ids.ts";
import { issueMcpToken } from "../../src/mcp/tokens.ts";
import { dmText, env, fakeNetwork, groupMention, linkedUser, postWebhook, runAlarm } from "./fakes.ts";
import { config, freshDb, groupId, userId } from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;

let base = 0;
beforeEach(() => {
	base = Date.now() + 20 * DAY;
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(base);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const toolResult = z.object({
	result: z.object({
		structuredContent: z.record(z.string(), z.unknown()).optional(),
		content: z.array(z.object({ type: z.string(), text: z.string() })),
		isError: z.boolean().optional(),
	}),
});

function rpc(token: string | null, body: unknown): Promise<Response> {
	const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };
	if (token) headers.authorization = `Bearer ${token}`;
	return exports.default.fetch("https://line2bot.test/mcp", { method: "POST", headers, body: JSON.stringify(body) });
}

async function callTool(token: string, name: string, args: Record<string, unknown>) {
	const res = await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
	expect(res.status).toBe(200);
	const data = (await res.text()).split("\n").find((line) => line.startsWith("data: ")) ?? "data: null";
	const { result } = toolResult.parse(JSON.parse(data.slice("data: ".length)));
	if (!result.isError) expect(JSON.parse(result.content[0]?.text ?? "null")).toEqual(result.structuredContent);
	return result;
}

async function ownerWithToken(id: LineUserId, name: string): Promise<string> {
	await linkedUser(id, name);
	return issueMcpToken(env.DB, id, "grok", Date.now());
}

async function dmJob(net: ReturnType<typeof fakeNetwork>, owner: LineUserId, text: string, replyToken: string): Promise<string> {
	await postWebhook(dmText(owner, text, replyToken));
	await runAlarm(`u:${owner}`);
	const ref = net.wakes().at(-1)?.request_id;
	if (!ref) throw new Error("no wake");
	return ref;
}

describe("MCP auth", () => {
	it("answers 401 with WWW-Authenticate without a bearer, with an unknown one, and for a blocked owner", async () => {
		const a = userId(0xc1);
		const token = await ownerWithToken(a, "たくや");
		const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

		const none = await rpc(null, list);
		expect(none.status).toBe(401);
		expect(none.headers.get("www-authenticate")).toBe('Bearer realm="line2bot"');
		expect((await rpc(`l2c_${"a".repeat(32)}`, list)).status).toBe(401);
		expect((await rpc(token, list)).status).toBe(200);
		const init = await rpc(token, {
			jsonrpc: "2.0",
			id: 2,
			method: "initialize",
			params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
		});
		expect(await init.text()).toContain('"protocolVersion":"2025-06-18"');

		await (await freshDb()).setUserStatus(a, "blocked", Date.now());
		expect((await rpc(token, list)).status).toBe(401);
	});
});

describe("tools/list", () => {
	it("marks both send tools as writes to LINE and the two readers as read-only", async () => {
		fakeNetwork();
		const token = await ownerWithToken(userId(0xc9), "たくや");
		const res = await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
		const data = (await res.text()).split("\n").find((line) => line.startsWith("data: ")) ?? "data: null";
		const listed = z
			.object({ result: z.object({ tools: z.array(z.object({ name: z.string(), description: z.string(), annotations: z.record(z.string(), z.unknown()) })) }) })
			.parse(JSON.parse(data.slice("data: ".length)));
		const tools = new Map(listed.result.tools.map((tool) => [tool.name, tool]));
		for (const name of [SEND_TOOL.owner, SEND_TOOL.other]) {
			expect(tools.get(name)?.annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
			expect(tools.get(name)?.description, name).toMatch(/^LINE にメッセージを送信する（書き込み）。.*Sends a message to LINE \(write\)/);
		}
		// Each description names the other tool, so an agent turned away knows where to go.
		expect(tools.get(SEND_TOOL.owner)?.description).toContain(SEND_TOOL.other);
		expect(tools.get(SEND_TOOL.other)?.description).toContain(SEND_TOOL.owner);
		expect(tools.get("get_request")?.annotations).toMatchObject({ readOnlyHint: true });
		expect(tools.get("list_pending_requests")?.annotations).toMatchObject({ readOnlyHint: true });
	});
});

describe("the send tools", () => {
	it("delivers inside the reply window, then reports duplicate", async () => {
		const net = fakeNetwork();
		const a = userId(0xc2);
		const token = await ownerWithToken(a, "たくや");
		const ref = await dmJob(net, a, "明日の予定は？", "rt-c2");

		const first = await callTool(token, SEND_TOOL.owner, { request_id: ref, text: "10時から会議です", buttons: [{ label: "詳しく", value: "details" }] });
		expect(first.structuredContent).toEqual({ status: "delivered" });
		const [reply] = net.replies();
		expect(reply?.replyToken).toBe("rt-c2");
		expect(reply?.messages[0]?.altText ?? reply?.messages[0]?.text).toContain("10時から会議です");

		const again = await callTool(token, SEND_TOOL.owner, { request_id: ref, text: "もう一度" });
		expect(again.structuredContent).toEqual({ status: "duplicate" });
		expect(net.replies()).toHaveLength(1);
	});

	it("queues the answer for pickup after the deadline", async () => {
		const net = fakeNetwork();
		const a = userId(0xc3);
		const token = await ownerWithToken(a, "たくや");
		const ref = await dmJob(net, a, "お店を探して", "rt-c3");
		vi.setSystemTime(base + config.replyWindowMs + 1_000);
		await runAlarm(`u:${a}`);

		const res = await callTool(token, SEND_TOOL.owner, { request_id: ref, text: "駅前の店です" });
		expect(res.structuredContent).toEqual({ status: "queued_for_pickup" });
		expect(net.replies()).toHaveLength(1);
	});

	it("lets each kind of requester be answered only through its own tool", async () => {
		const net = fakeNetwork();
		const a = userId(0xca);
		const c = userId(0xcb);
		const g = groupId(0xca);
		const token = await ownerWithToken(a, "たくや");

		await postWebhook(groupMention(g, a, "予定は？", "rt-ca-1"));
		await runAlarm(`g:${g}`);
		const ownRef = net.wakes().at(-1)?.request_id ?? "";
		await postWebhook(groupMention(g, c, "お店は？", "rt-ca-2"));
		await runAlarm(`g:${g}`);
		const guestRef = net.wakes().at(-1)?.request_id ?? "";
		expect(guestRef).not.toBe(ownRef);

		// The prompt names the tool each request needs, so the agent never has to guess.
		expect(net.wakes().at(-2)?.prompt).toContain(SEND_TOOL.owner);
		expect(net.wakes().at(-1)?.prompt).toContain(SEND_TOOL.other);

		const sentBefore = net.replies().length;
		const forGuest = await callTool(token, SEND_TOOL.owner, { request_id: guestRef, text: "確認を通さずに送ります" });
		expect(forGuest.isError).toBe(true);
		expect(forGuest.content[0]?.text).toContain(SEND_TOOL.other);
		const forOwn = await callTool(token, SEND_TOOL.other, { request_id: ownRef, text: "こちらでも送れますか" });
		expect(forOwn.isError).toBe(true);
		expect(forOwn.content[0]?.text).toContain(SEND_TOOL.owner);
		expect(net.replies()).toHaveLength(sentBefore);

		// Being turned away costs nothing: both answers still go through the right tool.
		expect((await callTool(token, SEND_TOOL.other, { request_id: guestRef, text: "駅前の店です" })).structuredContent).toEqual({ status: "delivered" });
		expect((await callTool(token, SEND_TOOL.owner, { request_id: ownRef, text: "10時から会議です" })).structuredContent).toEqual({ status: "delivered" });
		expect(net.replies()).toHaveLength(sentBefore + 2);
	});

	it("rejects another user's request_id and an unknown one without replying", async () => {
		const net = fakeNetwork();
		const a = userId(0xc4);
		const b = userId(0xc5);
		await ownerWithToken(a, "たくや");
		const bToken = await ownerWithToken(b, "はなこ");
		const ref = await dmJob(net, a, "秘密の予定", "rt-c4");

		expect((await callTool(bToken, SEND_TOOL.owner, { request_id: ref, text: "横取り" })).structuredContent).toEqual({ status: "rejected", reason: "not_owner" });
		expect((await callTool(bToken, SEND_TOOL.owner, { request_id: "a".repeat(26), text: "x" })).structuredContent).toEqual({ status: "rejected", reason: "unknown_request" });
		expect(net.replies()).toHaveLength(0);
	});
});

describe("get_request and list_pending_requests", () => {
	it("reads the owner's own request and hides other users' requests", async () => {
		const net = fakeNetwork();
		const a = userId(0xc6);
		const b = userId(0xc7);
		const aToken = await ownerWithToken(a, "たくや");
		const bToken = await ownerWithToken(b, "はなこ");
		const ref = await dmJob(net, a, "週末の天気は？", "rt-c6");

		const own = await callTool(aToken, "get_request", { request_id: ref });
		expect(own.structuredContent?.state).toBe("waiting");
		expect(own.structuredContent?.prompt).toBe(net.wakes()[0]?.prompt);

		const other = await callTool(bToken, "get_request", { request_id: ref });
		expect(other.isError).toBe(true);

		await callTool(aToken, SEND_TOOL.owner, { request_id: ref, text: "晴れです" });
		expect((await callTool(aToken, "get_request", { request_id: ref })).structuredContent).toEqual({ prompt: null, state: "delivered" });
	});

	it.each<[string, number | "absent", number]>([
		["LINE says the owner left", "absent", 0xe1],
		["LINE cannot confirm the owner is a member", 500, 0xe2],
	])("withholds a group request's prompt when %s", async (_label, membership, n) => {
		const net = fakeNetwork();
		const a = userId(n);
		const g = groupId(n);
		const aToken = await ownerWithToken(a, "たくや");
		await postWebhook(groupMention(g, a, "予定は？", `rt-${n}`));
		await runAlarm(`g:${g}`);
		const ref = net.wakes()[0]?.request_id;

		if (membership === "absent") net.setAbsent(a);
		else net.setMemberStatus(membership);
		expect((await callTool(aToken, "get_request", { request_id: ref })).structuredContent).toEqual({ prompt: null, state: "waiting" });
		expect((await callTool(aToken, "list_pending_requests", {})).structuredContent).toEqual({ requests: [] });
	});

	it("lists the owner's waiting requests across chats, oldest first", async () => {
		const net = fakeNetwork();
		const a = userId(0xc8);
		const b = userId(0xc9);
		const g = groupId(0xc8);
		const aToken = await ownerWithToken(a, "たくや");
		await ownerWithToken(b, "はなこ");

		const dmRef = await dmJob(net, a, "一つ目", "rt-c8-1");
		vi.setSystemTime(base + 1_000);
		await postWebhook(groupMention(g, a, "二つ目", "rt-c8-2"));
		await runAlarm(`g:${g}`);
		const groupRef = net.wakes().at(-1)?.request_id;
		vi.setSystemTime(base + 2_000);
		const answeredRef = await dmJob(net, a, "三つ目", "rt-c8-3");
		await callTool(aToken, SEND_TOOL.owner, { request_id: answeredRef, text: "済み" });
		await dmJob(net, b, "はなこの依頼", "rt-c9");

		const listed = await callTool(aToken, "list_pending_requests", {});
		expect(listed.structuredContent).toEqual({
			requests: [
				{ request_id: dmRef, prompt: net.wakes()[0]?.prompt, created_at: new Date(base).toISOString() },
				{ request_id: groupRef, prompt: net.wakes()[1]?.prompt, created_at: new Date(base + 1_000).toISOString() },
			],
		});
	});
});
