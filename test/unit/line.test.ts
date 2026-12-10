import { afterEach, describe, expect, it, vi } from "vitest";
import { createLineApi } from "../../src/line/api.ts";
import { chatKeyOf, parseWebhook } from "../../src/line/parse.ts";
import { shortTimeouts, untilAborted } from "../timeouts.ts";
import { A, B, G } from "./fixtures.ts";

const common = { webhookEventId: "01JEVENT0000000000000000AA", timestamp: 1_700_000_000_000, mode: "active", deliveryContext: { isRedelivery: false } };

function webhook(...events: unknown[]): string {
	return JSON.stringify({ destination: "Ubot", events });
}

function groupText(text: string, extra: Record<string, unknown>) {
	return {
		...common,
		type: "message",
		replyToken: "rt-1",
		source: { type: "group", groupId: G, userId: B },
		message: { type: "text", id: "5001", quoteToken: "qt-1", text, ...extra },
	};
}

describe("parseWebhook", () => {
	it("keeps a group text that mentions the bot, with the mention removed", () => {
		const [ev, ...rest] = parseWebhook(
			webhook(groupText("@bot お店も探して", { mention: { mentionees: [{ index: 0, length: 4, type: "user", userId: "Ubot", isSelf: true }] } })),
		) ?? [];
		expect(rest).toEqual([]);
		expect(ev).toEqual({
			id: common.webhookEventId,
			timestamp: common.timestamp,
			replyToken: "rt-1",
			t: "text",
			chat: { kind: "group", groupId: G },
			sender: B,
			messageId: "5001",
			quoteToken: "qt-1",
			text: "お店も探して",
			mentioned: true,
			quotedMessageId: null,
		});
		expect(ev && chatKeyOf(ev)).toBe(`g:${G}`);
	});

	it("keeps a group text that quotes a message, even without a mention", () => {
		const [ev] = parseWebhook(webhook(groupText("金曜は無理", { quotedMessageId: "4000" }))) ?? [];
		expect(ev).toMatchObject({ t: "text", mentioned: false, quotedMessageId: "4000" });
	});

	it("drops group texts that neither mention the bot nor quote, including @All", () => {
		const plain = groupText("こんにちは", {});
		const all = groupText("@All 集合", { mention: { mentionees: [{ index: 0, length: 4, type: "all" }] } });
		const other = groupText("@けんじ どう？", { mention: { mentionees: [{ index: 0, length: 4, type: "user", isSelf: false }] } });
		expect(parseWebhook(webhook(plain, all, other))).toEqual([]);
	});

	it("keeps every 1:1 text and maps lifecycle events to their chat", () => {
		const events = parseWebhook(
			webhook(
				{ ...common, type: "message", replyToken: "rt", source: { type: "user", userId: A }, message: { type: "text", id: "1", quoteToken: "q", text: "hi" } },
				{ ...common, type: "follow", replyToken: "rt", source: { type: "user", userId: A }, follow: { isUnblocked: false } },
				{ ...common, type: "unfollow", source: { type: "user", userId: A } },
				{ ...common, type: "join", replyToken: "rt", source: { type: "group", groupId: G } },
				{ ...common, type: "leave", source: { type: "group", groupId: G } },
				{ ...common, type: "memberLeft", source: { type: "group", groupId: G }, left: { members: [{ type: "user", userId: B }] } },
				{ ...common, type: "unsend", source: { type: "group", groupId: G, userId: B }, unsend: { messageId: "5001" } },
				{ ...common, type: "postback", replyToken: "rt", source: { type: "group", groupId: G }, postback: { data: "1|pk|x" } },
			),
		);
		expect(events?.map((e) => [e.t, chatKeyOf(e)])).toEqual([
			["text", `u:${A}`],
			["follow", `u:${A}`],
			["unfollow", `u:${A}`],
			["join", `g:${G}`],
			["leave", `g:${G}`],
			["memberLeft", `g:${G}`],
			["unsend", `g:${G}`],
			["postback", `g:${G}`],
		]);
		expect(events?.[5]).toMatchObject({ userIds: [B] });
		expect(events?.[7]).toMatchObject({ sender: null, data: "1|pk|x" });
	});

	it("skips unknown event types, non-text messages and rooms, and rejects a broken envelope", () => {
		expect(
			parseWebhook(
				webhook(
					{ ...common, type: "messageEdited", source: { type: "group", groupId: G } },
					{ ...common, type: "message", replyToken: "rt", source: { type: "user", userId: A }, message: { type: "sticker", id: "2" } },
					{ ...common, type: "message", replyToken: "rt", source: { type: "room", roomId: "R1" }, message: { type: "text", id: "3", text: "x" } },
				),
			),
		).toEqual([]);
		expect(parseWebhook("not json")).toBeNull();
		expect(parseWebhook('{"events": 1}')).toBeNull();
	});
});

describe("LineApi", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	const api = createLineApi({ channelToken: "tok", lineApiBase: "https://fake-line.test", lineLoginBase: "https://fake-login.test", miniappChannelId: "123" });

	it("reads group membership from 200 and 404 and leaves other statuses and network errors unknown", async () => {
		const cases: [number, boolean | null][] = [[200, true], [404, false], [429, null], [500, null]];
		for (const [status, expected] of cases) {
			vi.stubGlobal("fetch", async () => new Response("{}", { status }));
			expect(await api.memberExists(G, A)).toBe(expected);
		}
		vi.stubGlobal("fetch", async () => {
			throw new TypeError("Network connection lost.");
		});
		expect(await api.memberExists(G, A)).toBeNull();
	});

	it("gives up on a LINE call that never answers after at most 8 s", async () => {
		const limits = shortTimeouts();
		vi.stubGlobal("fetch", async (_input: string, init?: RequestInit) => untilAborted(init?.signal));
		await Promise.allSettled([api.loading(A, 60), api.memberExists(G, A), api.groupSummary(G), api.verifyIdToken("id")]);
		expect(limits).toHaveLength(4);
		for (const ms of limits) expect(ms).toBeLessThanOrEqual(8_000);
	});

	it("accepts an ID token only for the mini app channel", async () => {
		vi.stubGlobal("fetch", async () => Response.json({ sub: A, aud: "123", exp: 0 }));
		expect(await api.verifyIdToken("id")).toBe(A);
		vi.stubGlobal("fetch", async () => Response.json({ sub: A, aud: "999", exp: 0 }));
		expect(await api.verifyIdToken("id")).toBeNull();
	});
});
