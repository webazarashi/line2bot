import { describe, expect, it } from "vitest";
import {
	answerMessages,
	chooserMessage,
	failureMessage,
	type LineMessage,
	pendingMessage,
	speakerName,
	stillPendingMessage,
} from "../../src/domain/messages.ts";
import { decodePostback } from "../../src/domain/postback.ts";
import type { FailReason, Speaker } from "../../src/domain/types.ts";
import { botName, jobId, savedBotName } from "./fixtures.ts";

const grok: Speaker = { botName: botName("たくや"), agent: "grok" };
const muse: Speaker = { botName: botName("たくや"), agent: "muse" };
const BASE = "https://line2bot.com";
const APP = "https://miniapp.line.me/app";
const job = jobId("A");

const NOW = Date.UTC(2026, 11, 14, 3, 0);

function actions(message: LineMessage | undefined) {
	if (message?.type !== "flex") throw new Error("not a flex message");
	return (message.contents.footer?.contents ?? []).flatMap((b) => ("action" in b && b.action.type === "postback" ? [b.action] : []));
}

const altText = (message: LineMessage) => (message.type === "flex" ? message.altText : message.text);

describe("the name and icon a reply speaks with", () => {
	it("names the owner and the AI that took the request, without さん", () => {
		expect(speakerName(grok)).toBe("たくやのGrok Bot");
		expect(speakerName(muse)).toBe("たくやのMuse");
	});

	it("shows each AI's own icon", () => {
		const [fromGrok] = answerMessages({ job, answer: { text: "了解です", buttons: [] }, speaker: grok, baseUrl: BASE, quoteToken: "qt-1", now: NOW });
		expect(fromGrok).toEqual({
			type: "text",
			text: "了解です",
			quoteToken: "qt-1",
			sender: { name: "たくやのGrok Bot", iconUrl: "https://line2bot.com/icons/bot-grok.png" },
		});
		const [fromMuse] = answerMessages({ job, answer: { text: "了解です", buttons: [] }, speaker: muse, baseUrl: BASE, quoteToken: null, now: NOW });
		expect(fromMuse?.sender).toEqual({ name: "たくやのMuse", iconUrl: "https://line2bot.com/icons/bot-muse.png" });
	});

	it("speaks as the official account itself when no AI is known", () => {
		const [text] = answerMessages({ job, answer: { text: "x", buttons: [] }, speaker: null, baseUrl: BASE, quoteToken: null, now: NOW });
		expect(text?.sender).toBeUndefined();
	});

	it("fits the longest nickname an owner can choose now, with either AI", () => {
		const longest = botName("あ".repeat(11));
		expect(speakerName({ botName: longest, agent: "grok" })).toBe(`${"あ".repeat(11)}のGrok Bot`);
		expect(speakerName({ botName: longest, agent: "muse" })).toBe(`${"あ".repeat(11)}のMuse`);
	});

	it("shortens a 14-character nickname saved under the old limit, keeping the AI's name whole", () => {
		const old = savedBotName("あ".repeat(14));
		expect(speakerName({ botName: old, agent: "grok" })).toBe(`${"あ".repeat(10)}…のGrok Bot`);
		expect(speakerName({ botName: old, agent: "muse" })).toBe(`${"あ".repeat(14)}のMuse`);
	});

	it("never goes past LINE's 20 UTF-16 units, even for a nickname of emoji", () => {
		for (const name of [savedBotName("😀".repeat(14)), botName("😀".repeat(11)), savedBotName("あ".repeat(14))]) {
			for (const agent of ["muse", "grok"] as const) {
				const shown = speakerName({ botName: name, agent });
				expect(shown.length, shown).toBeLessThanOrEqual(20);
				expect(shown.endsWith(agent === "grok" ? "のGrok Bot" : "のMuse")).toBe(true);
			}
		}
	});
});

describe("messages", () => {
	it("turns agent buttons into a Flex bubble of postbacks that show the tap in the chat", () => {
		const answer = { text: "どれにする？", buttons: [{ label: "金曜", value: "fri" }, { label: "土曜", value: "sat" }] };
		const messages = answerMessages({ job, answer, speaker: grok, baseUrl: BASE, quoteToken: null, now: NOW });
		expect(messages).toHaveLength(2);
		const acts = actions(messages[1]);
		expect(acts.map((a) => [a.label, a.displayText, decodePostback(a.data)])).toEqual([
			["金曜", "金曜", { k: "btn", job, idx: 0 }],
			["土曜", "土曜", { k: "btn", job, idx: 1 }],
		]);
		expect(messages[1]?.sender?.name).toBe("たくやのGrok Bot");
	});

	it("tells a group at once to come back in a minute, with [結果を見る]", () => {
		const message = pendingMessage(job, "group", grok, BASE);
		expect(altText(message)).toBe("たくやのGrok Botが考えています。1分ほどしたら［結果を見る］を押してください。");
		expect(message.sender?.name).toBe("たくやのGrok Bot");
		expect(actions(message).map((a) => [a.label, decodePostback(a.data)])).toEqual([["結果を見る", { k: "pk", job }]]);
	});

	it("tells a 1:1 chat, already past the reply window, to press a little later", () => {
		expect(altText(pendingMessage(job, "dm", muse, BASE))).toBe("たくやのMuseが考えています。少ししたら［結果を見る］を押してください。");
	});

	it("answers [結果を見る] before the answer with another [結果を見る]", () => {
		const message = stillPendingMessage(job, grok, BASE);
		expect(altText(message)).toBe("まだ考えています。少ししてからもう一度押してください。");
		expect(actions(message).map((a) => [a.label, decodePostback(a.data)])).toEqual([["結果を見る", { k: "pk", job }]]);
	});

	it("asks whose AI should answer, each button named as its replies will be", () => {
		const message = chooserMessage(job, [
			{ botName: botName("A"), agent: "muse" },
			{ botName: savedBotName("あ".repeat(14)), agent: "grok" },
		]);
		expect(altText(message)).toBe("誰の AI で答える？");
		const acts = actions(message);
		expect(acts.map((a) => [a.label, decodePostback(a.data)])).toEqual([
			["AのMuse", { k: "sel", job, idx: 0 }],
			[`${"あ".repeat(10)}…のGrok Bot`, { k: "sel", job, idx: 1 }],
		]);
		for (const a of acts) expect(a.label.length).toBeLessThanOrEqual(20);
	});

	it("asks to try later when the agent is busy, and sends only the owner to the mini app when it cannot be woken", () => {
		expect(altText(failureMessage("agent_busy", grok, { baseUrl: BASE, appUrl: APP, toOwner: false }))).toBe("混み合っています。少し待ってから、もう一度呼んでください。");
		const unwakeable: FailReason[] = ["agent_key_invalid", "agent_paused"];
		for (const reason of unwakeable) {
			expect(altText(failureMessage(reason, grok, { baseUrl: BASE, appUrl: APP, toOwner: false }))).toBe("たくやのGrok Botは今は使えません。");
			expect(altText(failureMessage(reason, grok, { baseUrl: BASE, appUrl: APP, toOwner: true }))).toBe(`たくやのGrok Botは今は使えません。設定を確かめてください。\n${APP}`);
		}
	});

	it("names the owner, not the AI, when the owner has left the group", () => {
		expect(altText(failureMessage("owner_left", muse, { baseUrl: BASE, appUrl: APP, toOwner: false }))).toBe("たくやさんがこのグループにいないので、依頼を取り消しました。");
	});

	it("says the answer never arrived on no_answer, without blaming an approval nobody has to give", () => {
		const message = failureMessage("no_answer", grok, { baseUrl: BASE, appUrl: APP, toOwner: true });
		expect(altText(message)).toBe("回答が間に合いませんでした。もう一度呼んでください。");
	});
});
