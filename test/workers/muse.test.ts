import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type LineUserId, newJobRef, parseJobRef } from "../../src/domain/ids.ts";
import { RELAY_CODE_TTL_MS } from "../../src/api/contract.ts";
import { readRelayCode } from "../../src/email/relay-inbox.ts";
import worker from "../../src/index.ts";
import { chat, dmText, env, fakeNetwork, groupMention, postWebhook, runAlarm } from "./fakes.ts";
import { freshDb, groupId, user, userId } from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;
const MUSE = "hanako@muse.ai";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(Date.now() + 30 * DAY);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const relayOf = (id: LineUserId) => `m-${[...id.slice(-16)].map((c) => "abcdefghijklmnop"[Number.parseInt(c, 16)]).join("")}`;

async function museOwner(id: LineUserId, wake: "mail" | "poll"): Promise<void> {
	const store = await freshDb();
	await store.putUser(user(id, "はなこ", "muse"), Date.now());
	await store.setRelayLocal(id, relayOf(id));
	await store.putConnection(id, { kind: "muse", museAddress: MUSE, relayLocal: relayOf(id), wake }, Date.now());
}

function spySend() {
	const send = env.EMAIL.send;
	return vi.spyOn(env.EMAIL, "send").mockImplementation((message: EmailMessageBuilder) => send(message));
}

async function jobRunRefs(key: string): Promise<unknown[]> {
	return runInDurableObject(chat(key), (_i, state) => state.storage.sql.exec("SELECT body FROM jobs").toArray().map((row) => JSON.parse(String(row.body)).runRef));
}

async function jobStates(key: string): Promise<unknown[]> {
	return runInDurableObject(chat(key), (_i, state) => state.storage.sql.exec("SELECT body FROM jobs").toArray().map((row) => JSON.parse(String(row.body)).state));
}

describe("Muse wake", () => {
	it("mails the prompt to the owner's Muse and waits with the message id", async () => {
		fakeNetwork();
		const send = spySend();
		const a = userId(0xd1);
		await museOwner(a, "mail");
		await postWebhook(dmText(a, "明日の予定は？", "rt-d1"));
		await runAlarm(`u:${a}`);

		expect(send).toHaveBeenCalledTimes(1);
		const [mail] = send.mock.calls[0] ?? [];
		expect(mail).toMatchObject({ from: `${relayOf(a)}@line2bot.com`, to: MUSE, text: expect.stringContaining("依頼: 「明日の予定は？」") });
		expect(mail).not.toHaveProperty("replyTo");
		const runRef = (await send.mock.results[0]?.value)?.messageId;
		expect(await jobStates(`u:${a}`)).toEqual([{ s: "waiting", dispatchedAt: Date.now() }]);
		expect(await jobRunRefs(`u:${a}`)).toEqual([runRef]);
	});

	it("only marks the job waiting in poll mode", async () => {
		fakeNetwork();
		const send = spySend();
		const a = userId(0xd2);
		await museOwner(a, "poll");
		await postWebhook(dmText(a, "明日の予定は？", "rt-d2"));
		await runAlarm(`u:${a}`);

		expect(send).not.toHaveBeenCalled();
		expect(await jobStates(`u:${a}`)).toEqual([{ s: "waiting", dispatchedAt: Date.now() }]);
		expect(await jobRunRefs(`u:${a}`)).toEqual([null]);
	});
});

type SentMail = { subject: string; headers?: Record<string, string>; messageId: string };

async function sentMails(send: ReturnType<typeof spySend>): Promise<SentMail[]> {
	return Promise.all(
		send.mock.calls.map(async ([mail], i) => ({
			subject: "subject" in mail ? mail.subject : "",
			...("headers" in mail && mail.headers ? { headers: mail.headers } : {}),
			messageId: (await send.mock.results[i]?.value)?.messageId,
		})),
	);
}

const tagOf = (mail: SentMail | undefined) => /^\[line2bot:([a-z2-7]{8})\] /.exec(mail?.subject ?? "")?.[1];

describe("Muse mail threads", () => {
	it("keeps one thread per owner and chat under a subject with no request text, replying to the previous wake mail, and starts over after 24 h idle", async () => {
		fakeNetwork();
		const send = spySend();
		const a = userId(0xd7);
		const g = groupId(0xd7);
		await museOwner(a, "mail");
		const ask = async (event: object, key: string) => {
			await postWebhook(event);
			await runAlarm(key);
		};

		await ask(dmText(a, "明日の予定は？", "rt-t1"), `u:${a}`);
		await ask(dmText(a, "あさっては？", "rt-t2"), `u:${a}`);
		await ask(groupMention(g, a, "お店を探して", "rt-t3"), `g:${g}`);
		await chat(`u:${a}`).createTestJob(a);
		await ask(dmText(a, "その次は？", "rt-t4"), `u:${a}`);
		const [first, second, group, test, fourth] = await sentMails(send);

		expect(first?.subject).toMatch(/^\[line2bot:[a-z2-7]{8}\] LINE からの依頼$/);
		expect(first?.headers).toBeUndefined();
		expect(second).toMatchObject({ subject: first?.subject, headers: { "In-Reply-To": first?.messageId, References: first?.messageId } });
		expect(group?.subject).toMatch(/^\[line2bot:[a-z2-7]{8}\] LINE グループからの依頼$/);
		expect(group?.headers).toBeUndefined();
		expect(tagOf(group)).not.toBe(tagOf(first));
		expect(test?.headers).toBeUndefined();
		expect(test?.subject).toMatch(/^\[line2bot:[a-z2-7]{8}\] LINE からの依頼$/);
		expect(tagOf(test)).not.toBe(tagOf(first));
		expect(fourth).toMatchObject({ subject: first?.subject, headers: { "In-Reply-To": second?.messageId } });

		vi.setSystemTime(Date.now() + DAY);
		await ask(dmText(a, "来週は？", "rt-t5"), `u:${a}`);
		const fifth = (await sentMails(send))[5];
		expect(fifth?.subject).toMatch(/^\[line2bot:[a-z2-7]{8}\] LINE からの依頼$/);
		expect(fifth?.headers).toBeUndefined();
		expect(tagOf(fifth)).not.toBe(tagOf(first));
	});

	it("forgets the owner's thread and exchanges once LINE reports the owner gone before a wake, as a leave does", async () => {
		const net = fakeNetwork();
		const send = spySend();
		const a = userId(0xdb);
		const g = groupId(0xdb);
		await museOwner(a, "mail");
		const store = await freshDb();
		await store.registerLink(g, a, Date.now());
		const textOf = (i: number) => {
			const mail = send.mock.calls[i]?.[0];
			return mail && "text" in mail ? String(mail.text) : "";
		};

		await postWebhook(groupMention(g, a, "お店を探して", "rt-k1"));
		await runAlarm(`g:${g}`);
		const ref = parseJobRef(/request_id: "([^"]+)"/.exec(textOf(0))?.[1] ?? "");
		if (!ref) throw new Error("no request_id in the wake mail");
		await chat(`g:${g}`).deliverAnswer(ref, a, "owner", { text: "駅前の店です", buttons: [] });

		net.setAbsent(a);
		await postWebhook(groupMention(g, userId(0xdc), "Aさんに聞いて", "rt-k2"));
		await runAlarm(`g:${g}`);
		expect(send).toHaveBeenCalledTimes(1);

		fakeNetwork();
		await store.registerLink(g, a, Date.now());
		await postWebhook(groupMention(g, a, "来週は？", "rt-k3"));
		await runAlarm(`g:${g}`);
		const [first, rejoined] = await sentMails(send);
		expect(rejoined?.headers).toBeUndefined();
		expect(tagOf(rejoined)).not.toBe(tagOf(first));
		expect(textOf(1)).not.toContain("直近のやり取り");
	});

	it("starts a new thread once the owner's Muse address or the relay address changes", async () => {
		fakeNetwork();
		const send = spySend();
		const a = userId(0xd8);
		await museOwner(a, "mail");
		const store = await freshDb();
		const ask = async (text: string, token: string) => {
			await postWebhook(dmText(a, text, token));
			await runAlarm(`u:${a}`);
		};

		await ask("明日の予定は？", "rt-n1");
		await store.putConnection(a, { kind: "muse", museAddress: "hanako.new@muse.ai", relayLocal: relayOf(a), wake: "mail" }, Date.now());
		await ask("あさっては？", "rt-n2");
		await store.putConnection(a, { kind: "muse", museAddress: "hanako.new@muse.ai", relayLocal: "m-qrstuvwxyz234567", wake: "mail" }, Date.now());
		await ask("その次は？", "rt-n3");
		const [first, moved, relayed] = await sentMails(send);

		expect(moved?.headers).toBeUndefined();
		expect(tagOf(moved)).not.toBe(tagOf(first));
		expect(relayed?.headers).toBeUndefined();
		expect(tagOf(relayed)).not.toBe(tagOf(moved));
	});
});

const cfPass = (domain: string) => `Authentication-Results: mx.cloudflare.net; dkim=pass header.d=${domain}; dmarc=pass header.from=${domain}; spf=pass smtp.mailfrom=verify@${domain}`;
const CF_PASS = cfPass("muse.ai");
const CF_FAIL = "Authentication-Results: mx.cloudflare.net; dkim=fail; dmarc=fail header.from=muse.ai; spf=fail";
const VERIFY = "Museメール認証コードは******です";
const VERIFY_BODY = "認証コード\r\n482913\r\n15分間有効です";

type Mail = { to: string; from: string; subject: string; body: string; authResults?: string; contentType?: string };

async function sendMail({ to, from, subject, body, authResults = CF_PASS, contentType = "text/plain; charset=utf-8" }: Mail): Promise<string[]> {
	const raw = [authResults, `From: <${from}>`, `To: <${to}>`, `Subject: ${subject}`, "Message-ID: <r1@muse.ai>", `Content-Type: ${contentType}`, "Content-Transfer-Encoding: 8bit", "", body].join("\r\n");
	const bytes = new TextEncoder().encode(raw);
	const rejects: string[] = [];
	const message: ForwardableEmailMessage = {
		from,
		to,
		raw: new Blob([bytes]).stream(),
		rawSize: bytes.byteLength,
		headers: new Headers(),
		canBeForwarded: true,
		setReject: (reason: string) => {
			rejects.push(reason);
		},
		forward: async () => {
			throw new Error("unexpected forward");
		},
		reply: async () => {
			throw new Error("unexpected reply");
		},
	};
	await worker.email(message, env);
	return rejects;
}

async function storedMailRows(id: LineUserId): Promise<number> {
	const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM relay_inbox WHERE user_id = ?").bind(id).first();
	return Number(row?.n);
}

describe("Muse mail in", () => {
	it("keeps only the code from Muse's verification mail to the relay address, for 15 minutes, when DMARC passed", async () => {
		const a = userId(0xd6);
		await museOwner(a, "mail");
		const to = `${relayOf(a)}@line2bot.com`;

		expect(await sendMail({ to, from: "verify@muse.ai", subject: VERIFY, body: VERIFY_BODY, authResults: CF_FAIL })).toEqual([]);
		expect(await readRelayCode(env.DB, a, Date.now())).toBeNull();

		expect(await sendMail({ to, from: "verify@muse.ai", subject: VERIFY, body: VERIFY_BODY })).toEqual([]);
		expect(await readRelayCode(env.DB, a, Date.now())).toEqual({ code: "482913", receivedAt: Date.now() });
		expect(await readRelayCode(env.DB, a, Date.now() + RELAY_CODE_TTL_MS)).toBeNull();
	});

	it("takes the code while the owner is still mid-handoff, before any Muse connection is saved", async () => {
		const a = userId(0xdc);
		const store = await freshDb();
		await store.putUser(user(a, "はなこ", null), Date.now());
		await store.setRelayLocal(a, relayOf(a));

		expect(await sendMail({ to: `${relayOf(a)}@line2bot.com`, from: "verify@muse.ai", subject: VERIFY, body: VERIFY_BODY })).toEqual([]);
		expect(await readRelayCode(env.DB, a, Date.now())).toEqual({ code: "482913", receivedAt: Date.now() });
	});

	it("rejects a relay address nobody has claimed", async () => {
		await freshDb();
		expect(await sendMail({ to: "m-aaaaaaaaaaaaaaaa@line2bot.com", from: "verify@muse.ai", subject: VERIFY, body: VERIFY_BODY })).toEqual([]);
		expect(await storedMailRows(userId(0xdd))).toBe(0);
	});

	it("takes the code only from a listed Muse domain that DMARC aligned, under the exact masked subject", async () => {
		const a = userId(0xd9);
		await museOwner(a, "mail");
		const to = `${relayOf(a)}@line2bot.com`;
		const ignored: Mail[] = [
			{ to, from: "verify@evil.example", subject: VERIFY, body: VERIFY_BODY, authResults: cfPass("evil.example") },
			{ to, from: "verify@muse.ai", subject: VERIFY, body: VERIFY_BODY, authResults: cfPass("evil.example") },
			{ to, from: "verify@muse.ai", subject: "Museメール認証コードは482913です", body: VERIFY_BODY },
		];
		for (const mail of ignored) {
			expect(await sendMail(mail), `${mail.from} ${mail.subject}`).toEqual([]);
			expect(await readRelayCode(env.DB, a, Date.now()), `${mail.from} ${mail.subject}`).toBeNull();
		}

		expect(await sendMail({ to, from: "noreply@meta.com", subject: VERIFY, body: VERIFY_BODY, authResults: cfPass("meta.com") })).toEqual([]);
		expect(await readRelayCode(env.DB, a, Date.now())).toEqual({ code: "482913", receivedAt: Date.now() });
	});

	it("accepts Muse's mail reply to the relay address but never stores it or sends it to LINE", async () => {
		const net = fakeNetwork();
		const send = spySend();
		const a = userId(0xd3);
		await museOwner(a, "mail");
		await postWebhook(dmText(a, "いつ空いてる？", "rt-d3"));
		await runAlarm(`u:${a}`);
		const [wake] = send.mock.calls[0] ?? [];
		const to = `${relayOf(a)}@line2bot.com`;

		expect(await sendMail({ to, from: MUSE, subject: `Re: ${wake && "subject" in wake ? wake.subject : ""}`, body: "金曜19時でどうですか" })).toEqual([]);
		expect(await sendMail({ to, from: MUSE, subject: "Re: 大きな添付", body: "大".repeat(400_000) })).toEqual([]);
		expect(net.replies()).toHaveLength(0);
		expect(await storedMailRows(a)).toBe(0);
		expect(await jobStates(`u:${a}`)).toMatchObject([{ s: "waiting" }]);
	});

	it("accepts and drops mail nested deeper than the MIME parser allows", async () => {
		const a = userId(0xda);
		await museOwner(a, "mail");
		let part = `Content-Type: text/plain\r\n\r\n${VERIFY_BODY}`;
		for (let i = 300; i > 0; i--) part = `Content-Type: multipart/mixed; boundary="b${i}"\r\n\r\n--b${i}\r\n${part}\r\n--b${i}--`;
		const deep = { body: `--b0\r\n${part}\r\n--b0--`, contentType: 'multipart/mixed; boundary="b0"' };
		expect(await sendMail({ to: `${relayOf(a)}@line2bot.com`, from: "verify@muse.ai", subject: VERIFY, ...deep })).toEqual([]);
		expect(await storedMailRows(a)).toBe(0);
	});

	it("rejects mail to any address other than a relay address, including the old r+<ref> answer address", async () => {
		const a = userId(0xd4);
		await museOwner(a, "mail");
		for (const to of [`r+${newJobRef()}@line2bot.com`, "hello@line2bot.com", `${relayOf(a)}@example.com`]) {
			expect(await sendMail({ to, from: MUSE, subject: VERIFY, body: "" }), to).toEqual(["Unknown recipient"]);
		}
		expect(await storedMailRows(a)).toBe(0);
	});
});
