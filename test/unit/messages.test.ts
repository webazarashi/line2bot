import { describe, expect, it } from "vitest";
import { answerMessages, chooserMessage, failureMessage, type LineMessage, pendingMessage } from "../../src/domain/messages.ts";
import { decodePostback } from "../../src/domain/postback.ts";
import type { FailReason } from "../../src/domain/types.ts";
import { botName, jobId } from "./fixtures.ts";

const owner = botName("たくや");
const BASE = "https://line2bot.com";
const APP = "https://miniapp.line.me/app";
const job = jobId("A");

const NOW = Date.UTC(2026, 11, 14, 3, 0);

function actions(message: LineMessage | undefined) {
	if (message?.type !== "flex") throw new Error("not a flex message");
	return (message.contents.footer?.contents ?? []).flatMap((b) => ("action" in b && b.action.type === "postback" ? [b.action] : []));
}

describe("messages", () => {
	it("signs answers as the owner's bot with the shared bot avatar and quotes the request", () => {
		const [text] = answerMessages({ job, answer: { text: "了解です", buttons: [] }, botName: owner, baseUrl: BASE, quoteToken: "qt-1", now: NOW });
		expect(text).toEqual({
			type: "text",
			text: "了解です",
			quoteToken: "qt-1",
			sender: { name: "たくやさんのbot", iconUrl: "https://line2bot.com/icons/bot.png" },
		});
	});

	it("keeps the sender name within LINE's 20 characters for the longest bot name", () => {
		const longest = botName("あ".repeat(14));
		const [text] = answerMessages({ job, answer: { text: "x", buttons: [] }, botName: longest, baseUrl: BASE, quoteToken: null, now: NOW });
		expect(text?.sender?.name.length).toBeLessThanOrEqual(20);
	});

	it("turns agent buttons into a Flex bubble of postbacks that show the tap in the chat", () => {
		const answer = { text: "どれにする？", buttons: [{ label: "金曜", value: "fri" }, { label: "土曜", value: "sat" }] };
		const messages = answerMessages({ job, answer, botName: owner, baseUrl: BASE, quoteToken: null, now: NOW });
		expect(messages).toHaveLength(2);
		const acts = actions(messages[1]);
		expect(acts.map((a) => [a.label, a.displayText, decodePostback(a.data)])).toEqual([
			["金曜", "金曜", { k: "btn", job, idx: 0 }],
			["土曜", "土曜", { k: "btn", job, idx: 1 }],
		]);
		expect(messages[1]?.sender?.name).toBe("たくやさんのbot");
	});

	it("offers [結果を見る] on the pending message", () => {
		const message = pendingMessage(job, owner, BASE);
		expect(message.type === "flex" && message.altText).toBe("たくやさんのbotが返信を準備しています。持ち主の確認を待っているかもしれません。");
		expect(actions(message).map((a) => [a.label, decodePostback(a.data)])).toEqual([["結果を見る", { k: "pk", job }]]);
	});

	it("lists each candidate's bot on the chooser", () => {
		const acts = actions(chooserMessage(job, [botName("A"), botName("B")]));
		expect(acts.map((a) => [a.label, decodePostback(a.data)])).toEqual([
			["Aさんのbot", { k: "sel", job, idx: 0 }],
			["Bさんのbot", { k: "sel", job, idx: 1 }],
		]);
	});

	it("asks to try later when the agent is busy, and sends only the owner to the mini app when it cannot be woken", () => {
		const textOf = (message: LineMessage) => (message.type === "text" ? message.text : "");
		expect(textOf(failureMessage("agent_busy", owner, { baseUrl: BASE, appUrl: APP, toOwner: false }))).toBe("混み合っています。少し待ってから、もう一度呼んでください。");
		const unwakeable: FailReason[] = ["agent_key_invalid", "agent_paused"];
		for (const reason of unwakeable) {
			expect(textOf(failureMessage(reason, owner, { baseUrl: BASE, appUrl: APP, toOwner: false }))).toBe("たくやさんのbotは今は使えません。");
			expect(textOf(failureMessage(reason, owner, { baseUrl: BASE, appUrl: APP, toOwner: true }))).toBe(`たくやさんのbotは今は使えません。設定を確かめてください。\n${APP}`);
		}
	});

	it("says the answer never arrived on no_answer, without blaming an approval nobody has to give", () => {
		const message = failureMessage("no_answer", owner, { baseUrl: BASE, appUrl: APP, toOwner: true });
		expect(message.type === "text" && message.text).toBe("回答が間に合いませんでした。もう一度呼んでください。");
	});
});
