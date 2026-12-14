// The part of LINE's Flex Message schema line2bot sends, and the two answer cards built
// from it. https://developers.line.biz/ja/reference/messaging-api/#flex-message
import { EVENT_STATUS_LABEL, formatWhen } from "./card.ts";
import { type Block, type Doc, linksOf, type Run } from "./markdown.ts";
import type { EventCard } from "./types.ts";

export type PostbackAction = { type: "postback"; label: string; data: string; displayText?: string };
export type UriAction = { type: "uri"; label: string; uri: string };
type Spacing = "none" | "xs" | "sm" | "md" | "lg" | "xl" | "xxl";
type TextSize = "xs" | "sm" | "md" | "lg" | "xl";
type TextStyle = {
	size?: TextSize;
	weight?: "bold";
	color?: string;
	wrap?: true;
	flex?: number;
	margin?: Spacing;
	gravity?: "center";
	decoration?: "line-through";
	/** Follows the font size the reader set in LINE, as a plain text message does. */
	scaling?: true;
};
export type FlexSpan = { type: "span"; text: string; weight?: "bold" };
export type FlexText = TextStyle & ({ type: "text"; text: string } | { type: "text"; contents: FlexSpan[] });
export type FlexButton = { type: "button"; style: "secondary" | "link"; height: "sm"; color?: string; action: PostbackAction | UriAction };
export type FlexBox = {
	type: "box";
	layout: "vertical" | "horizontal" | "baseline";
	contents: FlexComponent[];
	spacing?: Spacing;
	margin?: Spacing;
	paddingStart?: string;
	paddingTop?: Spacing;
	paddingBottom?: Spacing;
	backgroundColor?: string;
};
export type FlexComponent = FlexBox | FlexText | FlexButton | { type: "separator"; margin?: Spacing };
export type FlexBubble = { type: "bubble"; size?: "giga"; header?: FlexBox; body: FlexBox; footer?: FlexBox };

/** LINE refuses a bubble whose JSON is over 30 KB. Counted in UTF-8 bytes, kept under 30,000. */
export const FLEX_BUBBLE_BYTES_MAX = 30_000;
/** Links an answer may turn into buttons; one more and the answer stays plain text, where LINE links every URL. */
export const LINK_BUTTONS_MAX = 3;
const BUTTON_LABEL_MAX = 20;
const URI_MAX = 1000;

// The site's tokens (design/tokens.css). LINE's green (--primary) is 2.3:1 on white, too
// faint for words, so it marks only the check; the words take --ok, 4.9:1 on --primary-pale.
const INK = "#111111";
const INK_SUB = "#5A5A5A";
const LINE_GREEN = "#06C755";
const GREEN_INK = "#0B7A39";
const GREEN_PALE = "#E6F8EE";

/** Cut to at most `max` UTF-16 units, the way LINE counts, without splitting a character. */
export function clipUnits(text: string, max: number): string {
	if (text.length <= max) return text;
	let out = "";
	for (const char of text) {
		if (out.length + char.length > max - 1) break;
		out += char;
	}
	return `${out}…`;
}

/** The URL as LINE wants it (percent-encoded), or null unless it is https. */
export function httpsUrl(raw: string): string | null {
	if (!/^https:\/\//i.test(raw.trim())) return null;
	try {
		const url = new URL(raw.trim());
		return url.protocol === "https:" && url.href.length <= URI_MAX ? url.href : null;
	} catch {
		return null;
	}
}

export function postbackButton(action: PostbackAction): FlexButton {
	return { type: "button", style: "secondary", height: "sm", action };
}

/** Links look like links, choices like buttons. */
export function uriButton(label: string, uri: string): FlexButton {
	return { type: "button", style: "link", height: "sm", color: GREEN_INK, action: { type: "uri", label: clipUnits(label, BUTTON_LABEL_MAX), uri } };
}

/** One button per link, or null when a link cannot be one (not https, or too many). */
export function linkButtons(doc: Doc): FlexButton[] | null {
	const links = linksOf(doc);
	if (links.length > LINK_BUTTONS_MAX) return null;
	const buttons: FlexButton[] = [];
	for (const link of links) {
		const href = httpsUrl(link.url);
		if (!href) return null;
		buttons.push(uriButton(link.label === link.url ? new URL(href).hostname : link.label, href));
	}
	return buttons;
}

export function withFooter(bubble: FlexBubble, buttons: FlexButton[]): FlexBubble {
	return buttons.length > 0 ? { ...bubble, footer: { type: "box", layout: "vertical", spacing: "sm", contents: buttons } } : bubble;
}

export function fitsBubble(bubble: FlexBubble): boolean {
	return new TextEncoder().encode(JSON.stringify(bubble)).length <= FLEX_BUBBLE_BYTES_MAX;
}

function textOf(runs: { text: string; bold: boolean }[], style: TextStyle): FlexText {
	const text = runs.map((run) => run.text).join("");
	if (runs.every((run) => run.bold === runs[0]?.bold)) return { type: "text", text, ...style, ...(runs[0]?.bold && { weight: "bold" }) };
	return { type: "text", contents: runs.map((run) => (run.bold ? { type: "span", text: run.text, weight: "bold" } : { type: "span", text: run.text })), ...style };
}

type Shown = Exclude<Block, { kind: "gap" }>;

/** Lines next to each other read as one paragraph; a blank line before a block shows as space. */
function units(blocks: Block[]): { block: Shown; spaced: boolean }[] {
	const out: { block: Shown; spaced: boolean }[] = [];
	let spaced = false;
	for (const block of blocks) {
		if (block.kind === "gap") {
			spaced = true;
			continue;
		}
		const last = out.at(-1);
		if (block.kind === "line" && last?.block.kind === "line" && !spaced) {
			// The break rides on the line before it, so no span is a bare "\n".
			const before = last.block.runs;
			const tail = before.at(-1);
			const runs: Run[] = tail ? [...before.slice(0, -1), { ...tail, text: `${tail.text}\n` }, ...block.runs] : block.runs;
			last.block = { kind: "line", runs };
		} else out.push({ block, spaced: spaced && out.length > 0 });
		spaced = false;
	}
	while (out[0]?.block.kind === "rule") out.shift();
	while (out.at(-1)?.block.kind === "rule") out.pop();
	return out;
}

/** The answer's text as card components. `sm` inside the event card, `md` as a card of its own. */
export function textComponents(blocks: Block[], size: "sm" | "md"): FlexComponent[] {
	const base = { size, color: INK, wrap: true, scaling: true } as const;
	return units(blocks).map(({ block, spaced }, index): FlexComponent => {
		const margin = index === 0 ? {} : spaced || block.kind === "heading" ? { margin: "xl" as const } : {};
		switch (block.kind) {
			case "rule":
				return { type: "separator", margin: "lg" };
			case "heading":
				return textOf(block.runs, { ...base, ...margin, size: size === "sm" ? "md" : "lg", weight: "bold" });
			case "line":
				return textOf(block.runs, { ...base, ...margin });
			case "item":
				return {
					type: "box",
					layout: "horizontal",
					spacing: "sm",
					...margin,
					...(block.depth > 0 && { paddingStart: `${block.depth * 16}px` }),
					contents: [
						{ type: "text", text: block.marker, size, color: INK, flex: 0, scaling: true },
						textOf(block.runs, { ...base, flex: 1 }),
					],
				};
		}
	});
}

/** A text answer with headings or lists, as one wide card. */
export function textBubble(blocks: Block[], buttons: FlexButton[]): FlexBubble {
	return withFooter({ type: "bubble", size: "giga", body: { type: "box", layout: "vertical", spacing: "sm", contents: textComponents(blocks, "md") } }, buttons);
}

function row(label: string, value: string): FlexBox {
	return {
		type: "box",
		layout: "baseline",
		spacing: "lg",
		contents: [
			{ type: "text", text: label, size: "sm", color: INK_SUB, flex: 0, scaling: true },
			{ type: "text", text: value, size: "sm", color: INK, wrap: true, flex: 1, scaling: true },
		],
	};
}

/**
 * The event card, top to bottom: what was done (a check and 「予定を追加しました」 on pale
 * green), the title, the 日時・場所・メモ rows, then the agent's own words under a rule.
 * A canceled event keeps its title, struck through.
 */
export function eventBubble(card: EventCard, now: number, comment: FlexComponent[], buttons: FlexButton[]): FlexBubble {
	const rows = [row("日時", formatWhen(card.when, now))];
	if (card.location) rows.push(row("場所", card.location));
	if (card.note) rows.push(row("メモ", card.note));
	const bubble: FlexBubble = {
		type: "bubble",
		header: {
			type: "box",
			layout: "horizontal",
			spacing: "sm",
			paddingTop: "lg",
			paddingBottom: "lg",
			backgroundColor: GREEN_PALE,
			contents: [
				{ type: "text", text: "✓", size: "sm", weight: "bold", color: LINE_GREEN, flex: 0, gravity: "center", scaling: true },
				{ type: "text", text: EVENT_STATUS_LABEL[card.status], size: "sm", weight: "bold", color: GREEN_INK, flex: 1, gravity: "center", wrap: true, scaling: true },
			],
		},
		body: {
			type: "box",
			layout: "vertical",
			spacing: "md",
			contents: [
				{ type: "text", text: card.title, size: "xl", weight: "bold", color: INK, wrap: true, scaling: true, ...(card.status === "canceled" && { decoration: "line-through" }) },
				{ type: "box", layout: "vertical", spacing: "sm", margin: "lg", contents: rows },
				...(comment.length > 0 ? [{ type: "separator", margin: "lg" } as const, { type: "box", layout: "vertical", spacing: "sm", margin: "lg", contents: comment } as const] : []),
			],
		},
	};
	return withFooter(bubble, buttons);
}
