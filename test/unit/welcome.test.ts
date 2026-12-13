import { describe, expect, it } from "vitest";
import { welcomeMessage } from "../../src/domain/messages.ts";

const APP = "https://miniapp.line.me/0000000000-abcdefgh";
const BASE = "https://line2bot.test";

describe("welcome card", () => {
	const message = welcomeMessage(APP, BASE);
	if (message.type !== "flex" || !("hero" in message.contents)) throw new Error("not the welcome card");
	const card = message.contents;

	it("opens the mini app from its main button and the LP's how-to from the other", () => {
		expect(card.footer.contents.map((button) => [button.style, button.action.label, button.action.uri])).toEqual([
			["primary", "ミニアプリで設定する", APP],
			["link", "使い方を見る", `${BASE}/#how`],
		]);
	});

	it("shows the logo banner served by this deployment", () => {
		expect(card.hero.url).toBe(`${BASE}/brand/welcome.png`);
	});

	it("lists the three steps in order", () => {
		const steps = card.body.contents.flatMap((part) => (part.type === "box" ? part.contents : []));
		expect(steps.map((step) => step.contents[1].text)).toEqual([
			"ミニアプリで、あなたの AI とつなぐ",
			"このトークで話しかける",
			"グループに招待して「@bot」と呼ぶ",
		]);
	});

	it("says what it is in the text that notifications and the chat list show", () => {
		expect(message.altText).toBe("LINE Bot連携へようこそ。ミニアプリで、あなたの AI（Muse / Grok Bot）とつなぐと、ここで話せます。");
	});

	it("keeps white button text readable on its green", () => {
		const [r, g, b] = [0x0b, 0x85, 0x40].map((part) => {
			const ratio = part / 255;
			return ratio <= 0.03928 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4;
		});
		const green = 0.2126 * r + 0.7152 * g + 0.0722 * b;
		expect(card.footer.contents[0].color).toBe("#0B8540");
		expect((1 + 0.05) / (green + 0.05)).toBeGreaterThanOrEqual(4.5);
	});
});
