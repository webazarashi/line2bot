import { describe, expect, it } from "vitest";
import type { AgentRequest, AgentThread } from "../../src/agents/adapter.ts";
import { museAdapter, parseMuseConnection } from "../../src/agents/muse.ts";
import { newJobRef } from "../../src/domain/ids.ts";
import type { ConnectionByKind } from "../../src/domain/types.ts";

function mailer(fail?: unknown) {
	const sent: (EmailMessage | EmailMessageBuilder)[] = [];
	const email: SendEmail = {
		send: async (message: EmailMessage | EmailMessageBuilder) => {
			sent.push(message);
			if (fail !== undefined) throw fail;
			return { messageId: "<m1@line2bot.com>" };
		},
	};
	return { sent, adapter: museAdapter({ email, mailDomain: "line2bot.com" }) };
}

const coded = (code: string) => Object.assign(new Error(code), { code });

const conn: ConnectionByKind["muse"] = { kind: "muse", museAddress: "taro@muse.ai", relayLocal: "m-abcdefghijklmnop", wake: "mail" };

describe("muse connection", () => {
	it("needs the relay address the caller claimed, and lowercases the Muse address", () => {
		expect(parseMuseConnection({ kind: "muse", museAddress: "Taro@Muse.ai", wake: "poll" })).toMatchObject({ ok: false, error: { field: "relayLocal" } });
		expect(parseMuseConnection({ ...conn, museAddress: "Taro@Muse.ai" })).toEqual({ ok: true, value: conn });
	});

	it("rejects other domains and malformed relay locals", () => {
		expect(parseMuseConnection({ ...conn, museAddress: "taro@example.com" })).toMatchObject({ ok: false, error: { field: "museAddress" } });
		expect(parseMuseConnection({ ...conn, relayLocal: "taro" })).toMatchObject({ ok: false, error: { field: "relayLocal" } });
	});
});

const request = (prompt: string, thread: AgentThread | null = null, origin: AgentRequest["origin"] = "dm"): AgentRequest => ({ ref: newJobRef(), prompt, origin, thread });

describe("muse wake", () => {
	it("starts a thread with an opaque tag and a fixed label as the subject, from the relay address, with no Reply-To", async () => {
		const { sent, adapter } = mailer();
		const result = await adapter.wake(conn, request("依頼: 「明日は？」"));
		const [mail] = sent;
		expect(mail).toEqual({ from: "m-abcdefghijklmnop@line2bot.com", to: "taro@muse.ai", subject: expect.stringMatching(/^\[line2bot:[a-z2-7]{8}\] LINE からの依頼$/), text: "依頼: 「明日は？」" });
		const subject = mail && "subject" in mail ? mail.subject : "";
		const tagInSubject = /^\[[^:]+:([a-z2-7]{8})\]/.exec(subject)?.[1];
		expect(result).toEqual({
			ok: true,
			runRef: "<m1@line2bot.com>",
			thread: { threadTag: tagInSubject, lastMessageId: "<m1@line2bot.com>", from: "m-abcdefghijklmnop@line2bot.com", to: "taro@muse.ai" },
		});
	});

	it("labels a group's thread as a group request", async () => {
		const { sent, adapter } = mailer();
		await adapter.wake(conn, request("依頼: 「お店は？」", null, "group"));
		expect(sent[0]).toMatchObject({ subject: expect.stringMatching(/^\[line2bot:[a-z2-7]{8}\] LINE グループからの依頼$/) });
	});

	it("continues a thread with the same subject and the previous message as In-Reply-To and References", async () => {
		const { sent, adapter } = mailer();
		const thread: AgentThread = { threadTag: "abcd2345", lastMessageId: "<m0@line2bot.com>", from: "m-abcdefghijklmnop@line2bot.com", to: "taro@muse.ai" };
		const result = await adapter.wake(conn, request("依頼: 「次は？」", thread));
		expect(sent).toEqual([
			{
				from: "m-abcdefghijklmnop@line2bot.com",
				to: "taro@muse.ai",
				subject: "[line2bot:abcd2345] LINE からの依頼",
				text: "依頼: 「次は？」",
				headers: { "In-Reply-To": "<m0@line2bot.com>", References: "<m0@line2bot.com>" },
			},
		]);
		expect(result).toEqual({ ok: true, runRef: "<m1@line2bot.com>", thread: { ...thread, lastMessageId: "<m1@line2bot.com>" } });
	});

	it("waits for an answer as long as the job lives", () => {
		expect(mailer().adapter.answerTimeoutMs).toBe(24 * 60 * 60_000);
	});

	it("does nothing and keeps no thread in poll mode", async () => {
		const { sent, adapter } = mailer();
		expect(await adapter.wake({ ...conn, wake: "poll" }, request("x"))).toEqual({ ok: true, runRef: null, thread: null });
		expect(sent).toHaveLength(0);
	});

	it("retries transient Email Service errors, answers busy at the daily quota, and rejects the rest", async () => {
		const retry = { ok: false, retry: true };
		const busy = { ok: false, retry: false, reason: "agent_busy" };
		const rejected = { ok: false, retry: false, reason: "wake_rejected" };
		const cases: [unknown, object][] = [
			[coded("E_RATE_LIMIT_EXCEEDED"), retry],
			[coded("E_INTERNAL_SERVER_ERROR"), retry],
			[coded("E_EMAIL_SENDING_NOT_READY"), retry],
			[coded("E_DELIVERY_FAILED"), retry],
			[new Error("network"), retry],
			[coded("E_SENDER_DOMAIN_NOT_AVAILABLE"), rejected],
			[coded("E_RECIPIENT_SUPPRESSED"), rejected],
			[coded("E_DAILY_LIMIT_EXCEEDED"), busy],
			[coded("constructor"), rejected],
			[new TypeError("bad argument"), rejected],
		];
		for (const [error, expected] of cases) {
			expect(await mailer(error).adapter.wake(conn, request("x"))).toEqual(expected);
		}
	});
});
