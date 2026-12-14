// The Markdown an agent writes, read into lines LINE can show. One parse feeds both
// renderings: the Flex card (flex.ts) and the plain text that LINE shows as is.

/** A stretch of one line. `url` marks a link: the card turns it into a button, plain text spells it out. */
export type Run = { text: string; bold: boolean; url?: string };

export type Block =
	| { kind: "heading"; runs: Run[] }
	| { kind: "line"; runs: Run[] }
	| { kind: "item"; marker: string; depth: number; runs: Run[] }
	| { kind: "rule" }
	| { kind: "gap" };

export type Doc = { blocks: Block[] };

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^\s{0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/;
/** A line that is bold and nothing else is how agents often write a heading. */
const BOLD_LINE = /^\s*\*\*([^*]+)\*\*\s*[:：]?\s*$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const BULLET = /^(\s*)[-*+]\s+(.*\S)\s*$/;
const NUMBERED = /^(\s*)(\d{1,3})[.)]\s+(.*\S)\s*$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TABLE_ROW = /^\s*\|(.*)\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const DEPTH_MAX = 3;

// One pass over a line, left to right. Order matters: a link before a bare URL, bold before italic.
const INLINE = new RegExp(
	[
		String.raw`\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)`, // 1-2 [label](url)
		String.raw`<(https?:\/\/[^\s>]+)>`, // 3 <url>
		String.raw`(https?:\/\/[!#-&(-;=?-~]+)`, // 4 bare url: printable ASCII but quotes and <>, so it stops at Japanese
		String.raw`\*\*(?=\S)(.+?)(?<=\S)\*\*`, // 5 **bold**
		String.raw`(?<![\w*])\*(?=[^\s*])([^*\n]+?)(?<=\S)\*(?![\w*])`, // 6 *italic*
		String.raw`~~(?=\S)(.+?)(?<=\S)~~`, // 7 ~~strike~~
		"`([^`\\n]+)`", // 8 `code`
		String.raw`\\([\\\x60*_{}\[\]()#+\-.!~|>])`, // 9 \escaped
	].join("|"),
	"g",
);
const URL_TAIL = /[.,!?:;)\]]+$/;

function push(runs: Run[], run: Run): void {
	const last = runs.at(-1);
	if (last && !last.url && !run.url && last.bold === run.bold) last.text += run.text;
	else if (run.text) runs.push(run);
}

function inline(text: string, bold = false): Run[] {
	const runs: Run[] = [];
	let at = 0;
	for (const m of text.matchAll(INLINE)) {
		push(runs, { text: text.slice(at, m.index), bold });
		at = m.index + m[0].length;
		if (m[1] !== undefined) push(runs, { text: m[1], bold, url: m[2] });
		else if (m[3] !== undefined) push(runs, { text: m[3], bold, url: m[3] });
		else if (m[4] !== undefined) {
			const url = m[4].replace(URL_TAIL, "");
			push(runs, { text: url, bold, url });
			push(runs, { text: m[4].slice(url.length), bold });
		} else if (m[5] !== undefined) for (const run of inline(m[5], true)) push(runs, run);
		else if (m[6] !== undefined || m[7] !== undefined) for (const run of inline(m[6] ?? m[7] ?? "", bold)) push(runs, run);
		else push(runs, { text: m[8] ?? m[9] ?? "", bold });
	}
	push(runs, { text: text.slice(at), bold });
	return runs;
}

function cells(row: string): string {
	return row
		.split("|")
		.map((cell) => cell.trim())
		.filter((cell) => cell !== "")
		.join(" / ");
}

export function parseMarkdown(text: string): Doc {
	const blocks: Block[] = [];
	let code = false;
	const add = (block: Block) => {
		const last = blocks.at(-1);
		if (block.kind === "gap" && (!last || last.kind === "gap")) return;
		blocks.push(block);
	};
	for (const line of text.split(/\r\n|\r|\n/)) {
		if (FENCE.test(line)) {
			code = !code;
			continue;
		}
		if (code) {
			add(line.trim() === "" ? { kind: "gap" } : { kind: "line", runs: [{ text: line, bold: false }] });
			continue;
		}
		if (line.trim() === "") {
			add({ kind: "gap" });
			continue;
		}
		const heading = HEADING.exec(line) ?? BOLD_LINE.exec(line);
		if (heading) {
			add({ kind: "heading", runs: inline(heading[1]).map((run) => ({ ...run, bold: true })) });
			continue;
		}
		if (RULE.test(line)) {
			add({ kind: "rule" });
			continue;
		}
		const bullet = BULLET.exec(line);
		const numbered = bullet ? null : NUMBERED.exec(line);
		if (bullet || numbered) {
			const [indent, marker, body] = bullet ? [bullet[1], "・", bullet[2]] : [numbered?.[1] ?? "", `${numbered?.[2]}.`, numbered?.[3] ?? ""];
			add({ kind: "item", marker, depth: Math.min(Math.floor(indent.replace(/\t/g, "  ").length / 2), DEPTH_MAX), runs: inline(body) });
			continue;
		}
		if (TABLE_RULE.test(line) && line.includes("|")) continue;
		const row = TABLE_ROW.exec(line);
		const quote = QUOTE.exec(line);
		add({ kind: "line", runs: inline(row ? cells(row[1]) : quote ? quote[1] : line) });
	}
	while (blocks.at(-1)?.kind === "gap") blocks.pop();
	return { blocks: blocks.filter((block) => block.kind === "gap" || block.kind === "rule" || block.runs.length > 0) };
}

/** A heading, or a list of two or more, is what makes an answer worth a card. Bold alone is not. */
export function isStructured(doc: Doc): boolean {
	const items = doc.blocks.filter((block) => block.kind === "item").length;
	return items >= 2 || doc.blocks.some((block) => block.kind === "heading");
}

/** Every link the answer holds, in order, each once. */
export function linksOf(doc: Doc): { label: string; url: string }[] {
	const seen = new Map<string, string>();
	for (const block of doc.blocks) {
		if (block.kind === "gap" || block.kind === "rule") continue;
		for (const run of block.runs) if (run.url && !seen.has(run.url)) seen.set(run.url, run.text);
	}
	return [...seen].map(([url, label]) => ({ url, label }));
}

/** A spelled-out link gets a space after it too, so LINE's linking stops at the URL's end. */
function runText(runs: Run[]): string {
	return runs
		.map((run, index) => {
			if (!run.url || run.text === run.url) return run.text;
			const next = runs[index + 1]?.text[0];
			return `${run.text} ${run.url}${next === undefined || /\s/.test(next) ? "" : " "}`;
		})
		.join("");
}

/** The answer without Markdown's marks. LINE links a URL in plain text, so links are spelled out. */
export function plainText(doc: Doc): string {
	const lines: string[] = [];
	for (const block of doc.blocks) {
		if (block.kind === "gap") lines.push("");
		else if (block.kind === "heading") lines.push(`【${runText(block.runs)}】`);
		else if (block.kind === "item") lines.push(`${"　".repeat(block.depth)}${block.marker === "・" ? "・" : `${block.marker} `}${runText(block.runs)}`);
		else if (block.kind === "line") lines.push(runText(block.runs));
	}
	return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
