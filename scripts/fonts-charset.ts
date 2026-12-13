import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The pages and mini-app sources set in LINE Seed JP. Their characters decide the subset. */
export const FONT_SOURCES = ["index.html", "public/terms/index.html", "public/privacy/index.html", "app"];

const SOURCE_EXTENSIONS = [".html", ".ts", ".tsx", ".css"];

/** Kept whatever the pages say, so a nickname or a new sentence in kana still renders. */
const ALWAYS: [number, number][] = [
	[0x20, 0x7e], // ASCII
	[0x3000, 0x301f], // 和文の約物
	[0x3041, 0x3096], // ひらがな
	[0x309b, 0x309e],
	[0x30a1, 0x30fe], // カタカナ
	[0xff01, 0xff5e], // 全角の英数と記号
];

function filesUnder(root: string, entry: string): string[] {
	const path = join(root, entry);
	if (!statSync(path).isDirectory()) return [path];
	return readdirSync(path, { recursive: true, encoding: "utf8" })
		.filter((name) => SOURCE_EXTENSIONS.some((ext) => name.endsWith(ext)))
		.map((name) => join(path, name));
}

/** Every character the subset must hold, in code point order. Comments count too: a few
 *  extra glyphs cost less than a missing one that falls back to another font mid-sentence. */
export function siteCharacters(root: string): string[] {
	const chars = new Set<string>();
	for (const [from, to] of ALWAYS) for (let code = from; code <= to; code++) chars.add(String.fromCodePoint(code));
	for (const file of FONT_SOURCES.flatMap((entry) => filesUnder(root, entry))) {
		for (const char of readFileSync(file, "utf8")) if ((char.codePointAt(0) ?? 0) >= 0x20) chars.add(char);
	}
	return [...chars].sort((a, b) => (a.codePointAt(0) ?? 0) - (b.codePointAt(0) ?? 0));
}
