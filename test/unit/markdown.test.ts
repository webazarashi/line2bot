import { describe, expect, it } from "vitest";
import { isStructured, linksOf, parseMarkdown, plainText } from "../../src/domain/markdown.ts";

const structured = (text: string) => isStructured(parseMarkdown(text));
const plain = (text: string) => plainText(parseMarkdown(text));

describe("Markdown structure", () => {
	it("takes a heading, a bold line used as one, or a list of two or more as structure", () => {
		expect(structured("## 明日の天気\n晴れです")).toBe(true);
		expect(structured("**持ち物**\n傘とタオル")).toBe(true);
		expect(structured("候補です\n- 金曜\n- 土曜")).toBe(true);
		expect(structured("1. 駅前の店\n2. 川沿いの店")).toBe(true);
	});

	it("leaves a plain answer, bold inside a sentence, or a single item as plain text", () => {
		expect(structured("了解です。明日の10時に会議を入れておきます。")).toBe(false);
		expect(structured("**明日**は雨です")).toBe(false);
		expect(structured("- 了解です")).toBe(false);
		expect(structured("・金曜\n・土曜")).toBe(false);
	});
});

describe("plain text", () => {
	it("drops the marks of bold, italics, strike-through and code", () => {
		expect(plain("**明日**は`雨`です ~~たぶん~~")).toBe("明日は雨です たぶん");
		expect(plain("これは*重要*です")).toBe("これは重要です");
	});

	it("keeps asterisks that are not marks, and escaped ones", () => {
		expect(plain("5*3=15 と 2*4=8")).toBe("5*3=15 と 2*4=8");
		expect(plain("\\*そのまま\\*")).toBe("*そのまま*");
	});

	it("spells out a link so LINE can make it tappable", () => {
		expect(plain("[公式サイト](https://example.com/a) を見てください")).toBe("公式サイト https://example.com/a を見てください");
		expect(plain("[公式サイト](https://example.com/a)を見てください")).toBe("公式サイト https://example.com/a を見てください");
		expect(plain("https://example.com/a")).toBe("https://example.com/a");
	});

	it("writes headings in 【】, bullets as ・, keeps numbers, and indents nested items", () => {
		expect(plain("# 予定\n- 会議\n  - 資料\n1. 準備\n\n---\n以上")).toBe("【予定】\n・会議\n　・資料\n1. 準備\n\n以上");
	});

	it("keeps code as written and drops the fences", () => {
		expect(plain("```\nconst a = **b**;\n```")).toBe("const a = **b**;");
	});

	it("turns a table into rows of cells", () => {
		expect(plain("| 店 | 時間 |\n|---|---|\n| 駅前 | 18時 |")).toBe("店 / 時間\n駅前 / 18時");
	});
});

describe("links", () => {
	it("finds Markdown links and bare URLs once each, without the punctuation after them", () => {
		const doc = parseMarkdown("[店](https://example.com/a)と https://example.com/b. それと（https://example.com/c）\n- https://example.com/a\nhttps://example.com/dを見て");
		expect(linksOf(doc)).toEqual([
			{ label: "店", url: "https://example.com/a" },
			{ label: "https://example.com/b", url: "https://example.com/b" },
			{ label: "https://example.com/c", url: "https://example.com/c" },
			{ label: "https://example.com/d", url: "https://example.com/d" },
		]);
	});
});
