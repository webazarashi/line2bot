import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseJobRef } from "../../src/domain/ids.ts";
import { decodePostback } from "../../src/domain/postback.ts";
import {
	buttonFor,
	chat,
	dmText,
	env,
	fakeNetwork,
	GROK_KEY,
	GROK_URL,
	groupMention,
	groupQuote,
	leave,
	linkedUser,
	memberLeft,
	museOwner,
	postback,
	postbackData,
	postWebhook,
	runAlarm,
	unsend,
} from "./fakes.ts";
import type { EventCard } from "../../src/domain/types.ts";
import { D1Store } from "../../src/store/d1.ts";
import { shortTimeouts } from "../timeouts.ts";
import { config, freshDb, groupId, userId } from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;
const ANSWER = { text: "金曜19時はどうですか", buttons: [] };
/** Far enough ahead that the card always shows its year, whenever the suite runs. */
const PARTY: EventCard = { type: "event", status: "created", title: "忘年会", when: { allDay: false, start: Date.UTC(2099, 11, 19, 10), end: Date.UTC(2099, 11, 19, 12) } };
const PARTY_SUMMARY = "予定を追加しました：忘年会 2099年12月19日（土）19:00〜21:00";
const CARD_ANSWER = { text: "当日はリマインドします", buttons: [], card: PARTY };
const DM_PENDING = "たくやのGrok Botが考えています。少ししたら［結果を見る］を押してください。";
const GROUP_PENDING = (name: string, agent = "Grok Bot") => `${name}の${agent}が考えています。1分ほどしたら［結果を見る］を押してください。`;
const STILL_PENDING = "まだ考えています。少ししてからもう一度押してください。";

let base = 0;
beforeEach(() => {
	base = Date.now() + 10 * DAY;
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(base);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function refOf(requestId: string | undefined) {
	const ref = parseJobRef(requestId ?? "");
	if (!ref) throw new Error(`no ref in wake: ${requestId}`);
	return ref;
}

function jobRefRows(ref: string): Promise<unknown> {
	return env.DB.prepare("SELECT COUNT(*) AS n FROM job_refs WHERE ref = ?").bind(ref).first("n");
}

describe("ChatDO 1:1", () => {
	it("a signed webhook creates a job and wakes the owner's Grok routine", async () => {
		const net = fakeNetwork();
		const a = userId(0xa1);
		await linkedUser(a, "たくや");
		const res = await postWebhook(dmText(a, "明日の予定は？", "rt-a1"));
		expect(res.status).toBe(200);
		expect(net.wakeCalls()).toHaveLength(0);

		expect(await runAlarm(`u:${a}`)).toBe(true);
		const [wake] = net.wakes();
		expect(net.wakeCalls()[0]?.auth).toBe(`Bearer ${GROK_KEY}`);
		expect(wake?.type).toBe("line2bot.request");
		expect(wake?.v).toBe(1);
		expect(wake?.prompt).toContain("依頼: 「明日の予定は？」");
		expect(wake?.prompt).not.toMatch(/[UC][0-9a-f]{32}/);
		expect(refOf(wake?.request_id)).toBe(wake?.request_id);
		expect(net.loadings().map((c) => c.body)).toEqual([{ chatId: a, loadingSeconds: 60 }]);
	});

	it("answer before the deadline replies inline once, and the deadline then does nothing", async () => {
		const net = fakeNetwork();
		const a = userId(0xa2);
		await linkedUser(a, "たくや");
		const message = dmText(a, "了解？", "rt-a2");
		await postWebhook(message);
		await runAlarm(`u:${a}`);
		const ref = refOf(net.wakes()[0]?.request_id);
		// A 1:1 chat shows the typing animation and holds the token for the answer itself.
		expect(net.replies()).toEqual([]);

		expect(await chat(`u:${a}`).deliverAnswer(ref, a, ANSWER)).toEqual({ status: "delivered" });
		expect(net.replies()).toEqual([
			{
				replyToken: "rt-a2",
				messages: [
					{
						type: "text",
						text: ANSWER.text,
						quoteToken: message.message.quoteToken,
						sender: { name: "たくやのGrok Bot", iconUrl: `${config.publicBaseUrl}/icons/bot-grok.png` },
					},
				],
			},
		]);

		vi.setSystemTime(base + config.replyWindowMs + 1_000);
		await runAlarm(`u:${a}`);
		expect(net.replies()).toHaveLength(1);
		expect(await chat(`u:${a}`).deliverAnswer(ref, a, { text: "again", buttons: [] })).toEqual({ status: "duplicate" });
		const job = await runInDurableObject(chat(`u:${a}`), (_i, state) => JSON.parse(String(state.storage.sql.exec("SELECT body FROM jobs").one().body)));
		expect(job).toMatchObject({ state: { s: "delivered" }, runRef: expect.stringMatching(/^run-\d+$/) });
	});

	it("deadline first replies pending with [結果を見る], and the late answer waits for the tap", async () => {
		const net = fakeNetwork();
		const a = userId(0xa3);
		await linkedUser(a, "たくや");
		await postWebhook(dmText(a, "お店を探して", "rt-a3"));
		await runAlarm(`u:${a}`);
		const ref = refOf(net.wakes()[0]?.request_id);

		vi.setSystemTime(base + config.replyWindowMs + 1_000);
		await runAlarm(`u:${a}`);
		const [pending] = net.replies();
		expect(pending?.replyToken).toBe("rt-a3");
		expect(pending?.messages[0]?.altText).toBe(DM_PENDING);
		const [pk] = postbackData(pending?.messages[0]);
		expect(pk && decodePostback(pk)?.k).toBe("pk");

		expect(await chat(`u:${a}`).deliverAnswer(ref, a, ANSWER)).toEqual({ status: "queued_for_pickup" });
		expect(net.replies()).toHaveLength(1);

		await postWebhook(postback({ type: "user", userId: a }, pk ?? "", "rt-a3-pk"));
		await runAlarm(`u:${a}`);
		const replies = net.replies();
		expect(replies).toHaveLength(2);
		expect(replies[1]?.replyToken).toBe("rt-a3-pk");
		expect(replies[1]?.messages[0]?.text).toBe(ANSWER.text);
	});

	it("sends an event card as one unquoted Flex card, the same inline and through [結果を見る]", async () => {
		const net = fakeNetwork();
		const inline = userId(0xaa);
		const late = userId(0xab);
		await linkedUser(inline, "たくや");
		await linkedUser(late, "たくや");

		await postWebhook(dmText(inline, "忘年会を入れて", "rt-a8"));
		await runAlarm(`u:${inline}`);
		await chat(`u:${inline}`).deliverAnswer(refOf(net.wakes().at(-1)?.request_id), inline, CARD_ANSWER);
		const [shown] = net.replies().at(-1)?.messages ?? [];

		await postWebhook(dmText(late, "忘年会を入れて", "rt-a9"));
		await runAlarm(`u:${late}`);
		const ref = refOf(net.wakes().at(-1)?.request_id);
		vi.setSystemTime(base + config.replyWindowMs + 1_000);
		await runAlarm(`u:${late}`);
		const [pk] = postbackData(net.replies().at(-1)?.messages[0]);
		expect(await chat(`u:${late}`).deliverAnswer(ref, late, CARD_ANSWER)).toEqual({ status: "queued_for_pickup" });
		await postWebhook(postback({ type: "user", userId: late }, pk ?? "", "rt-a9-pk"));
		await runAlarm(`u:${late}`);
		const pickedUp = net.replies().at(-1);

		expect(shown).toMatchObject({ type: "flex", altText: PARTY_SUMMARY, sender: { name: "たくやのGrok Bot" } });
		expect(shown?.quoteToken).toBeUndefined();
		expect(JSON.stringify(shown?.contents)).toContain("当日はリマインドします");
		expect(pickedUp?.replyToken).toBe("rt-a9-pk");
		expect(pickedUp?.messages).toEqual([shown]);
	});

	it("an alarm that runs again while the first is still waking the agent makes no second job", async () => {
		const net = fakeNetwork();
		const a = userId(0xa9);
		await linkedUser(a, "たくや");
		const fetchMock = vi.mocked(globalThis.fetch);
		const network = fetchMock.getMockImplementation();
		let rerun = false;
		fetchMock.mockImplementation(async (input, init) => {
			if (!rerun && new Request(input, init).url === GROK_URL) {
				rerun = true;
				await runInDurableObject(chat(`u:${a}`), (instance) => instance.alarm());
			}
			return network ? network(input, init) : new Response(null, { status: 599 });
		});
		await postWebhook(dmText(a, "一回だけ起こして", "rt-a9"));
		await runAlarm(`u:${a}`);
		expect(rerun).toBe(true);
		expect(net.wakes()).toHaveLength(1);
		const jobs = await runInDurableObject(chat(`u:${a}`), (_i, state) => state.storage.sql.exec("SELECT id FROM jobs").toArray());
		expect(jobs).toHaveLength(1);
	});

	it("the same webhookEventId twice makes one job and one reply", async () => {
		const net = fakeNetwork();
		const a = userId(0xa4);
		await linkedUser(a, "たくや");
		const message = dmText(a, "一回だけ", "rt-a4");
		await postWebhook(message);
		await postWebhook({ ...message, deliveryContext: { isRedelivery: true } });
		await runAlarm(`u:${a}`);
		expect(net.wakes()).toHaveLength(1);
		const jobs = await runInDurableObject(chat(`u:${a}`), (_i, state) => state.storage.sql.exec("SELECT id FROM jobs").toArray());
		expect(jobs).toHaveLength(1);

		await chat(`u:${a}`).deliverAnswer(refOf(net.wakes()[0]?.request_id), a, ANSWER);
		await postWebhook(message);
		await runAlarm(`u:${a}`);
		expect(net.replies()).toHaveLength(1);
		expect(net.wakes()).toHaveLength(1);
	});

	it.each<[string, number | "network error" | "hang", number]>([
		["400", 400, 0xa6],
		["a network error", "network error", 0x301],
		["no answer", "hang", 0x401],
	])("keeps an answer whose reply got %s and offers it with the next reply in the chat", async (_label, failure, n) => {
		const net = fakeNetwork();
		shortTimeouts();
		const a = userId(n);
		await linkedUser(a, "たくや");
		await postWebhook(dmText(a, "一つ目", "rt-o1"));
		await runAlarm(`u:${a}`);
		net.setReplyStatus(failure);
		expect(await chat(`u:${a}`).deliverAnswer(refOf(net.wakes()[0]?.request_id), a, ANSWER)).toEqual({ status: "queued_for_pickup" });
		net.setReplyStatus(200);

		await postWebhook(dmText(a, "二つ目", "rt-o2"));
		await runAlarm(`u:${a}`);
		await chat(`u:${a}`).deliverAnswer(refOf(net.wakes()[1]?.request_id), a, { text: "二つ目の答え", buttons: [] });
		const second = net.replies().at(-1);
		expect(second?.replyToken).toBe("rt-o2");
		expect(second?.messages.map((m) => m.text ?? m.altText)).toEqual(["二つ目の答え", "たくやのGrok Botの回答が届いています"]);

		const [pk] = postbackData(second?.messages[1]);
		await postWebhook(postback({ type: "user", userId: a }, pk ?? "", "rt-o3"));
		await runAlarm(`u:${a}`);
		expect(net.replies().at(-1)?.messages[0]?.text).toBe(ANSWER.text);
	});

	it("gives up on a wake that never answers so the deadline in the same alarm still replies", async () => {
		const net = fakeNetwork();
		const limits = shortTimeouts();
		const a = userId(0x402);
		await linkedUser(a, "たくや");
		net.setGrokStatus("hang");
		const fetchMock = vi.mocked(globalThis.fetch);
		const network = fetchMock.getMockImplementation();
		fetchMock.mockImplementation(async (input, init) => {
			if (new Request(input, init).url === GROK_URL) vi.setSystemTime(base + config.replyWindowMs + 1_000);
			return network ? network(input, init) : new Response(null, { status: 599 });
		});
		await postWebhook(dmText(a, "じっくり考えて", "rt-t1"));
		await runAlarm(`u:${a}`);
		expect(net.replies().map((r) => [r.replyToken, r.messages[0]?.altText])).toEqual([["rt-t1", DM_PENDING]]);
		expect(limits.length).toBeGreaterThan(0);
		for (const ms of limits) expect(ms).toBeLessThanOrEqual(10_000);
	});

	it("does not send on a token that lapsed while the reply was being built, and offers the answer later", async () => {
		const net = fakeNetwork();
		const a = userId(0x403);
		await linkedUser(a, "たくや");
		await postWebhook(dmText(a, "お店を探して", "rt-t2"));
		await runAlarm(`u:${a}`);
		const ref = refOf(net.wakes()[0]?.request_id);
		const getUser = D1Store.prototype.getUser;
		vi.spyOn(D1Store.prototype, "getUser").mockImplementationOnce(async function (this: D1Store, id) {
			vi.setSystemTime(base + 61_000);
			return getUser.call(this, id);
		});
		vi.setSystemTime(base + config.replyWindowMs + 1_000);
		await runAlarm(`u:${a}`);
		expect(net.replies()).toEqual([]);

		expect(await chat(`u:${a}`).deliverAnswer(ref, a, ANSWER)).toEqual({ status: "queued_for_pickup" });
		await postWebhook(dmText(a, "二つ目", "rt-t3"));
		await runAlarm(`u:${a}`);
		await chat(`u:${a}`).deliverAnswer(refOf(net.wakes()[1]?.request_id), a, { text: "二つ目の答え", buttons: [] });
		expect(net.replies().map((r) => [r.replyToken, r.messages.map((m) => m.text ?? m.altText)])).toEqual([["rt-t3", ["二つ目の答え", "たくやのGrok Botの回答が届いています"]]]);
	});

	it("rejects an answer from someone other than the job's owner", async () => {
		const net = fakeNetwork();
		const a = userId(0xa5);
		await linkedUser(a, "たくや");
		await postWebhook(dmText(a, "x", "rt-a5"));
		await runAlarm(`u:${a}`);
		const ref = refOf(net.wakes()[0]?.request_id);
		expect(await chat(`u:${a}`).deliverAnswer(ref, userId(0xbad), ANSWER)).toEqual({ status: "rejected", reason: "not_owner" });
		expect(net.replies()).toHaveLength(0);
	});
});

describe("ChatDO group", () => {
	// Answers take over a minute, so a group hears at once instead of sitting in silence.
	it("says at once that the AI has the request, answers an early [結果を見る] with still thinking, and shows the answer on the next tap", async () => {
		const net = fakeNetwork();
		const g = groupId(0x6a);
		const a = userId(0x6a);
		const c = userId(0x6b);
		await linkedUser(a, "たくや");
		await (await freshDb()).registerLink(g, a, Date.now());

		await postWebhook(groupMention(g, c, "来週あいてる？", "rt-p1"));
		await runAlarm(`g:${g}`);
		expect(net.wakes()).toHaveLength(1);
		const [ack] = net.replies();
		expect(ack?.replyToken).toBe("rt-p1");
		// The group's first use also carries the notice that requests go to an outside AI.
		expect(ack?.messages.map((m) => m.type)).toEqual(["flex", "text"]);
		expect(ack?.messages[0]).toMatchObject({
			type: "flex",
			altText: GROUP_PENDING("たくや"),
			sender: { name: "たくやのGrok Bot", iconUrl: `${config.publicBaseUrl}/icons/bot-grok.png` },
		});
		const pickup = buttonFor(ack?.messages[0], "結果を見る");
		expect(decodePostback(pickup)?.k).toBe("pk");
		expect(net.loadings()).toEqual([]);

		// The reply window passing adds nothing: the token already went to the acknowledgement.
		vi.setSystemTime(base + config.replyWindowMs + 1_000);
		await runAlarm(`g:${g}`);
		expect(net.replies()).toHaveLength(1);

		await postWebhook(postback({ type: "group", groupId: g, userId: c }, pickup, "rt-p2"));
		await runAlarm(`g:${g}`);
		const early = net.replies().at(-1);
		expect(early?.replyToken).toBe("rt-p2");
		expect(early?.messages[0]?.altText).toBe(STILL_PENDING);
		expect(buttonFor(early?.messages[0], "結果を見る")).toBe(pickup);

		expect(await chat(`g:${g}`).deliverAnswer(refOf(net.wakes()[0]?.request_id), a, ANSWER)).toEqual({ status: "queued_for_pickup" });
		await postWebhook(postback({ type: "group", groupId: g, userId: c }, pickup, "rt-p3"));
		await runAlarm(`g:${g}`);
		expect(net.replies().at(-1)).toMatchObject({ replyToken: "rt-p3", messages: [{ type: "text", text: ANSWER.text, sender: { name: "たくやのGrok Bot" } }] });
	});

	it("speaks as the owner's Muse, with Muse's icon, when the request went to Muse", async () => {
		const net = fakeNetwork();
		const g = groupId(0x6c);
		const a = userId(0x6c);
		await museOwner(a, "はなこ");
		await postWebhook(groupMention(g, a, "今日の予定は？", "rt-m1"));
		await runAlarm(`g:${g}`);
		expect(net.replies()[0]?.messages[0]).toMatchObject({
			altText: GROUP_PENDING("はなこ", "Muse"),
			sender: { name: "はなこのMuse", iconUrl: `${config.publicBaseUrl}/icons/bot-muse.png` },
		});
	});

	it("shortens a nickname saved under the old limit so the reply's name fits LINE's 20", async () => {
		const net = fakeNetwork();
		const g = groupId(0x6d);
		const a = userId(0x6d);
		await linkedUser(a, "あ".repeat(14));
		await postWebhook(groupMention(g, a, "予定は？", "rt-l1"));
		await runAlarm(`g:${g}`);
		const name = net.replies()[0]?.messages[0]?.sender?.name;
		expect(name).toBe(`${"あ".repeat(10)}…のGrok Bot`);
		expect(name).toHaveLength(20);
	});

	it("a second sel tap is stale and dispatches only once; other members cannot pick", async () => {
		const net = fakeNetwork();
		const g = groupId(0x61);
		const a = userId(0xb1);
		const b = userId(0xb2);
		const c = userId(0xb3);
		await linkedUser(a, "A");
		await linkedUser(b, "B");
		const store = await freshDb();
		await store.registerLink(g, a, Date.now());

		await postWebhook(groupMention(g, b, "お店も探して", "rt-g1"));
		await runAlarm(`g:${g}`);
		const [chooser] = net.replies();
		expect(chooser?.messages[0]?.altText).toBe("誰の AI で答える？");
		const [selA] = postbackData(chooser?.messages[0]);
		expect(selA && decodePostback(selA)?.k).toBe("sel");

		await postWebhook(postback({ type: "group", groupId: g, userId: c }, selA ?? "", "rt-g2"));
		await runAlarm(`g:${g}`);
		expect(net.wakes()).toHaveLength(0);

		await postWebhook(postback({ type: "group", groupId: g, userId: b }, selA ?? "", "rt-g3"));
		await runAlarm(`g:${g}`);
		expect(net.wakes()).toHaveLength(1);
		expect(net.wakes()[0]?.prompt).toContain("依頼者: 別の LINE ユーザー（持ち主ではありません）");
		expect(net.wakes()[0]?.prompt).toContain("> 依頼者の名前: 「B」");
		expect(net.replies().at(-1)?.messages[0]?.altText).toBe(GROUP_PENDING("A"));

		await postWebhook(postback({ type: "group", groupId: g, userId: b }, selA ?? "", "rt-g4"));
		await runAlarm(`g:${g}`);
		expect(net.wakes()).toHaveLength(1);
		const last = net.replies().at(-1);
		expect(last?.replyToken).toBe("rt-g4");
		expect(last?.messages[0]?.text).toBe("このボタンはもう使えません。期限が切れたか、すでに選ばれています。");
		expect(net.replies().map((r) => r.replyToken)).toEqual(["rt-g1", "rt-g3", "rt-g4"]);
	});

	it("does not wake a bot from the chooser once its owner turned it off in the group", async () => {
		const net = fakeNetwork();
		const g = groupId(0x601);
		const [a, b] = [userId(0x601), userId(0x602)];
		await linkedUser(a, "A");
		await linkedUser(b, "B");
		const store = await freshDb();
		await store.registerLink(g, a, Date.now());
		await postWebhook(groupMention(g, b, "お店も探して", "rt-s1"));
		await runAlarm(`g:${g}`);
		const [selA] = postbackData(net.replies()[0]?.messages[0]);

		await store.updateLink(g, a, { enabled: false }, Date.now());
		await postWebhook(postback({ type: "group", groupId: g, userId: b }, selA ?? "", "rt-s2"));
		await runAlarm(`g:${g}`);
		expect(net.wakes()).toHaveLength(0);
		expect(net.replies().at(-1)?.messages[0]?.text).toBe("このボタンはもう使えません。期限が切れたか、すでに選ばれています。");
	});

	it("drops a queued group wake once the owner turned the bot off in the group", async () => {
		const net = fakeNetwork();
		const g = groupId(0x603);
		const a = userId(0x603);
		await linkedUser(a, "A");
		net.setGrokStatus(503);
		await postWebhook(groupMention(g, a, "予定は？", "rt-s3"));
		await runAlarm(`g:${g}`);
		expect(net.wakeCalls()).toHaveLength(1);

		await (await freshDb()).updateLink(g, a, { enabled: false }, Date.now());
		net.setGrokStatus(200);
		vi.setSystemTime(base + 5_000);
		await runAlarm(`g:${g}`);
		expect(net.wakeCalls()).toHaveLength(1);
		expect(net.replies().at(-1)?.messages[0]?.text).toBe("AのGrok Botはこのグループでオフになっているので、依頼を取り消しました。");
	});

	it("a quote of the bot's answer continues with that bot, without a chooser", async () => {
		const net = fakeNetwork();
		const g = groupId(0x64);
		const a = userId(0xf1);
		const b = userId(0xf2);
		const c = userId(0xf3);
		await linkedUser(a, "A");
		await linkedUser(b, "B");
		const store = await freshDb();
		await store.registerLink(g, b, Date.now());

		await postWebhook(groupMention(g, a, "日程調整して", "rt-q1"));
		await runAlarm(`g:${g}`);
		const selectA = buttonFor(net.replies()[0]?.messages[0], "AのGrok Bot");
		await postWebhook(postback({ type: "group", groupId: g, userId: a }, selectA, "rt-q2"));
		await runAlarm(`g:${g}`);
		const pickup = buttonFor(net.replies().at(-1)?.messages[0], "結果を見る");
		await chat(`g:${g}`).deliverAnswer(refOf(net.wakes()[0]?.request_id), a, { text: "金曜か土曜はどうですか", buttons: [] });
		await postWebhook(postback({ type: "group", groupId: g, userId: a }, pickup, "rt-q2-pk"));
		await runAlarm(`g:${g}`);
		const answerId = net.sentIds.at(-1)?.[0] ?? "";

		await postWebhook(groupQuote(g, c, "金曜は無理", "rt-q3", answerId));
		await postWebhook(groupQuote(g, c, "関係ない引用", "rt-q4", "123456"));
		await runAlarm(`g:${g}`);
		expect(net.wakes()).toHaveLength(2);
		const prompt = net.wakes()[1]?.prompt ?? "";
		expect(prompt).toContain("持ち主「A」");
		expect(prompt).toContain("依頼者: 連携していないグループのメンバー（持ち主ではありません）");
		expect(prompt).toContain("前回のあなたの回答: 「金曜か土曜はどうですか」");
		expect(prompt).toContain("依頼: 「金曜は無理」");
		expect(net.replies().map((r) => r.replyToken)).toEqual(["rt-q1", "rt-q2", "rt-q2-pk", "rt-q3"]);
	});

	// LINE returns an id for every message it sent, a Flex card's included, and lets people
	// quote a card (the quote shows its altText), so a card answer continues the same way.
	it("a quote of the bot's card continues with that bot, and the prompt reads the card's summary", async () => {
		const net = fakeNetwork();
		const g = groupId(0x67);
		const a = userId(0xf6);
		const c = userId(0xf7);
		await linkedUser(a, "A");

		await postWebhook(groupMention(g, a, "忘年会を入れて", "rt-qc1"));
		await runAlarm(`g:${g}`);
		await chat(`g:${g}`).deliverAnswer(refOf(net.wakes()[0]?.request_id), a, CARD_ANSWER);
		// The card, then the group's one-time notice that requests go to the owner's AI.
		expect(net.replies().at(-1)?.messages.map((m) => m.type)).toEqual(["flex", "text"]);
		const cardId = net.sentIds.at(-1)?.[0] ?? "";

		await postWebhook(groupQuote(g, c, "場所はどこ？", "rt-qc2", cardId));
		await runAlarm(`g:${g}`);
		expect(net.wakes()).toHaveLength(2);
		expect(net.wakes()[1]?.prompt).toContain(`前回のあなたの回答: 「${PARTY_SUMMARY} 当日はリマインドします」`);
	});

	it("shows the first-use notice once and fails the job when the owner already left", async () => {
		const net = fakeNetwork();
		const g = groupId(0x62);
		const a = userId(0xc1);
		await linkedUser(a, "A");
		net.setAbsent(a);
		await postWebhook(groupMention(g, a, "予定は？", "rt-h1"));
		await runAlarm(`g:${g}`);
		expect(net.wakes()).toHaveLength(0);
		const [reply] = net.replies();
		expect(reply?.messages.map((m) => m.text)).toEqual([
			"Aさんがこのグループにいないので、依頼を取り消しました。",
			"bot を呼んだ発言は、その人がつないだ外部の AI（Muse・Grok Bot）に送られます。",
		]);
		expect(await (await freshDb()).activeLinks(g, Date.now())).toEqual([]);
	});

	it.each<[string, number | "network error", number]>([
		["a 500", 500, 0x501],
		["a network error", "network error", 0x502],
	])("holds the wake while LINE answers the membership check with %s, and wakes once it confirms", async (_label, failure, n) => {
		const net = fakeNetwork();
		const g = groupId(n);
		const a = userId(n);
		await linkedUser(a, "A");
		net.setMemberStatus(failure);
		await postWebhook(groupMention(g, a, "予定は？", `rt-m${n}`));
		await runAlarm(`g:${g}`);
		expect(net.wakes()).toHaveLength(0);

		net.setMemberStatus(200);
		vi.setSystemTime(base + 5_000);
		await runAlarm(`g:${g}`);
		expect(net.wakes()).toHaveLength(1);
	});

	it("checks owner and requester again before a retried wake and stops when the requester left", async () => {
		const net = fakeNetwork();
		const g = groupId(0x503);
		const [a, b] = [userId(0x503), userId(0x504)];
		await linkedUser(a, "A");
		await (await freshDb()).registerLink(g, a, Date.now());
		net.setGrokStatus(503);
		await postWebhook(groupMention(g, b, "予定は？", "rt-m3"));
		await runAlarm(`g:${g}`);
		expect(net.wakeCalls()).toHaveLength(1);

		net.setGrokStatus(200);
		net.setAbsent(b);
		vi.setSystemTime(base + 5_000);
		await runAlarm(`g:${g}`);
		expect(net.wakeCalls()).toHaveLength(1);
		expect(net.memberChecks()).toEqual([a, b, a, b]);
		expect(net.replies().at(-1)?.messages[0]?.text).toBe("依頼した人がこのグループにいないので、依頼を取り消しました。");
	});

	it("fails with a plain reason once LINE never confirmed membership through every retry", async () => {
		const net = fakeNetwork();
		const g = groupId(0x505);
		const a = userId(0x505);
		await linkedUser(a, "A");
		net.setMemberStatus(500);
		await postWebhook(groupMention(g, a, "予定は？", "rt-m5"));
		for (const at of [0, 5_000, 25_000, 50_000, 85_000]) {
			vi.setSystemTime(base + at);
			await runAlarm(`g:${g}`);
		}
		expect(net.wakes()).toHaveLength(0);
		const [pk] = postbackData(net.replies()[0]?.messages[0]);
		await postWebhook(postback({ type: "group", groupId: g, userId: a }, pk ?? "", "rt-m5-pk"));
		await runAlarm(`g:${g}`);
		expect(net.replies().at(-1)?.messages[0]?.text).toBe("グループの参加者を確かめられなかったので、依頼を送れませんでした。少し待ってから、もう一度呼んでください。");
	});

	it("cancels a waiting group job once its requester leaves, so the answer is never posted", async () => {
		const net = fakeNetwork();
		const g = groupId(0x701);
		const [a, b] = [userId(0x701), userId(0x702)];
		await linkedUser(a, "A");
		await (await freshDb()).registerLink(g, a, Date.now());
		await postWebhook(groupMention(g, b, "予定は？", "rt-l1"));
		await runAlarm(`g:${g}`);
		const ref = refOf(net.wakes()[0]?.request_id);

		await postWebhook(memberLeft(g, b));
		await runAlarm(`g:${g}`);
		expect(await chat(`g:${g}`).deliverAnswer(ref, a, ANSWER)).toEqual({ status: "rejected", reason: "requester_left" });
	});

	it("drops a group answer waiting for pickup once its owner leaves", async () => {
		const net = fakeNetwork();
		const g = groupId(0x703);
		const [a, c] = [userId(0x703), userId(0x704)];
		await linkedUser(a, "A");
		await postWebhook(groupMention(g, a, "予定は？", "rt-l2"));
		await runAlarm(`g:${g}`);
		const ref = refOf(net.wakes()[0]?.request_id);
		vi.setSystemTime(base + 50_000);
		await runAlarm(`g:${g}`);
		const [pk] = postbackData(net.replies()[0]?.messages[0]);
		vi.setSystemTime(base + 61_000);
		expect(await chat(`g:${g}`).deliverAnswer(ref, a, ANSWER)).toEqual({ status: "queued_for_pickup" });

		await postWebhook(memberLeft(g, a));
		await runAlarm(`g:${g}`);
		await postWebhook(postback({ type: "group", groupId: g, userId: c }, pk ?? "", "rt-l3"));
		await runAlarm(`g:${g}`);
		expect(net.replies().at(-1)?.messages.map((m) => m.text)).toEqual(["Aさんがこのグループにいないので、依頼を取り消しました。"]);
	});

	it("leave deletes the D1 index of the group's jobs", async () => {
		const net = fakeNetwork();
		const g = groupId(0x801);
		const a = userId(0x801);
		await linkedUser(a, "A");
		await postWebhook(groupMention(g, a, "予定は？", "rt-r1"));
		await runAlarm(`g:${g}`);
		const ref = refOf(net.wakes()[0]?.request_id);
		expect(await jobRefRows(ref)).toBe(1);

		await postWebhook(leave(g));
		await runAlarm(`g:${g}`);
		expect(await jobRefRows(ref)).toBe(0);
	});

	it("leave deletes the group's links and empties the ChatDO", async () => {
		fakeNetwork();
		const g = groupId(0x63);
		const a = userId(0xd1);
		const b = userId(0xd2);
		await linkedUser(a, "A");
		await linkedUser(b, "B");
		const store = await freshDb();
		await store.registerLink(g, a, Date.now());
		await postWebhook(groupMention(g, b, "どっち？", "rt-l1"));
		await runAlarm(`g:${g}`);
		expect(await store.activeLinks(g, Date.now())).toHaveLength(2);

		await postWebhook(leave(g));
		await runAlarm(`g:${g}`);
		expect(await store.activeLinks(g, Date.now())).toEqual([]);
		const left = await runInDurableObject(chat(`g:${g}`), async (_i, state) => ({
			tables: state.storage.sql
				.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name != 'sqlite_sequence'")
				.toArray(),
			alarm: await state.storage.getAlarm(),
		}));
		expect(left).toEqual({ tables: [], alarm: null });
	});
});

describe("recent exchanges in the prompt", () => {
	const exchangeRows = (key: string) => runInDurableObject(chat(key), (_i, state) => state.storage.sql.exec("SELECT COUNT(*) AS n FROM exchanges").one().n);

	it("carries the last three answered exchanges of the chat, drops an unsent one, and forgets them after 24 h", async () => {
		const net = fakeNetwork();
		const a = userId(0xe5);
		await linkedUser(a, "A");
		const lastPrompt = () => net.wakes().at(-1)?.prompt ?? "";
		const ask = async (text: string, token: string) => {
			const message = dmText(a, text, token);
			await postWebhook(message);
			await runAlarm(`u:${a}`);
			vi.setSystemTime(Date.now() + 1_000);
			return message;
		};
		const asked = [];
		for (const i of [1, 2, 3, 4]) {
			asked.push(await ask(`質問${i}`, `rt-x${i}`));
			await chat(`u:${a}`).deliverAnswer(refOf(net.wakes().at(-1)?.request_id), a, { text: `答え${i}`, buttons: [] });
			vi.setSystemTime(Date.now() + 1_000);
		}

		await ask("質問5", "rt-x5");
		const recent = ["> このトークでの直近のやり取り（古い順）:", "> 依頼: 「質問2」", "> 回答: 「答え2」", "> 依頼: 「質問3」", "> 回答: 「答え3」", "> 依頼: 「質問4」", "> 回答: 「答え4」"];
		expect(lastPrompt()).toContain(recent.join("\n"));
		expect(lastPrompt()).not.toContain("質問1");

		await postWebhook(unsend(a, asked[2]?.message.id ?? ""));
		await runAlarm(`u:${a}`);
		await ask("質問6", "rt-x6");
		expect(lastPrompt()).toContain("> 依頼: 「質問2」");
		expect(lastPrompt()).not.toContain("質問3");

		vi.setSystemTime(Date.now() + DAY);
		await ask("質問7", "rt-x7");
		expect(lastPrompt()).not.toContain("直近のやり取り");
	});

	it("carries a card answer as its one-line summary", async () => {
		const net = fakeNetwork();
		const a = userId(0xe8);
		await linkedUser(a, "A");
		await postWebhook(dmText(a, "忘年会を入れて", "rt-xc1"));
		await runAlarm(`u:${a}`);
		await chat(`u:${a}`).deliverAnswer(refOf(net.wakes().at(-1)?.request_id), a, CARD_ANSWER);
		vi.setSystemTime(Date.now() + 1_000);

		await postWebhook(dmText(a, "やっぱり20時からにして", "rt-xc2"));
		await runAlarm(`u:${a}`);
		expect(net.wakes().at(-1)?.prompt).toContain(["> 依頼: 「忘年会を入れて」", `> 回答: 「${PARTY_SUMMARY} 当日はリマインドします」`].join("\n"));
	});

	it("leaves out what another member's bot answered in the group, and drops a leaver's exchanges", async () => {
		const net = fakeNetwork();
		const g = groupId(0x66);
		const a = userId(0xe6);
		const b = userId(0xe7);
		await linkedUser(a, "A");
		await linkedUser(b, "B");
		const store = await freshDb();
		await store.registerLink(g, a, Date.now());
		await store.registerLink(g, b, Date.now());
		const pick = async (label: string, text: string, n: number) => {
			await postWebhook(groupMention(g, a, text, `rt-y${n}`));
			await runAlarm(`g:${g}`);
			await postWebhook(postback({ type: "group", groupId: g, userId: a }, buttonFor(net.replies().at(-1)?.messages[0], label), `rt-y${n}p`));
			await runAlarm(`g:${g}`);
			vi.setSystemTime(Date.now() + 1_000);
			return refOf(net.wakes().at(-1)?.request_id);
		};

		await chat(`g:${g}`).deliverAnswer(await pick("BのGrok Bot", "Bに質問", 1), b, { text: "Bの答え", buttons: [] });
		await chat(`g:${g}`).deliverAnswer(await pick("AのGrok Bot", "Aに質問", 2), a, { text: "Aの答え", buttons: [] });
		vi.setSystemTime(Date.now() + 1_000);
		await pick("AのGrok Bot", "Aにもう一度", 3);
		const prompt = net.wakes().at(-1)?.prompt;
		expect(prompt).toContain("> 依頼: 「Aに質問」\n> 回答: 「Aの答え」");
		expect(prompt).not.toContain("Bの答え");

		expect(await exchangeRows(`g:${g}`)).toBe(2);
		await postWebhook(memberLeft(g, a));
		await runAlarm(`g:${g}`);
		expect(await exchangeRows(`g:${g}`)).toBe(0);
	});
});

describe("ChatDO housekeeping", () => {
	it("deletes everything, the job's D1 index included, once the job's 24h ttl passes", async () => {
		const net = fakeNetwork();
		const a = userId(0xe1);
		await linkedUser(a, "A");
		await postWebhook(dmText(a, "x", "rt-e1"));
		await runAlarm(`u:${a}`);
		const ref = refOf(net.wakes()[0]?.request_id);
		await chat(`u:${a}`).deliverAnswer(ref, a, ANSWER);
		for (const hours of [1, 23, 24, 25]) {
			vi.setSystemTime(base + hours * 60 * 60 * 1000 + 1_000);
			await runAlarm(`u:${a}`);
		}
		const left = await runInDurableObject(chat(`u:${a}`), async (_i, state) => ({
			tables: state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name != 'sqlite_sequence'").toArray(),
			alarm: await state.storage.getAlarm(),
		}));
		expect(left).toEqual({ tables: [], alarm: null });
		expect(await jobRefRows(ref)).toBe(0);
	});
});

describe("durable dispatch", () => {
	const jobTimers = (key: string) =>
		runInDurableObject(chat(key), (_i, state) => ({
			state: state.storage.sql.exec("SELECT body FROM jobs").toArray().map((row) => JSON.parse(String(row.body)).state.s),
			timers: state.storage.sql.exec("SELECT kind, at FROM timers WHERE job_id != '' ORDER BY kind").toArray(),
		}));

	it("re-runs a dispatch that died after its commit once the 90 s lease expires", async () => {
		const net = fakeNetwork();
		const a = userId(0xf1);
		await linkedUser(a, "たくや");
		vi.spyOn(D1Store.prototype, "getConnection").mockRejectedValueOnce(new Error("D1 unavailable"));
		await postWebhook(dmText(a, "落ちても続く？", "rt-f1"));
		await runAlarm(`u:${a}`);
		expect(net.wakes()).toHaveLength(0);
		expect((await jobTimers(`u:${a}`)).timers).toContainEqual({ kind: "dispatch", at: base + 90_000 });

		vi.setSystemTime(base + 90_000);
		await runAlarm(`u:${a}`);
		expect(net.wakes()).toHaveLength(1);
		const after = await jobTimers(`u:${a}`);
		expect(after.state).toEqual(["waiting"]);
		expect(after.timers.map((t) => t.kind)).not.toContain("dispatch");
	});

	it("a retry replaces the lease and the successful wake removes it", async () => {
		const net = fakeNetwork();
		const a = userId(0xf2);
		await linkedUser(a, "たくや");
		net.setGrokStatus(503);
		await postWebhook(dmText(a, "再試行", "rt-f2"));
		await runAlarm(`u:${a}`);
		expect((await jobTimers(`u:${a}`)).timers).toContainEqual({ kind: "dispatch", at: base + 5_000 });

		net.setGrokStatus(200);
		vi.setSystemTime(base + 5_000);
		await runAlarm(`u:${a}`);
		expect(net.wakeCalls()).toHaveLength(2);
		const after = await jobTimers(`u:${a}`);
		expect(after.state).toEqual(["waiting"]);
		expect(after.timers.map((t) => t.kind)).toEqual(["answerTimeout", "deadline", "ttl"]);
	});
});
