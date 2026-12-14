import { exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_TTL_MS } from "../../src/api/session.ts";
import { type LineUserId, parseJobRef } from "../../src/domain/ids.ts";
import { DEFAULT_PERMISSIONS } from "../../src/domain/permissions.ts";
import { ownerOfMcpToken } from "../../src/mcp/tokens.ts";
import { chat, dmText, env, fakeNetwork, GROK_KEY, GROK_URL, groupMention, groupName, postWebhook, readWatch, runAlarm, unfollow } from "./fakes.ts";
import { config, freshDb, groupId, userId } from "./helpers.ts";

const HOUR = 60 * 60 * 1000;
const GROK = { kind: "grok", webhookUrl: GROK_URL, webhookKey: GROK_KEY };

let base = 0;
beforeEach(async () => {
	base = Date.now() + 20 * 24 * HOUR;
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(base);
	await freshDb();
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

type Reply = { status: number; json: any };

async function api(method: string, path: string, opts: { session?: string; body?: unknown; raw?: string } = {}): Promise<Reply> {
	const res = await exports.default.fetch(`https://line2bot.test${path}`, {
		method,
		headers: { ...(opts.session && { authorization: `Bearer ${opts.session}` }), "content-type": "application/json" },
		body: opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
	});
	const text = await res.text();
	return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function login(user: LineUserId): Promise<string> {
	const { status, json } = await api("POST", "/api/session", { body: { idToken: `idt:${user}` } });
	expect(status).toBe(200);
	return json.session;
}

async function onboard(user: LineUserId): Promise<string> {
	const session = await login(user);
	expect((await api("PUT", "/api/me/name", { session, body: { botName: "たくや" } })).status).toBe(200);
	return session;
}

describe("POST /api/session", () => {
	it("verifies the ID token with LINE and returns a one-hour session", async () => {
		const net = fakeNetwork();
		const res = await api("POST", "/api/session", { body: { idToken: `idt:${userId(0xb1)}` } });
		expect(res.status).toBe(200);
		expect(res.json.expiresAt).toBe(base + SESSION_TTL_MS);
		expect(typeof res.json.session).toBe("string");
		const verify = net.calls.find((c) => c.url.pathname === "/oauth2/v2.1/verify");
		expect(new URLSearchParams(String(verify?.body)).get("client_id")).toBe(env.MINIAPP_CHANNEL_ID);
	});

	it("answers 401 for a token LINE rejects and 400 for a malformed body", async () => {
		fakeNetwork();
		expect(await api("POST", "/api/session", { body: { idToken: "forged" } })).toEqual({ status: 401, json: { error: "invalid_id_token" } });
		expect(await api("POST", "/api/session", { body: {} })).toEqual({ status: 400, json: { error: "invalid_body", field: "idToken" } });
		expect(await api("POST", "/api/session", { raw: "{" })).toEqual({ status: 400, json: { error: "invalid_json" } });
	});
});

describe("session auth", () => {
	it("answers 401 without a Bearer session, with a forged one, and once it has expired", async () => {
		fakeNetwork();
		const session = await login(userId(0xb2));
		expect(await api("GET", "/api/me")).toEqual({ status: 401, json: { error: "unauthorized" } });
		expect((await api("GET", "/api/me", { session: `${session}x` })).status).toBe(401);
		vi.setSystemTime(base + SESSION_TTL_MS - 1);
		expect((await api("GET", "/api/me", { session })).status).toBe(200);
		vi.setSystemTime(base + SESSION_TTL_MS);
		expect(await api("GET", "/api/me", { session })).toEqual({ status: 401, json: { error: "unauthorized" } });
	});

	it("answers 404 for an unknown route", async () => {
		fakeNetwork();
		const session = await login(userId(0xb3));
		expect(await api("GET", "/api/nope", { session })).toEqual({ status: 404, json: { error: "not_found" } });
		expect((await api("DELETE", "/api/me", { session })).status).toBe(404);
	});
});

describe("/api/me", () => {
	it("shows defaults to a new user and saves the nickname", async () => {
		fakeNetwork();
		const session = await login(userId(0xb4));
		expect((await api("GET", "/api/me", { session })).json).toEqual({
			botName: null,
			permissions: { calendar: "read", actions: "read" },
			agent: null,
			connected: false,
			mcpUrl: "https://line2bot.test/mcp",
		});
		expect((await api("PUT", "/api/me/name", { session, body: { botName: "たくや" } })).status).toBe(200);
		expect((await api("GET", "/api/me", { session })).json).toMatchObject({ botName: "たくや", permissions: DEFAULT_PERMISSIONS, agent: null, connected: false });
	});

	it("saves the permissions on their own, and keeps them when the nickname is saved", async () => {
		fakeNetwork();
		const session = await onboard(userId(0xb9));
		const tight = { calendar: "read", actions: "none" } as const;
		expect((await api("PUT", "/api/me/permissions", { session, body: { permissions: tight } })).json).toMatchObject({ permissions: tight });
		expect((await api("GET", "/api/me", { session })).json).toMatchObject({ permissions: tight });

		// Saving the nickname must not widen what the owner let the agent do.
		expect((await api("PUT", "/api/me/name", { session, body: { botName: "たくや2" } })).json).toMatchObject({ botName: "たくや2", permissions: tight });
		expect((await api("GET", "/api/me", { session })).json).toMatchObject({ permissions: tight });
	});

	it("refuses a permission it does not know, keeps 'none' off the calendar, and needs a nickname first", async () => {
		fakeNetwork();
		const session = await onboard(userId(0xba));
		const put = (permissions: object) => api("PUT", "/api/me/permissions", { session, body: { permissions } });
		expect(await put({ calendar: "all", actions: "none" })).toEqual({ status: 400, json: { error: "invalid_body", field: "permissions.calendar" } });
		expect(await put({ calendar: "none", actions: "none" })).toEqual({ status: 400, json: { error: "invalid_body", field: "permissions.calendar" } });
		expect((await api("GET", "/api/me", { session })).json).toMatchObject({ permissions: DEFAULT_PERMISSIONS });
		const fresh = await login(userId(0xbb));
		expect(await api("PUT", "/api/me/permissions", { session: fresh, body: { permissions: DEFAULT_PERMISSIONS } })).toEqual({ status: 400, json: { error: "settings_required" } });
	});

	it("keeps a user who unfollowed before saving settings blocked", async () => {
		fakeNetwork();
		const user = userId(0xd1);
		await postWebhook(unfollow(user));
		await runAlarm(`u:${user}`);
		const session = await onboard(user);
		expect((await api("PUT", "/api/me/connection", { session, body: GROK })).status).toBe(200);
		expect((await (await freshDb()).getUser(user))?.status).toBe("blocked");
	});

	it("rejects a bot name over 11 characters or containing LINE, and ignores an icon an old client sends", async () => {
		fakeNetwork();
		const session = await login(userId(0xb5));
		const put = (patch: object) => api("PUT", "/api/me/name", { session, body: { botName: "たくや", ...patch } });
		expect(await put({ botName: "あ".repeat(12) })).toEqual({ status: 400, json: { error: "invalid_body", field: "botName" } });
		expect((await put({ botName: "あ".repeat(11) })).status).toBe(200);
		expect(await put({ botName: "ＬＩＮＥ係" })).toEqual({ status: 400, json: { error: "invalid_body", field: "botName" } });
		expect((await put({ icon: "pink" })).status).toBe(200);
	});

	it("still reads back a 14-character name saved before the limit came down", async () => {
		fakeNetwork();
		const user = userId(0xb8);
		const session = await onboard(user);
		const long = "あ".repeat(14);
		await env.DB.prepare("UPDATE users SET bot_name = ? WHERE user_id = ?").bind(long, user).run();
		const me = await api("GET", "/api/me", { session });
		expect(me.status).toBe(200);
		expect(me.json.botName).toBe(long);
	});

	it("links Grok after settings, never echoes the key, and asks for settings first", async () => {
		fakeNetwork();
		const fresh = await login(userId(0xb6));
		expect(await api("PUT", "/api/me/connection", { session: fresh, body: GROK })).toEqual({ status: 400, json: { error: "settings_required" } });
		expect(await api("POST", "/api/me/mcp-token", { session: fresh })).toEqual({ status: 400, json: { error: "settings_required" } });

		const session = await onboard(userId(0xb7));
		expect(await api("PUT", "/api/me/connection", { session, body: { ...GROK, webhookUrl: "http://grok.test/hook" } })).toEqual({
			status: 400,
			json: { error: "invalid_body", field: "webhookUrl" },
		});
		expect((await api("PUT", "/api/me/connection", { session, body: GROK })).status).toBe(200);
		const me = await api("GET", "/api/me", { session });
		expect(me.json).toMatchObject({ agent: "grok", connected: true });
		expect(JSON.stringify(me.json)).not.toContain(GROK_KEY);
		expect(JSON.stringify(me.json)).not.toContain(GROK_URL);
	});

	it("saves a Grok webhook only on a host GROK_WEBHOOK_HOSTS lists", async () => {
		fakeNetwork();
		const session = await onboard(userId(0xd2));
		for (const webhookUrl of ["https://evil.test/automations/webhook/r1", "https://grok.test/hook", "http://127.0.0.1:8789/automations/webhook/r1"]) {
			expect(await api("PUT", "/api/me/connection", { session, body: { ...GROK, webhookUrl } }), webhookUrl).toEqual({
				status: 400,
				json: { error: "invalid_body", field: "webhookUrl" },
			});
		}
		expect((await api("GET", "/api/me", { session })).json).toMatchObject({ agent: null, connected: false });
	});

	it("issues an MCP bearer once and revokes the previous one on reissue", async () => {
		fakeNetwork();
		const user = userId(0xb8);
		const session = await onboard(user);
		expect((await api("PUT", "/api/me/connection", { session, body: GROK })).status).toBe(200);
		const first = (await api("POST", "/api/me/mcp-token", { session, body: { kind: "grok" } })).json.token;
		expect(first).toMatch(/^l2c_[a-z2-7]{32}$/);
		expect(await ownerOfMcpToken(env.DB, first)).toBe(user);
		const second = (await api("POST", "/api/me/mcp-token", { session, body: { kind: "grok" } })).json.token;
		expect(await ownerOfMcpToken(env.DB, second)).toBe(user);
		expect(await ownerOfMcpToken(env.DB, first)).toBeNull();
	});

	it("accepts a bearer issued before its connection is saved, and only for the agent it names", async () => {
		fakeNetwork();
		const user = userId(0xd3);
		const session = await onboard(user);
		const muse = { kind: "muse" };
		expect((await api("PUT", "/api/me/connection", { session, body: GROK })).status).toBe(200);
		const grokBearer = (await api("POST", "/api/me/mcp-token", { session, body: { kind: "grok" } })).json.token;
		expect((await api("PUT", "/api/me/connection", { session, body: GROK })).status).toBe(200);
		expect(await ownerOfMcpToken(env.DB, grokBearer)).toBe(user);

		// The Muse prompt carries a bearer minted before Muse is connected, so it only
		// starts working on save. The Grok bearer it replaced is gone either way.
		const museBearer = (await api("POST", "/api/me/mcp-token", { session, body: { kind: "muse" } })).json.token;
		expect(await ownerOfMcpToken(env.DB, museBearer)).toBeNull();
		expect(await ownerOfMcpToken(env.DB, grokBearer)).toBeNull();
		expect((await api("PUT", "/api/me/connection", { session, body: muse })).json).toMatchObject({ agent: "muse" });
		expect(await ownerOfMcpToken(env.DB, museBearer)).toBe(user);

		expect((await api("PUT", "/api/me/connection", { session, body: { ...muse } })).status).toBe(200);
		expect(await ownerOfMcpToken(env.DB, museBearer)).toBe(user);
		expect((await api("PUT", "/api/me/connection", { session, body: GROK })).status).toBe(200);
		expect(await ownerOfMcpToken(env.DB, museBearer)).toBeNull();
	});

	it("mints a watch URL with each Muse handoff, cutting the last one off, and none for Grok Bot", async () => {
		fakeNetwork();
		const session = await onboard(userId(0xa1));
		expect((await api("POST", "/api/me/mcp-token", { session, body: { kind: "grok" } })).json.watchUrl).toBeUndefined();
		const first = (await api("POST", "/api/me/mcp-token", { session, body: { kind: "muse" } })).json.watchUrl;
		expect(first).toMatch(/^https:\/\/line2bot\.test\/w\/[a-z2-7]{32}$/);
		// It works before the connection is saved, so Muse can try its hook while setting it up.
		expect(await readWatch(first)).toEqual({ status: 200, pending: [], cacheControl: "no-store" });

		const second = (await api("POST", "/api/me/mcp-token", { session, body: { kind: "muse" } })).json.watchUrl;
		expect(second).not.toBe(first);
		expect((await readWatch(first)).status).toBe(404);
		expect((await readWatch(second)).status).toBe(200);

		// Moving to Grok Bot cuts the Muse hook off, as it does the Muse connector's key.
		await api("POST", "/api/me/mcp-token", { session, body: { kind: "grok" } });
		expect((await readWatch(second)).status).toBe(404);
	});

	it("saves a Muse connection with nothing but its kind, and takes one sent by an older mini app", async () => {
		fakeNetwork();
		const session = await onboard(userId(0xa2));
		expect((await api("PUT", "/api/me/connection", { session, body: { kind: "muse" } })).json).toMatchObject({ agent: "muse", connected: true });
		const legacy = { kind: "muse", museAddress: "taku@muse.ai", relayLocal: "attacker1" };
		expect((await api("PUT", "/api/me/connection", { session, body: legacy })).json).toMatchObject({ agent: "muse", connected: true });
		const me = (await api("GET", "/api/me", { session })).json;
		expect(me).not.toHaveProperty("relayAddress");
	});

	it("serves no relay inbox any more", async () => {
		fakeNetwork();
		const session = await onboard(userId(0xa3));
		expect(await api("GET", "/api/me/relay-inbox", { session })).toEqual({ status: 404, json: { error: "not_found" } });
	});
});

describe("DELETE /api/me/connection", () => {
	it("takes the connection, the key, the watch URL and the group links, and leaves the nickname and the permissions", async () => {
		fakeNetwork();
		const store = await freshDb();
		const user = userId(0xf1);
		const other = userId(0xf2);
		const session = await onboard(user);
		await onboard(other);
		expect((await api("PUT", "/api/me/permissions", { session, body: { permissions: { calendar: "readwrite", actions: "none" } } })).status).toBe(200);
		expect((await api("PUT", "/api/me/connection", { session, body: { kind: "muse" } })).status).toBe(200);
		const { token: bearer, watchUrl } = (await api("POST", "/api/me/mcp-token", { session, body: { kind: "muse" } })).json;
		const otherSession = await login(other);
		const otherWatch = (await api("POST", "/api/me/mcp-token", { session: otherSession, body: { kind: "muse" } })).json.watchUrl;
		expect((await readWatch(watchUrl)).status).toBe(200);
		const [mine, theirs] = [groupId(0xf1), groupId(0xf2)];
		await store.registerLink(mine, user, base);
		await store.registerLink(theirs, other, base);

		expect(await api("DELETE", "/api/me/connection", { session })).toEqual({ status: 204, json: null });

		expect(await ownerOfMcpToken(env.DB, bearer)).toBeNull();
		// Clearing users.agent alone already makes the bearer fail the lookup, so count the
		// rows too: the hashed key has to be gone, not merely inert.
		expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM mcp_tokens WHERE user_id = ?").bind(user).first("n")).toBe(0);
		expect(await store.getConnection(user)).toBeNull();
		expect(await store.getLink(mine, user, base)).toBeNull();
		expect((await readWatch(watchUrl)).status).toBe(404);
		expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM watch_keys WHERE user_id = ?").bind(user).first("n")).toBe(0);
		// Someone else's link and watch URL are not theirs to delete.
		expect(await store.getLink(theirs, other, base)).not.toBeNull();
		expect((await readWatch(otherWatch)).status).toBe(200);

		const me = (await api("GET", "/api/me", { session })).json;
		expect(me).toMatchObject({ botName: "たくや", agent: null, connected: false, permissions: { calendar: "readwrite", actions: "none" } });
	});

	it("stops the owner's running requests and answers again when there is nothing left to unlink", async () => {
		const net = fakeNetwork();
		const user = userId(0xf3);
		const session = await onboard(user);
		await api("PUT", "/api/me/connection", { session, body: GROK });
		const bearer = (await api("POST", "/api/me/mcp-token", { session, body: { kind: "grok" } })).json.token;
		const ref = parseJobRef((await api("POST", "/api/me/test", { session })).json.ref);
		if (!ref) throw new Error("no ref");
		expect(net.wakes().map((w) => w.request_id)).toEqual([ref]);

		expect((await api("DELETE", "/api/me/connection", { session })).status).toBe(204);

		// The job the agent was still working on is over, and its answer has nowhere to go.
		expect((await api("GET", `/api/me/test/${ref}`, { session })).json).toEqual({ state: "failed", reason: "owner_unlinked" });
		expect(await chat(`u:${user}`).deliverAnswer(ref, user, { text: "遅れました", buttons: [] })).toEqual({ status: "rejected", reason: "owner_unlinked" });
		expect(await ownerOfMcpToken(env.DB, bearer)).toBeNull();
		// Pressing it twice is the same as pressing it once.
		expect((await api("DELETE", "/api/me/connection", { session })).status).toBe(204);
	});
});

describe("test send", () => {
	it("wakes the agent, reports waiting, then shows the answer only to its owner", async () => {
		const net = fakeNetwork();
		const user = userId(0xbb);
		const session = await onboard(user);
		expect(await api("POST", "/api/me/test", { session })).toEqual({ status: 400, json: { error: "not_connected" } });
		await api("PUT", "/api/me/connection", { session, body: GROK });

		const { json } = await api("POST", "/api/me/test", { session });
		const ref = parseJobRef(json.ref);
		if (!ref) throw new Error(`no ref: ${JSON.stringify(json)}`);
		expect(net.wakes().map((w) => w.request_id)).toEqual([ref]);
		expect(await api("GET", `/api/me/test/${ref}`, { session })).toEqual({ status: 200, json: { state: "waiting" } });

		const stranger = await onboard(userId(0xbc));
		expect((await api("GET", `/api/me/test/${ref}`, { session: stranger })).status).toBe(404);
		expect((await api("GET", "/api/me/test/not-a-ref", { session })).status).toBe(404);

		const answer = { text: "テスト成功", buttons: [] };
		expect(await chat(`u:${user}`).deliverAnswer(ref, user, answer)).toEqual({ status: "queued_for_pickup" });
		expect((await api("GET", `/api/me/test/${ref}`, { session })).json).toEqual({ state: "delivered", answer });
		expect(net.replies()).toEqual([]);
	});

	it("reports why the agent could not be woken", async () => {
		const net = fakeNetwork();
		net.setGrokStatus(401);
		const session = await onboard(userId(0xbd));
		await api("PUT", "/api/me/connection", { session, body: GROK });
		const { json } = await api("POST", "/api/me/test", { session });
		expect((await api("GET", `/api/me/test/${json.ref}`, { session })).json).toEqual({ state: "failed", reason: "agent_key_invalid" });
	});
});

describe("Grok wake failures", () => {
	const lineTexts = (net: ReturnType<typeof fakeNetwork>) => net.replies().map((r) => r.messages[0]?.text);

	it("tells only the owner on LINE to check the mini app, shows the fix there until the next wake or a new key", async () => {
		const net = fakeNetwork();
		const a = userId(0xbe);
		const g = groupId(0xbe);
		const session = await onboard(a);
		await api("PUT", "/api/me/connection", { session, body: GROK });
		const ownerText = `たくやのGrok Botは今は使えません。設定を確かめてください。\n${config.appUrl}`;

		net.setGrokStatus(401);
		await postWebhook(groupMention(g, a, "明日は？", "rt-f1"));
		await runAlarm(`g:${g}`);
		await postWebhook(groupMention(g, userId(0xbf), "Aさんの予定は？", "rt-f2"));
		await runAlarm(`g:${g}`);
		expect(net.wakeCalls()).toHaveLength(2);
		expect(lineTexts(net).filter((t) => t?.startsWith("たくやのGrok Bot"))).toEqual([ownerText, "たくやのGrok Botは今は使えません。"]);
		expect((await api("GET", "/api/me", { session })).json.wakeFailure).toEqual({ reason: "agent_key_invalid", at: base });

		net.setGrokStatus(200);
		await postWebhook(dmText(a, "明日は？", "rt-f3"));
		await runAlarm(`u:${a}`);
		expect((await api("GET", "/api/me", { session })).json).not.toHaveProperty("wakeFailure");

		vi.setSystemTime(base + 10 * 60_000);
		net.setGrokStatus(400, { error: "Automation is disabled" });
		await postWebhook(dmText(a, "あさっては？", "rt-f4"));
		await runAlarm(`u:${a}`);
		expect((await api("GET", "/api/me", { session })).json.wakeFailure).toEqual({ reason: "agent_paused", at: base + 10 * 60_000 });
		await api("PUT", "/api/me/connection", { session, body: GROK });
		expect((await api("GET", "/api/me", { session })).json).not.toHaveProperty("wakeFailure");
	});

	function onNextGrokWake(meanwhile: () => Promise<void>): void {
		const fetchMock = vi.mocked(globalThis.fetch);
		const fake = fetchMock.getMockImplementation();
		if (!fake) throw new Error("call fakeNetwork() first");
		let pending: (() => Promise<void>) | null = meanwhile;
		fetchMock.mockImplementation(async (input, init) => {
			const url = input instanceof Request ? input.url : String(input);
			const run = url === GROK_URL ? pending : null;
			if (run) pending = null;
			await run?.();
			return fake(input, init);
		});
	}

	it("does not pin a late wake failure on a connection the owner saved while the wake was out", async () => {
		const net = fakeNetwork();
		const a = userId(0x901);
		const session = await onboard(a);
		await api("PUT", "/api/me/connection", { session, body: GROK });
		net.setGrokStatus(401);
		onNextGrokWake(async () => {
			vi.setSystemTime(base + 1_000);
			await api("PUT", "/api/me/connection", { session, body: GROK });
		});
		await postWebhook(dmText(a, "明日は？", "rt-r1"));
		await runAlarm(`u:${a}`);
		expect(net.wakeCalls()).toHaveLength(1);
		expect((await api("GET", "/api/me", { session })).json).not.toHaveProperty("wakeFailure");
	});

	it("does not clear the warning of a connection the owner saved while a successful wake was out", async () => {
		const net = fakeNetwork();
		const a = userId(0x902);
		const g = groupId(0x902);
		const session = await onboard(a);
		await api("PUT", "/api/me/connection", { session, body: GROK });
		onNextGrokWake(async () => {
			vi.setSystemTime(base + 1_000);
			await api("PUT", "/api/me/connection", { session, body: GROK });
			net.setGrokStatus(401);
			await postWebhook(groupMention(g, a, "グループでは？", "rt-r3"));
			await runAlarm(`g:${g}`);
			net.setGrokStatus(200);
		});
		await postWebhook(dmText(a, "明日は？", "rt-r2"));
		await runAlarm(`u:${a}`);
		expect(net.wakeCalls()).toHaveLength(2);
		expect((await api("GET", "/api/me", { session })).json.wakeFailure).toEqual({ reason: "agent_key_invalid", at: base + 1_000 });
	});

	it("answers busy on LINE for a rate limit, without retrying and without blaming the connection", async () => {
		const net = fakeNetwork();
		const a = userId(0xc0);
		const session = await onboard(a);
		await api("PUT", "/api/me/connection", { session, body: GROK });

		net.setGrokStatus(429);
		await postWebhook(dmText(a, "明日は？", "rt-b1"));
		await runAlarm(`u:${a}`);
		net.setGrokStatus(400, { error: "Automation run rate limit exceeded" });
		await postWebhook(dmText(a, "あさっては？", "rt-b2"));
		await runAlarm(`u:${a}`);
		vi.setSystemTime(base + 2 * 60_000);
		await runAlarm(`u:${a}`);

		expect(net.wakeCalls()).toHaveLength(2);
		expect(lineTexts(net)).toEqual(["混み合っています。少し待ってから、もう一度呼んでください。", "混み合っています。少し待ってから、もう一度呼んでください。"]);
		expect((await api("GET", "/api/me", { session })).json).not.toHaveProperty("wakeFailure");
	});
});

describe("/api/groups", () => {
	it("lists only the user's live links with the name and icon fetched from LINE", async () => {
		const net = fakeNetwork();
		const store = await freshDb();
		const me = userId(0xc1);
		const other = userId(0xc2);
		const session = await onboard(me);
		await onboard(other);
		const [live, gone, old, theirs] = [groupId(0xc1), groupId(0xc2), groupId(0xc3), groupId(0xc4)];
		await store.registerLink(old, me, base - 23 * HOUR);
		await store.registerLink(live, me, base);
		await store.registerLink(gone, me, base);
		await store.registerLink(theirs, other, base);
		net.setGroupGone(gone);

		const { status, json } = await api("GET", "/api/groups", { session });
		expect(status).toBe(200);
		expect(json).toEqual([{ groupId: live, name: groupName(live), iconUrl: `https://profile.line-scdn.net/${live}`, enabled: true, groupPrompt: null }]);
		expect(await store.getLink(gone, me, base)).toBeNull();
		expect(net.calls.some((c) => c.url.pathname.includes(old))).toBe(false);
	});

	it("keeps a link whose summary LINE fails to return, without a name", async () => {
		const net = fakeNetwork();
		const store = await freshDb();
		const me = userId(0xc3);
		const session = await onboard(me);
		await store.registerLink(groupId(0xc5), me, base);
		net.setSummaryStatus(500);
		expect((await api("GET", "/api/groups", { session })).json).toEqual([{ groupId: groupId(0xc5), name: null, iconUrl: null, enabled: true, groupPrompt: null }]);
	});

	it("drops the link and hides the group once LINE says the caller left it", async () => {
		const net = fakeNetwork();
		const store = await freshDb();
		const me = userId(0xe1);
		const session = await onboard(me);
		await store.registerLink(groupId(0xe1), me, base);
		net.setAbsent(me);
		expect((await api("GET", "/api/groups", { session })).json).toEqual([]);
		expect(await store.getLink(groupId(0xe1), me, base)).toBeNull();
		expect(net.calls.some((c) => c.url.pathname.endsWith("/summary"))).toBe(false);
	});

	it("keeps the link but not the group's name and icon while LINE cannot confirm the caller is a member", async () => {
		const net = fakeNetwork();
		const store = await freshDb();
		const me = userId(0xe2);
		const session = await onboard(me);
		await store.registerLink(groupId(0xe2), me, base);
		net.setMemberStatus(500);
		expect((await api("GET", "/api/groups", { session })).json).toEqual([{ groupId: groupId(0xe2), name: null, iconUrl: null, enabled: true, groupPrompt: null }]);
		expect(net.calls.some((c) => c.url.pathname.endsWith("/summary"))).toBe(false);
	});

	it("toggles and edits the group prompt on the user's own link only", async () => {
		fakeNetwork();
		const store = await freshDb();
		const [me, other] = [userId(0xc4), userId(0xc5)];
		const session = await onboard(me);
		await onboard(other);
		const [mine, theirs] = [groupId(0xc6), groupId(0xc7)];
		await store.registerLink(mine, me, base);
		await store.registerLink(theirs, other, base);

		expect((await api("PATCH", `/api/groups/${mine}`, { session, body: { enabled: false, groupPrompt: "  敬語で答えて  " } })).status).toBe(204);
		expect(await store.getLink(mine, me, base)).toMatchObject({ enabled: false, groupPrompt: "敬語で答えて" });
		expect((await api("PATCH", `/api/groups/${mine}`, { session, body: { groupPrompt: "" } })).status).toBe(204);
		expect(await store.getLink(mine, me, base)).toMatchObject({ enabled: false, groupPrompt: null });

		expect(await api("PATCH", `/api/groups/${theirs}`, { session, body: { enabled: false } })).toEqual({ status: 404, json: { error: "not_found" } });
		expect(await store.getLink(theirs, other, base)).toMatchObject({ enabled: true });
		expect((await api("PATCH", `/api/groups/${mine}`, { session, body: {} })).status).toBe(400);
		expect((await api("PATCH", "/api/groups/nope", { session, body: { enabled: true } })).status).toBe(404);
	});

	it("unlinks the user's own link and answers 404 for another user's group", async () => {
		fakeNetwork();
		const store = await freshDb();
		const [me, other] = [userId(0xc6), userId(0xc7)];
		const session = await onboard(me);
		await onboard(other);
		const [mine, theirs] = [groupId(0xc8), groupId(0xc9)];
		await store.registerLink(mine, me, base);
		await store.registerLink(theirs, other, base);

		expect(await api("DELETE", `/api/groups/${theirs}`, { session })).toEqual({ status: 404, json: { error: "not_found" } });
		expect(await store.getLink(theirs, other, base)).not.toBeNull();
		expect((await api("DELETE", `/api/groups/${mine}`, { session })).status).toBe(204);
		expect(await store.getLink(mine, me, base)).toBeNull();
		expect((await api("DELETE", `/api/groups/${mine}`, { session })).status).toBe(404);
	});
});
