import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SEND_TOOL } from "../../src/domain/types.ts";
import { callTool, FakeAgent, type AgentRun } from "./fake-agent.ts";
import { BOT_MENTION, FakeLine, lineGroupId, lineUserId, type ReplyCall, type WebhookEvent } from "./fake-line.ts";
import { AppClient, checkInvariants } from "./harness.ts";
import { listen, sendJson, sleep, waitFor, type Listening } from "./http.ts";

const options = { channelSecret: "test-channel-secret", accessToken: "test-access-token", loginChannelId: "2000000000", botUserId: lineUserId(), tokenTtlMs: 60_000 };

async function lineApi(line: FakeLine, method: string, path: string, body?: unknown, token = options.accessToken) {
	const res = await fetch(`${line.url}${path}`, {
		method,
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: res.status, json: (await res.json()) as any };
}

const replyWith = (line: FakeLine, event: WebhookEvent, messages: unknown[] = [{ type: "text", text: "hi" }]) =>
	lineApi(line, "POST", "/v2/bot/message/reply", { replyToken: event.replyToken, messages });

describe("fake LINE", () => {
	let line: FakeLine;
	before(async () => {
		line = await new FakeLine(options).start();
	});
	after(() => line.close());

	test("a reply token works once, then answers Invalid reply token", async () => {
		const event = line.text({ type: "user", userId: lineUserId() }, "hello");
		const first = await replyWith(line, event, [{ type: "text", text: "a" }, { type: "text", text: "b" }]);
		assert.equal(first.status, 200);
		assert.equal(first.json.sentMessages.length, 2);
		assert.match(first.json.sentMessages[0].id, /^\d+$/);
		assert.equal(typeof first.json.sentMessages[0].quoteToken, "string");
		const second = await replyWith(line, event);
		assert.deepEqual(second, { status: 400, json: { message: "Invalid reply token" } });
	});

	test("a token the fake never issued is rejected", async () => {
		const forged = { replyToken: "0".repeat(32) } as WebhookEvent;
		assert.deepEqual(await replyWith(line, forged), { status: 400, json: { message: "Invalid reply token" } });
	});

	test("a reply token dies after FAKE_TOKEN_TTL_MS", async () => {
		const shortLived = await new FakeLine({ ...options, tokenTtlMs: 100 }).start();
		try {
			const stale = shortLived.postback({ type: "user", userId: lineUserId() }, "1|pk|y");
			await sleep(150);
			assert.equal((await replyWith(shortLived, stale)).json.message, "Invalid reply token");
			const late = shortLived.postback({ type: "user", userId: lineUserId() }, "1|pk|z");
			assert.equal((await replyWith(shortLived, late)).status, 200);
		} finally {
			await shortLived.close();
		}
	});

	test("replies need the channel access token and valid LINE messages", async () => {
		const event = line.follow(lineUserId());
		assert.equal((await lineApi(line, "POST", "/v2/bot/message/reply", { replyToken: event.replyToken, messages: [{ type: "text", text: "x" }] }, "wrong")).status, 401);
		assert.equal((await replyWith(line, event, [{ type: "text", text: "x", sender: { name: "LINE公式のbot" } }])).status, 400);
		assert.equal((await replyWith(line, event, [{ type: "text", text: "x", sender: { name: "とても長い名前のユーザーのGrok Botですよね" } }])).status, 400);
		assert.equal((await replyWith(line, event, [{ type: "text", text: "x", sender: { name: "AのGrok Bot" } }])).status, 200);
		assert.deepEqual(line.repliesTo(event).map((call) => call.status), [400, 400, 200]);
	});

	test("a text event carries an isSelf mention at its UTF-16 index", () => {
		const event = line.text({ type: "group", groupId: lineGroupId(), userId: lineUserId() }, `👍 ${BOT_MENTION} 日程`);
		const message = event.message as { mention: { mentionees: { index: number; length: number; isSelf: boolean }[] }; text: string };
		const [mentionee] = message.mention.mentionees;
		assert.equal(message.text.slice(mentionee.index, mentionee.index + mentionee.length), BOT_MENTION);
		assert.equal(mentionee.index, 3);
		assert.equal(mentionee.isSelf, true);
	});

	test("loading/start accepts a user chat and rejects a group chat", async () => {
		assert.equal((await lineApi(line, "POST", "/v2/bot/chat/loading/start", { chatId: lineUserId(), loadingSeconds: 60 })).status, 202);
		assert.equal((await lineApi(line, "POST", "/v2/bot/chat/loading/start", { chatId: lineGroupId(), loadingSeconds: 60 })).status, 400);
	});

	test("the roster answers 200 for members and 404 otherwise", async () => {
		const [group, member, outsider] = [lineGroupId(), lineUserId(), lineUserId()];
		line.setGroup(group, "飲み会", [member]);
		assert.equal((await lineApi(line, "GET", `/v2/bot/group/${group}/member/${member}`)).status, 200);
		assert.equal((await lineApi(line, "GET", `/v2/bot/group/${group}/member/${outsider}`)).status, 404);
		assert.deepEqual((await lineApi(line, "GET", `/v2/bot/group/${group}/summary`)).json.groupName, "飲み会");
		line.removeMember(group, member);
		assert.equal((await lineApi(line, "GET", `/v2/bot/group/${group}/member/${member}`)).status, 404);
		line.removeGroup(group);
		assert.equal((await lineApi(line, "GET", `/v2/bot/group/${group}/summary`)).status, 404);
	});

	test("verify turns idt:<userId> into sub and checks client_id", async () => {
		const userId = lineUserId();
		const verify = async (idToken: string, clientId: string) => {
			const res = await fetch(`${line.url}/oauth2/v2.1/verify`, { method: "POST", body: new URLSearchParams({ id_token: idToken, client_id: clientId }) });
			return { status: res.status, json: (await res.json()) as any };
		};
		const ok = await verify(`idt:${userId}`, options.loginChannelId);
		assert.equal(ok.status, 200);
		assert.equal(ok.json.sub, userId);
		assert.equal(ok.json.aud, options.loginChannelId);
		assert.equal((await verify(`idt:${userId}`, "1999999999")).json.error_description, "Invalid IdToken Audience.");
		assert.equal((await verify("eyJhbGciOi.not-a-fake.token", options.loginChannelId)).json.error_description, "Invalid IdToken.");
	});
});

describe("webhook signing", () => {
	let line: FakeLine;
	let receiver: Listening;
	const received: { body: string; signature: string }[] = [];
	before(async () => {
		line = await new FakeLine(options).start();
		receiver = await listen((req, res, body) => {
			received.push({ body, signature: String(req.headers["x-line-signature"]) });
			sendJson(res, 200, {});
		});
		line.target = receiver.url;
	});
	after(async () => {
		await line.close();
		await receiver.close();
	});

	test("x-line-signature is base64 HMAC-SHA256 of the exact body bytes under the channel secret", async () => {
		const event = line.text({ type: "group", groupId: lineGroupId(), userId: lineUserId() }, `${BOT_MENTION} 絵文字🍻も`);
		await line.send([event], { redelivery: true });
		const [{ body, signature }] = received;
		const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(options.channelSecret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
		const valid = await crypto.subtle.verify("HMAC", key, Buffer.from(signature, "base64"), new TextEncoder().encode(body));
		assert.equal(valid, true);
		const parsed = JSON.parse(body);
		assert.equal(parsed.destination, options.botUserId);
		assert.equal(parsed.events[0].deliveryContext.isRedelivery, true);
		assert.equal(parsed.events[0].webhookEventId, event.webhookEventId);
		assert.equal(parsed.events[0].replyToken, event.replyToken);
	});
});

describe("fake agent", () => {
	const PROMPT = `依頼。回答は ${SEND_TOOL}（request_id: "${"R".repeat(26)}"）で送ってください。`;
	let agent: FakeAgent;
	let mcp: Listening;
	const mcpBodies: any[] = [];
	before(async () => {
		agent = await new FakeAgent().start();
		mcp = await listen((req, res, body) => {
			const message = JSON.parse(body);
			mcpBodies.push({ auth: req.headers.authorization, message });
			if (!("id" in message)) return void res.writeHead(202).end();
			const result =
				message.method === "initialize"
					? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stub", version: "0" } }
					: { content: [{ type: "text", text: JSON.stringify({ status: "delivered" }) }], structuredContent: { status: "delivered" } };
			const reply = JSON.stringify({ jsonrpc: "2.0", id: message.id, result });
			if (message.method === "tools/call" && message.params.arguments.text.includes("sse")) {
				res.writeHead(200, { "content-type": "text/event-stream" });
				return void res.end(`event: message\ndata: ${reply}\n\n`);
			}
			sendJson(res, 200, JSON.parse(reply));
		});
		agent.mcpUrl = `${mcp.url}/mcp`;
	});
	after(async () => {
		await agent.close();
		await mcp.close();
	});

	test("a routine checks its bearer key, records the body and answers through MCP", async () => {
		const routine = agent.addRoutine("A");
		agent.setMcpBearer(routine.id, "l2c_test");
		agent.script(routine.id, { delayMs: 10, text: "json answer", buttons: [{ label: "はい", value: "yes" }] });
		const wake = (key: string) =>
			fetch(routine.url, {
				method: "POST",
				headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
				body: JSON.stringify({ type: "line2bot.request", v: 1, request_id: "R".repeat(26), prompt: PROMPT }),
			});
		const rejected = await wake("crsr_wrong");
		assert.equal(rejected.status, 401);
		assert.deepEqual(await rejected.json(), { code: "error", message: "Invalid API key" });
		const accepted = await wake(routine.key);
		const ack = (await accepted.json()) as any;
		assert.equal(ack.success, true);
		assert.equal(typeof ack.runUuid, "string");
		const [run] = agent.runsOf(routine.id);
		assert.equal(run.requestId, "R".repeat(26));
		assert.equal(run.prompt, PROMPT);
		await waitFor("the MCP call", () => run.mcp, 2000);
		assert.equal(run.mcp?.status, "delivered");
		assert.deepEqual(
			mcpBodies.map((entry) => entry.message.method),
			["initialize", "notifications/initialized", "tools/call"],
		);
		assert.ok(mcpBodies.every((entry) => entry.auth === "Bearer l2c_test"));
		assert.deepEqual(mcpBodies[2].message.params, {
			name: SEND_TOOL,
			arguments: { request_id: "R".repeat(26), text: "json answer", buttons: [{ label: "はい", value: "yes" }] },
		});
	});

	test("the send tool comes from the prompt, and a prompt naming none is an error", async () => {
		const routine = agent.addRoutine("B");
		agent.setMcpBearer(routine.id, "l2c_test");
		agent.script(routine.id, { delayMs: 10, text: "guest answer" });
		agent.script(routine.id, { delayMs: 10, text: "no tool answer" });
		const wake = (prompt: string) =>
			fetch(routine.url, {
				method: "POST",
				headers: { authorization: `Bearer ${routine.key}`, "content-type": "application/json" },
				body: JSON.stringify({ type: "line2bot.request", v: 1, request_id: "S".repeat(26), prompt }),
			});
		await wake(`依頼。回答は ${SEND_TOOL} で送ってください。`);
		await wake("依頼。送信ツールの名前は書いていません。");
		await agent.settled();
		const [guest, none] = agent.runsOf(routine.id);
		assert.equal(guest.mcp?.status, "delivered");
		assert.equal(mcpBodies.at(-1).message.params.name, SEND_TOOL);
		assert.match(String(none.mcp?.error), /names no line2bot send tool/);
	});

	test("the MCP client reads an SSE response as well as JSON", async () => {
		const outcome = await callTool(`${mcp.url}/mcp`, "l2c_test", SEND_TOOL, { request_id: "R".repeat(26), text: "sse answer" });
		assert.deepEqual({ status: outcome.status, error: outcome.error }, { status: "delivered", error: null });
	});
});

describe("scenario invariants", () => {
	const ctxWith = (replies: Partial<ReplyCall>[], runs: Partial<AgentRun>[]) => {
		const line = new FakeLine(options);
		const agent = new FakeAgent();
		line.replies.push(...replies.map((call) => ({ at: 0, replyToken: "t", chat: null, status: 200, error: null, messages: [], sentMessages: [], ...call })));
		agent.runs.push(...runs.map((run) => ({ at: 0, routine: "r", botName: "A", body: "{}", requestId: null, prompt: null, script: null, mcp: null, ...run })));
		const ctx = { line, agent, worker: "", workerName: "", replyWindowMs: 0, app: new AppClient("") };
		return () => checkInvariants(ctx, { replies: 0, calls: 0, runs: 0 });
	};
	const answered = { script: { delayMs: 0, text: "[A1] answer" }, mcp: { status: "delivered", result: null, error: null } };
	const bubble = (name: string) => ({ type: "text", text: "[A1] answer", sender: { name } });

	test("a clean log passes", () => {
		assert.doesNotThrow(ctxWith([{ replyToken: "t1", messages: [bubble("AのGrok Bot")] }], [answered]));
	});

	test("each broken rule is reported", () => {
		assert.throws(ctxWith([{ replyToken: "t1" }, { replyToken: "t1", status: 400, error: "Invalid reply token" }], []), /used 2 times/);
		assert.throws(ctxWith([{ messages: [bubble("BのGrok Bot")] }], [answered]), /want "AのGrok Bot"/);
		assert.throws(ctxWith([{ messages: [bubble("Aさんのbot")] }], []), /is not "<name>のMuse\|Grok Bot"/);
		assert.throws(ctxWith([], [answered]), /never reached the chat/);
		assert.throws(ctxWith([], [{ ...answered, mcp: { ...answered.mcp, status: "queued_for_pickup" } }]), /no \[結果を見る\] button/);
		assert.throws(ctxWith([], [{ body: JSON.stringify({ prompt: `from ${lineUserId()}` }) }]), /raw LINE ID/);
	});
});
