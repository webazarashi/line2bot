import { runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RELAY_HOLD_MS } from "../../src/agents/muse-relay.ts";
import { type LineUserId, newJobRef } from "../../src/domain/ids.ts";
import { DEFAULT_PERMISSIONS } from "../../src/domain/permissions.ts";
import { SEND_TOOL } from "../../src/domain/types.ts";
import { AWAITING_MAX } from "../../src/store/d1.ts";
import { callTool, chat, dmText, env, fakeNetwork, groupMention, memberLeft, museOwner, postWebhook, readWatch, runAlarm } from "./fakes.ts";
import { config, groupId, userId } from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;

let base = 0;
beforeEach(() => {
	base = Date.now() + 30 * DAY;
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(base);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

async function dmRequest(owner: LineUserId, text: string, replyToken: string): Promise<void> {
	await postWebhook(dmText(owner, text, replyToken));
	await runAlarm(`u:${owner}`);
}

async function groupRequest(group: ReturnType<typeof groupId>, from: LineUserId, text: string, replyToken: string): Promise<void> {
	await postWebhook(groupMention(group, from, text, replyToken));
	await runAlarm(`g:${group}`);
}

type Listed = { request_id: string; created_at: string; record: string };

async function listPending(token: string): Promise<Listed[]> {
	const res = await callTool(token, "list_pending_requests", {});
	expect(res.isError).toBeUndefined();
	return (res.structuredContent?.requests ?? []) as Listed[];
}

async function jobStates(key: string): Promise<unknown[]> {
	return runInDurableObject(chat(key), (_i, state) => state.storage.sql.exec("SELECT body FROM jobs").toArray().map((row) => JSON.parse(String(row.body)).state));
}

describe("Muse wake", () => {
	// Muse's hook comes to line2bot, so a request reaches nobody but LINE on the way in.
	it("hands the request over without calling out, and waits for the answer", async () => {
		const net = fakeNetwork();
		const a = userId(0xd1);
		const { watchUrl } = await museOwner(a, "はなこ");
		await dmRequest(a, "明日の予定は？", "rt-d1");

		expect(net.calls.filter((c) => c.url.origin !== config.lineApiBase)).toEqual([]);
		expect(await jobStates(`u:${a}`)).toEqual([{ s: "waiting", dispatchedAt: Date.now() }]);
		expect((await readWatch(watchUrl)).pending).toHaveLength(1);
	});
});

describe("the relay of the person who runs this deployment", () => {
	const owner = userId(0xee);
	const knocks = (net: ReturnType<typeof fakeNetwork>) => net.calls.filter((c) => c.url.href === config.museRelay?.url);

	it("is told the request_id and nothing from LINE, and keeps the hook from waking a second agent", async () => {
		const net = fakeNetwork();
		const { token, watchUrl } = await museOwner(owner, "はなこ");
		await dmRequest(owner, "明日の予定は？", "rt-ee-1");

		const [listed] = await listPending(token);
		expect(listed?.record).toContain("明日の予定は？");
		expect(knocks(net)).toMatchObject([{ method: "POST", auth: "Bearer test-relay-token", body: { request_id: listed?.request_id } }]);
		expect(Object.keys(knocks(net)[0]?.body ?? {})).toEqual(["request_id"]);
		expect((await readWatch(watchUrl)).pending).toEqual([]);

		// Nobody answered: the relay took the notice but Muse never got it, so the hook steps in.
		vi.setSystemTime(base + RELAY_HOLD_MS);
		expect((await readWatch(watchUrl)).pending).toEqual([listed?.request_id]);
	});

	it.each([503, 302, "network error"] as const)("leaves the request to the hook at once when the relay answers %s", async (status) => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const net = fakeNetwork();
		net.relayAnswers(status);
		const { token, watchUrl } = await museOwner(owner, "はなこ");
		await dmRequest(owner, "明日の予定は？", `rt-ee-${status}`);

		expect(knocks(net)).toHaveLength(1);
		const waiting = (await listPending(token)).map((r) => r.request_id);
		expect(waiting.length).toBeGreaterThan(0);
		expect((await readWatch(watchUrl)).pending).toContain(waiting.at(-1));
	});

	it("is not told of anyone else's request", async () => {
		const net = fakeNetwork();
		const a = userId(0xef);
		await museOwner(a, "けんじ");
		await dmRequest(a, "明日の予定は？", "rt-ef");
		expect(knocks(net)).toEqual([]);
	});
});

describe("the watch URL", () => {
	it("lists the owner's requests awaiting an answer as bare ids, oldest first, and is never cached", async () => {
		fakeNetwork();
		const a = userId(0xd2);
		const { token, watchUrl } = await museOwner(a, "はなこ");
		expect(await readWatch(watchUrl)).toEqual({ status: 200, pending: [], cacheControl: "no-store" });

		await dmRequest(a, "一つ目の依頼", "rt-d2-1");
		vi.setSystemTime(base + 1_000);
		await dmRequest(a, "二つ目の依頼", "rt-d2-2");

		const seen = await readWatch(watchUrl);
		expect(seen.cacheControl).toBe("no-store");
		expect(seen.pending).toHaveLength(2);
		for (const id of seen.pending ?? []) expect(id).toMatch(/^[a-z2-7]{26}$/);
		// The tool hands over the same requests in the same order, so the hook and the agent agree.
		const listed = await listPending(token);
		expect(listed.map((r) => r.request_id)).toEqual(seen.pending);
		expect(listed[0]?.record).toContain("一つ目の依頼");
		expect(listed[1]?.record).toContain("二つ目の依頼");
	});

	it("never lists another owner's requests", async () => {
		fakeNetwork();
		const a = userId(0xd3);
		const b = userId(0xd4);
		const mine = await museOwner(a, "はなこ");
		const theirs = await museOwner(b, "けんじ");
		await dmRequest(a, "はなこの依頼", "rt-d3");
		await dmRequest(b, "けんじの依頼", "rt-d4");

		const [aId] = (await readWatch(mine.watchUrl)).pending ?? [];
		const [bId] = (await readWatch(theirs.watchUrl)).pending ?? [];
		expect((await readWatch(mine.watchUrl)).pending).toEqual([aId]);
		expect((await readWatch(theirs.watchUrl)).pending).toEqual([bId]);
		expect(aId).not.toBe(bId);
		expect((await listPending(mine.token)).map((r) => r.request_id)).toEqual([aId]);
		expect((await listPending(theirs.token)).map((r) => r.request_id)).toEqual([bId]);
	});

	it("drops a request as soon as its answer is accepted, whether it went out at once or waits for pickup", async () => {
		const net = fakeNetwork();
		const a = userId(0xd5);
		const { token, watchUrl } = await museOwner(a, "はなこ");
		await dmRequest(a, "すぐ答える", "rt-d5-1");
		vi.setSystemTime(base + 1_000);
		await dmRequest(a, "あとで答える", "rt-d5-2");
		const [first, second] = (await readWatch(watchUrl)).pending ?? [];

		expect((await callTool(token, SEND_TOOL, { request_id: first, text: "答えです" })).structuredContent).toEqual({ status: "delivered" });
		expect((await readWatch(watchUrl)).pending).toEqual([second]);

		vi.setSystemTime(base + config.replyWindowMs + 5_000);
		await runAlarm(`u:${a}`);
		expect((await callTool(token, SEND_TOOL, { request_id: second, text: "遅れた答え" })).structuredContent).toEqual({ status: "queued_for_pickup" });
		expect((await callTool(token, SEND_TOOL, { request_id: second, text: "二度目" })).structuredContent).toEqual({ status: "duplicate" });
		expect((await readWatch(watchUrl)).pending).toEqual([]);
		expect(await listPending(token)).toEqual([]);
		expect(net.replies().length).toBeGreaterThan(0);
	});

	it("drops a request that failed, and one past its 24 hours", async () => {
		fakeNetwork();
		const a = userId(0xd6);
		const c = userId(0xd7);
		const g = groupId(0xd6);
		const { watchUrl } = await museOwner(a, "はなこ");
		await groupRequest(g, a, "私の依頼", "rt-d6-1");
		vi.setSystemTime(base + 1_000);
		await groupRequest(g, c, "メンバーの依頼", "rt-d6-2");
		const [own, guest] = (await readWatch(watchUrl)).pending ?? [];
		expect(guest).toBeDefined();

		// The member who asked left the group, so their request failed.
		await postWebhook(memberLeft(g, c));
		await runAlarm(`g:${g}`);
		expect((await readWatch(watchUrl)).pending).toEqual([own]);

		vi.setSystemTime(base + DAY + 1);
		expect((await readWatch(watchUrl)).pending).toEqual([]);
		await runAlarm(`g:${g}`);
		expect((await readWatch(watchUrl)).pending).toEqual([]);
	});

	it("hands over at most 20 at a time, the oldest first", async () => {
		const a = userId(0xd8);
		const { watchUrl } = await museOwner(a, "はなこ");
		const refs = Array.from({ length: AWAITING_MAX + 1 }, () => newJobRef());
		for (const [i, ref] of refs.entries()) {
			await env.DB.prepare("INSERT INTO job_refs (ref, chat_id, owner_id, created_at, expires_at, awaiting_answer) VALUES (?, 'x', ?, ?, ?, 1)")
				.bind(ref, a, base - (refs.length - i) * 1_000, base + DAY)
				.run();
		}
		expect(AWAITING_MAX).toBe(20);
		expect((await readWatch(watchUrl)).pending).toEqual(refs.slice(0, AWAITING_MAX));
	});

	it("answers 404 to a key nobody holds and to anything that is not a key, without caching it", async () => {
		const a = userId(0xd9);
		const { watchUrl } = await museOwner(a, "はなこ");
		for (const path of [`/w/${"a".repeat(32)}`, "/w/short", "/w/", `/w/${watchUrl.slice(-32).toUpperCase()}`]) {
			expect(await readWatch(`${config.publicBaseUrl}${path}`), path).toEqual({ status: 404, pending: null, cacheControl: "no-store" });
		}
		const posted = await exports.default.fetch(watchUrl, { method: "POST" });
		expect(posted.status).toBe(404);
	});

	it("keeps only the hash of the key", async () => {
		const a = userId(0xda);
		const { watchUrl } = await museOwner(a, "はなこ");
		const key = watchUrl.slice(watchUrl.lastIndexOf("/") + 1);
		const rows = await env.DB.prepare("SELECT key_hash FROM watch_keys WHERE user_id = ?").bind(a).all<{ key_hash: string }>();
		expect(rows.results).toHaveLength(1);
		expect(rows.results[0]?.key_hash).toMatch(/^[0-9a-f]{64}$/);
		expect(rows.results[0]?.key_hash).not.toContain(key);
	});
});

describe("list_pending_requests", () => {
	// Muse holds back a request from someone else only if the record says who asked and what
	// they may reach; these five are the ones Muse named as required.
	it("carries the request_id, where it came from, who asked, what they may reach and the LINE text", async () => {
		fakeNetwork();
		const a = userId(0xdb);
		const c = userId(0xdc);
		const g = groupId(0xdb);
		const { token, watchUrl } = await museOwner(a, "はなこ", DEFAULT_PERMISSIONS);
		await groupRequest(g, a, "私の依頼", "rt-db-1");
		vi.setSystemTime(base + 1_000);
		await groupRequest(g, c, "金曜の夜は空いてる？", "rt-db-2");
		const [own, guest] = (await readWatch(watchUrl)).pending ?? [];

		const listed = await listPending(token);
		expect(listed.map((r) => r.request_id)).toEqual([own, guest]);
		const fromMember = listed[1];
		expect(fromMember?.created_at).toBe(new Date(base + 1_000).toISOString());
		const lines = fromMember?.record.split("\n") ?? [];
		expect(lines).toContain(`request_id: ${guest}`);
		expect(lines).toContain("場所: LINE グループ");
		expect(lines).toContain("依頼者区分: その他（グループのメンバー）");
		expect(lines).toContain("権限範囲（持ち主以外からの依頼）: カレンダー=閲覧のみ、メールなど=閲覧のみ");
		expect(lines).toContain("> 依頼: 「金曜の夜は空いてる？」");
		expect(listed[0]?.record.split("\n")).toContain("依頼者区分: 持ち主");
	});

	it("is the same record get_request reads for a Muse owner", async () => {
		fakeNetwork();
		const a = userId(0xdd);
		const { token } = await museOwner(a, "はなこ");
		await dmRequest(a, "週末の天気は？", "rt-dd");
		const [listed] = await listPending(token);
		const read = await callTool(token, "get_request", { request_id: listed?.request_id });
		expect(read.structuredContent).toEqual({ prompt: listed?.record, state: "waiting" });
	});

	it("withholds a group request once LINE says the owner has left the group", async () => {
		const net = fakeNetwork();
		const a = userId(0xde);
		const g = groupId(0xde);
		const { token } = await museOwner(a, "はなこ");
		await groupRequest(g, a, "予定は？", "rt-de");
		expect(await listPending(token)).toHaveLength(1);
		net.setAbsent(a);
		expect(await listPending(token)).toEqual([]);
	});
});
