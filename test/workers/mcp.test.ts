import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { SEND_TOOL } from "../../src/domain/types.ts";
import type { LineUserId } from "../../src/domain/ids.ts";
import { issueMcpToken } from "../../src/mcp/tokens.ts";
import { callTool, dmText, env, fakeNetwork, groupMention, linkedUser, postWebhook, rpc, runAlarm } from "./fakes.ts";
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
	// Muse's connector sends an Origin of its own. The key is the credential, so a call that
	// carries one is served like any other (it was refused with 403 before).
	it("serves a keyed call whatever Origin it carries", async () => {
		const token = await ownerWithToken(userId(0xc7), "たくや");
		const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
		for (const origin of ["https://www.muse.ai", "https://example.com"]) {
			const res = await rpc(token, list, { origin });
			expect(res.status, origin).toBe(200);
			expect(await res.text()).toContain(SEND_TOOL);
		}
		expect((await rpc(null, list, { origin: "https://www.muse.ai" })).status).toBe(401);
	});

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

	it("answers 401 once the owner unlinks, because the key is gone with the connection", async () => {
		const b = userId(0xc2);
		const token = await ownerWithToken(b, "たくや");
		const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
		expect((await rpc(token, list)).status).toBe(200);

		await (await freshDb()).unlinkConnection(b, Date.now());

		expect((await rpc(token, list)).status).toBe(401);
	});
});

describe("tools/list", () => {
	it("marks the send tool as a write to LINE and both readers as read-only", async () => {
		fakeNetwork();
		const token = await ownerWithToken(userId(0xc9), "たくや");
		const res = await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
		const data = (await res.text()).split("\n").find((line) => line.startsWith("data: ")) ?? "data: null";
		const listed = z
			.object({ result: z.object({ tools: z.array(z.object({ name: z.string(), description: z.string(), annotations: z.record(z.string(), z.unknown()) })) }) })
			.parse(JSON.parse(data.slice("data: ".length)));
		const tools = new Map(listed.result.tools.map((tool) => [tool.name, tool]));
		expect([...tools.keys()].sort()).toEqual([SEND_TOOL, "get_request", "list_pending_requests"].sort());
		expect(tools.get(SEND_TOOL)?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
		expect(tools.get(SEND_TOOL)?.description).toMatch(/^LINE にメッセージを送信する（書き込み）。.*Sends a message to LINE \(write\)/);
		// The request_id comes from the webhook or the two readers; no line2bot mail exists any more.
		expect(tools.get(SEND_TOOL)?.description).toContain("list_pending_requests か get_request で受け取った");
		expect(tools.get(SEND_TOOL)?.description).not.toMatch(/メール|mail/i);
		expect(tools.get("get_request")?.annotations).toMatchObject({ readOnlyHint: true });
		expect(tools.get("list_pending_requests")?.annotations).toMatchObject({ readOnlyHint: true });
	});

	it("asks for the event card in the send tool's description and in the card's own schema", async () => {
		fakeNetwork();
		const token = await ownerWithToken(userId(0xd0), "たくや");
		const res = await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
		const data = (await res.text()).split("\n").find((line) => line.startsWith("data: ")) ?? "data: null";
		const listed = z
			.object({ result: z.object({ tools: z.array(z.object({ name: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()) })) }) })
			.parse(JSON.parse(data.slice("data: ".length)));
		const send = listed.result.tools.find((tool) => tool.name === SEND_TOOL);
		expect(send?.description).toContain("予定の追加・変更・取り消し・招待を終えたら、card（type: event）を付けて送る。");
		const card = z
			.object({
				properties: z.object({
					card: z.object({ description: z.string(), properties: z.record(z.string(), z.object({ description: z.string() })), required: z.array(z.string()) }),
				}),
				required: z.array(z.string()),
			})
			.parse(send?.inputSchema);
		expect(card.required).toEqual(["request_id", "text"]);
		expect(card.properties.card.description).toContain("予定の追加・変更・取り消し・招待を終えたら付ける");
		expect(card.properties.card.required.sort()).toEqual(["start", "status", "title", "type"]);
		expect(card.properties.card.properties.start?.description).toContain("2026-12-19T19:00:00+09:00");
		expect(card.properties.card.properties.url?.description).toContain("https だけ");
	});
});

describe("the event card", () => {
	const CARD = { type: "event", status: "created", title: "忘年会", start: "2099-12-19T19:00:00+09:00", end: "2099-12-19T21:00:00+09:00", location: "渋谷" };

	it("reaches LINE as a Flex card whose altText says what was done", async () => {
		const net = fakeNetwork();
		const a = userId(0xd1);
		const token = await ownerWithToken(a, "たくや");
		const ref = await dmJob(net, a, "忘年会を入れて", "rt-d1");

		const sent = await callTool(token, SEND_TOOL, { request_id: ref, text: "当日はリマインドします", card: { ...CARD, url: "https://calendar.example/event?id=1" } });
		expect(sent.structuredContent).toEqual({ status: "delivered" });
		const [message] = net.replies()[0]?.messages ?? [];
		expect(message).toMatchObject({ type: "flex", altText: "予定を追加しました：忘年会 2099年12月19日（土）19:00〜21:00" });
		expect(JSON.stringify(message?.contents)).toContain('"uri":"https://calendar.example/event?id=1"');
	});

	it("refuses a card it cannot read with a fix the agent can follow, and leaves the request open", async () => {
		const net = fakeNetwork();
		const a = userId(0xd2);
		const token = await ownerWithToken(a, "たくや");
		const ref = await dmJob(net, a, "忘年会を入れて", "rt-d2");

		const unreadable = await callTool(token, SEND_TOOL, { request_id: ref, text: "入れました", card: { ...CARD, start: "12月19日 19時" } });
		expect(unreadable.isError).toBe(true);
		expect(unreadable.content[0]?.text).toContain("card.start: 「12月19日 19時」を日時として読めません。");
		expect(unreadable.content[0]?.text).toContain("2026-12-19T19:00:00+09:00");
		const insecure = await callTool(token, SEND_TOOL, { request_id: ref, text: "入れました", card: { ...CARD, url: "http://calendar.example/1" } });
		expect(insecure.isError).toBe(true);
		expect(insecure.content[0]?.text).toContain("card.url: url は https:// で始まる URL にしてください。");
		expect(net.replies()).toHaveLength(0);

		expect((await callTool(token, SEND_TOOL, { request_id: ref, text: "入れました", card: CARD })).structuredContent).toEqual({ status: "delivered" });
		expect(net.replies()).toHaveLength(1);
	});
});

describe("the send tools", () => {
	it("delivers inside the reply window, then reports duplicate", async () => {
		const net = fakeNetwork();
		const a = userId(0xc2);
		const token = await ownerWithToken(a, "たくや");
		const ref = await dmJob(net, a, "明日の予定は？", "rt-c2");

		const first = await callTool(token, SEND_TOOL, { request_id: ref, text: "10時から会議です", buttons: [{ label: "詳しく", value: "details" }] });
		expect(first.structuredContent).toEqual({ status: "delivered" });
		const [reply] = net.replies();
		expect(reply?.replyToken).toBe("rt-c2");
		expect(reply?.messages[0]?.altText ?? reply?.messages[0]?.text).toContain("10時から会議です");

		const again = await callTool(token, SEND_TOOL, { request_id: ref, text: "もう一度" });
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

		const res = await callTool(token, SEND_TOOL, { request_id: ref, text: "駅前の店です" });
		expect(res.structuredContent).toEqual({ status: "queued_for_pickup" });
		expect(net.replies()).toHaveLength(1);
	});

	it("answers the owner's own request and a group member's through the same tool, and says which is which", async () => {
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

		// Who asked is line2bot's call, written into the prompt. The agent never says.
		expect(net.wakes().at(-2)?.prompt).toContain("この依頼の依頼者は持ち主自身です。");
		expect(net.wakes().at(-1)?.prompt).toContain("この依頼の依頼者は持ち主ではありません。");

		// A group already heard「考えています」on each reply token, so both answers wait for [結果を見る].
		const sentBefore = net.replies().length;
		expect((await callTool(token, SEND_TOOL, { request_id: guestRef, text: "駅前の店です" })).structuredContent).toEqual({ status: "queued_for_pickup" });
		expect((await callTool(token, SEND_TOOL, { request_id: ownRef, text: "10時から会議です" })).structuredContent).toEqual({ status: "queued_for_pickup" });
		expect(net.replies()).toHaveLength(sentBefore);
	});

	it("rejects another user's request_id and an unknown one without replying", async () => {
		const net = fakeNetwork();
		const a = userId(0xc4);
		const b = userId(0xc5);
		await ownerWithToken(a, "たくや");
		const bToken = await ownerWithToken(b, "はなこ");
		const ref = await dmJob(net, a, "秘密の予定", "rt-c4");

		expect((await callTool(bToken, SEND_TOOL, { request_id: ref, text: "横取り" })).structuredContent).toEqual({ status: "rejected", reason: "not_owner" });
		expect((await callTool(bToken, SEND_TOOL, { request_id: "a".repeat(26), text: "x" })).structuredContent).toEqual({ status: "rejected", reason: "unknown_request" });
		expect(net.replies()).toHaveLength(0);
	});
});

describe("get_request", () => {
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

		await callTool(aToken, SEND_TOOL, { request_id: ref, text: "晴れです" });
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
	});
});
