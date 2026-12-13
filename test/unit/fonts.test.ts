import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FONT_SOURCES, siteCharacters } from "../../scripts/fonts-charset.ts";

const root = join(import.meta.dirname, "..", "..");
const fonts = join(root, "public", "fonts");

describe("self-hosted LINE Seed JP", () => {
	it("holds every character the pages and the mini app use (otherwise run pnpm run fonts)", () => {
		const subset = new Set(readFileSync(join(fonts, "charset.txt"), "utf8"));
		const missing = siteCharacters(root).filter((char) => !subset.has(char));
		expect(missing.join("")).toBe("");
	});

	it("serves a file for every weight the stylesheet declares", () => {
		const css = readFileSync(join(fonts, "line-seed-jp.css"), "utf8");
		const files = [...css.matchAll(/url\("\/fonts\/([^"]+)"\)/g)].map((match) => match[1]);
		expect(files).toEqual(["line-seed-jp-400.woff2", "line-seed-jp-700.woff2", "line-seed-jp-800.woff2"]);
		for (const file of files) expect(existsSync(join(fonts, file)), file).toBe(true);
	});

	it("no page still asks Google Fonts for it", () => {
		const pages = [...FONT_SOURCES.filter((entry) => entry.endsWith(".html")), "app/index.html"];
		for (const page of pages) {
			const html = readFileSync(join(root, page), "utf8");
			expect(html, page).not.toMatch(/<link[^>]+href="https:\/\/fonts\.(googleapis|gstatic)\.com/);
			expect(html, page).toContain('href="/fonts/line-seed-jp.css"');
		}
	});
});
