import { describe, expect, it } from "vitest";
import { FLEX_BUBBLE_BYTES_MAX } from "../../src/domain/flex.ts";
import { answerMessages, type LineMessage } from "../../src/domain/messages.ts";
import { decodePostback } from "../../src/domain/postback.ts";
import type { AgentAnswer, EventCard } from "../../src/domain/types.ts";
import { botName, jobId } from "./fixtures.ts";

const NOW = Date.UTC(2026, 11, 14, 3, 0);
const BASE = "https://line2bot.com";
const job = jobId("A");
/** 2026-12-19 19:00〜21:00 in Japan. */
const EVENING = { allDay: false, start: Date.UTC(2026, 11, 19, 10), end: Date.UTC(2026, 11, 19, 12) } as const;
const PARTY: EventCard = { type: "event", status: "created", title: "忘年会", when: EVENING, location: "渋谷の居酒屋", note: "会費5000円" };
const CHOICES = [
	{ label: "金曜", value: "fri" },
	{ label: "土曜", value: "sat" },
];

const send = (answer: Partial<AgentAnswer>, quoteToken: string | null = "qt-1") =>
	answerMessages({ job, answer: { text: "了解です", buttons: [], ...answer }, speaker: { botName: botName("たくや"), agent: "grok" }, baseUrl: BASE, quoteToken, now: NOW });

type Node = Record<string, unknown>;

function bubbleOf(message: LineMessage | undefined): Node {
	if (message?.type !== "flex") throw new Error(`not a flex message: ${JSON.stringify(message)}`);
	return message.contents as unknown as Node;
}

function walk(node: unknown, visit: (node: Node) => void): void {
	if (Array.isArray(node)) for (const child of node) walk(child, visit);
	else if (node && typeof node === "object") {
		visit(node as Node);
		for (const child of Object.values(node)) walk(child, visit);
	}
}

/** Every text the reader sees, spans joined, in order. */
function texts(node: unknown): string[] {
	const out: string[] = [];
	walk(node, (n) => {
		if (n.type !== "text") return;
		out.push(Array.isArray(n.contents) ? n.contents.map((span: Node) => span.text).join("") : String(n.text));
	});
	return out;
}

function textNodes(node: unknown): Node[] {
	const out: Node[] = [];
	walk(node, (n) => n.type === "text" && out.push(n));
	return out;
}

function buttons(message: LineMessage | undefined): { label: string; uri?: string; data?: string }[] {
	const footer = bubbleOf(message).footer as { contents: { action: { label: string; uri?: string; data?: string } }[] } | undefined;
	return (footer?.contents ?? []).map(({ action }) => ({ label: action.label, ...(action.uri && { uri: action.uri }), ...(action.data && { data: action.data }) }));
}

describe("the event card", () => {
	it("heads the card with what was done, for each of the four, and says it in the altText", () => {
		const cases = [
			["created", "予定を追加しました"],
			["updated", "予定を変更しました"],
			["canceled", "予定を取り消しました"],
			["invited", "招待を送りました"],
		] as const;
		for (const [status, label] of cases) {
			const messages = send({ card: { ...PARTY, status } });
			expect(messages, status).toHaveLength(1);
			const [message] = messages;
			expect(texts(bubbleOf(message).header)).toEqual(["✓", label]);
			expect(message?.type === "flex" && message.altText).toBe(`${label}：忘年会 12月19日（土）19:00〜21:00`);
			expect(message?.sender?.name).toBe("たくやのGrok Bot");
		}
	});

	it("shows the title large, then 日時・場所・メモ, then the agent's own words", () => {
		const body = bubbleOf(send({ card: PARTY, text: "当日の朝にリマインドします" })[0]).body;
		expect(texts(body)).toEqual(["忘年会", "日時", "12月19日（土）19:00〜21:00", "場所", "渋谷の居酒屋", "メモ", "会費5000円", "当日の朝にリマインドします"]);
		expect(textNodes(body)[0]).toMatchObject({ text: "忘年会", size: "xl", weight: "bold" });
	});

	it("leaves out the rows it was not given, and says 終日 for an all-day event", () => {
		const body = bubbleOf(send({ card: { type: "event", status: "created", title: "有給", when: { allDay: true, start: "2026-12-19" } } })[0]).body;
		expect(texts(body)).toEqual(["有給", "日時", "12月19日（土）終日", "了解です"]);
	});

	it("strikes through the title of a canceled event, and only then", () => {
		const title = (status: EventCard["status"]) => textNodes(bubbleOf(send({ card: { ...PARTY, status } })[0]).body)[0];
		expect(title("canceled")?.decoration).toBe("line-through");
		expect(title("created")?.decoration).toBeUndefined();
	});

	it("opens the calendar from the card when the agent gave a URL", () => {
		expect(buttons(send({ card: { ...PARTY, url: "https://calendar.google.com/event?eid=abc" } })[0])).toEqual([
			{ label: "カレンダーで開く", uri: "https://calendar.google.com/event?eid=abc" },
		]);
		expect(bubbleOf(send({ card: PARTY })[0]).footer).toBeUndefined();
	});

	it("puts the agent's buttons in the same card, after the calendar button", () => {
		const messages = send({ card: { ...PARTY, url: "https://calendar.google.com/x" }, buttons: CHOICES });
		expect(messages).toHaveLength(1);
		expect(buttons(messages[0]).map((b) => [b.label, b.data && decodePostback(b.data)])).toEqual([
			["カレンダーで開く", undefined],
			["金曜", { k: "btn", job, idx: 0 }],
			["土曜", { k: "btn", job, idx: 1 }],
		]);
	});

	it("sends the words as their own quoted text when they cannot go in the card, and keeps the card and its buttons", () => {
		const links = "[A](https://a.example) [B](https://b.example) [C](https://c.example) [D](https://d.example)";
		for (const text of [links, "あ".repeat(4500).replace(/(.{40})/g, "- $1\n")]) {
			const messages = send({ card: PARTY, text, buttons: CHOICES });
			expect(messages.map((m) => m.type)).toEqual(["text", "flex"]);
			expect(messages[0]?.type === "text" && messages[0].quoteToken).toBe("qt-1");
			expect(texts(bubbleOf(messages[1]).body)).not.toContain(text);
			expect(buttons(messages[1]).map((b) => b.label)).toEqual(["金曜", "土曜"]);
		}
	});
});

describe("Markdown answers", () => {
	const RECIPE = "## 明日の持ち物\n- **傘**（午後から雨）\n- 社員証\n\n詳しくは[天気予報](https://weather.example/tokyo)を見てください";

	it("become one wide card: a bold heading, ・ items with bold spans, and links as buttons before the choices", () => {
		const messages = send({ text: RECIPE, buttons: CHOICES });
		expect(messages).toHaveLength(1);
		const bubble = bubbleOf(messages[0]);
		expect(bubble.size).toBe("giga");
		expect(texts(bubble.body)).toEqual(["明日の持ち物", "・", "傘（午後から雨）", "・", "社員証", "詳しくは天気予報を見てください"]);
		const [heading, , umbrella] = textNodes(bubble.body);
		expect(heading).toMatchObject({ weight: "bold" });
		expect(umbrella?.contents).toEqual([
			{ type: "span", text: "傘", weight: "bold" },
			{ type: "span", text: "（午後から雨）" },
		]);
		expect(buttons(messages[0]).map((b) => b.uri ?? b.label)).toEqual(["https://weather.example/tokyo", "金曜", "土曜"]);
		expect(messages[0]?.type === "flex" && messages[0].altText).toBe("【明日の持ち物】\n・傘（午後から雨）\n・社員証\n\n詳しくは天気予報 https://weather.example/tokyo を見てください");
	});

	it("stay quoted text without their marks when they have no headings or lists", () => {
		expect(send({ text: "**明日**は`雨`です" })).toEqual([{ type: "text", text: "明日は雨です", quoteToken: "qt-1", sender: expect.anything() }]);
	});

	it("fall back to plain text when a link cannot be a button or the card would be too big", () => {
		const cases = {
			http: "## 店\n- [駅前](http://ekimae.example)\n- 川沿い",
			fourLinks: "## 店\n- https://a.example\n- https://b.example\n- https://c.example\n- https://d.example",
			tooBig: `## 長い答え\n${"- あいうえおかきくけこ\n".repeat(400)}`,
		};
		for (const [name, text] of Object.entries(cases)) {
			const messages = send({ text, buttons: CHOICES });
			expect(messages.map((m) => m.type), name).toEqual(["text", "flex"]);
			expect(messages[0]?.type === "text" && messages[0].text.startsWith("【"), name).toBe(true);
			expect(messages[0]?.type === "text" && messages[0].quoteToken, name).toBe("qt-1");
			expect(texts(bubbleOf(messages[1]).body), name).toEqual(["ボタンで選べます"]);
		}
	});
});

describe("every answer", () => {
	const shapes: Record<string, Partial<AgentAnswer>> = {
		plain: { text: "了解です", buttons: CHOICES },
		markdown: { text: "## 候補\n- 金曜\n- 土曜", buttons: CHOICES },
		event: { card: { ...PARTY, url: "https://calendar.example/x" }, text: "## メモ\n- 傘\n- 社員証", buttons: CHOICES },
		eventOverflow: { card: PARTY, text: "http://a.example を見て", buttons: CHOICES },
		longest: { text: `# 見出し\n${"- **太字**と[リンク](https://x.example)\n".repeat(200)}`.slice(0, 4500), buttons: CHOICES },
	};

	it("takes at most two of the reply's five messages, and every card fits LINE's 30 KB", () => {
		for (const [name, answer] of Object.entries(shapes)) {
			const messages = send(answer);
			expect(messages.length, name).toBeLessThanOrEqual(2);
			for (const message of messages) {
				if (message.type === "flex") expect(new TextEncoder().encode(JSON.stringify(message.contents)).length, name).toBeLessThanOrEqual(FLEX_BUBBLE_BYTES_MAX);
			}
		}
	});

	it("never sends a text or span LINE would refuse as empty", () => {
		for (const [name, answer] of Object.entries(shapes)) {
			walk(send(answer), (node) => {
				if (node.type === "text" && !Array.isArray(node.contents)) expect(String(node.text ?? ""), name).not.toBe("");
				if (node.type === "span") expect(String(node.text), name).not.toBe("");
			});
		}
	});
});
