// pnpm run fonts — rebuilds public/fonts/ from LINE Seed JP (SIL OFL 1.1, © LY Corporation).
//
// The pages used to load the font from Google Fonts: 63 files, about 1 MB, from another
// origin, before any text could settle. This keeps only the characters this site's pages
// and mini app use (scripts/fonts-charset.ts), one woff2 per weight, served from here.
// Run it after changing text; test/unit/fonts.test.ts fails while a character is missing.
//
// Needs uv (uvx runs fontTools). The source TTFs are fetched once, pinned to one commit of
// google/fonts, and cached in the system temp folder.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { siteCharacters } from "./fonts-charset.ts";

const COMMIT = "50f6edd14f3b6b4c4f56ae2ac86f4715554dd4d6";
const SOURCE = `https://raw.githubusercontent.com/google/fonts/${COMMIT}/ofl/lineseedjp`;
const FONTTOOLS = "fonttools==4.69.1";
const WEIGHTS = [
	[400, "Regular"],
	[700, "Bold"],
	[800, "ExtraBold"],
] as const;

const root = join(import.meta.dirname, "..");
const out = join(root, "public", "fonts");
const cache = join(tmpdir(), "line2bot-fonts", COMMIT);
mkdirSync(out, { recursive: true });
mkdirSync(cache, { recursive: true });

async function fetchOnce(name: string): Promise<string> {
	const path = join(cache, name);
	if (existsSync(path)) return path;
	const res = await fetch(`${SOURCE}/${name}`);
	if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
	writeFileSync(path, Buffer.from(await res.arrayBuffer()));
	return path;
}

const charset = join(out, "charset.txt");
const chars = siteCharacters(root);
writeFileSync(charset, `${chars.join("")}\n`);

for (const [weight, style] of WEIGHTS) {
	const ttf = await fetchOnce(`LINESeedJP-${style}.ttf`);
	execFileSync(
		"uvx",
		[
			"--with",
			"brotli",
			"--from",
			FONTTOOLS,
			"pyftsubset",
			ttf,
			`--text-file=${charset}`,
			"--flavor=woff2",
			"--layout-features+=tnum,palt",
			"--no-hinting",
			"--desubroutinize",
			`--output-file=${join(out, `line-seed-jp-${weight}.woff2`)}`,
		],
		{ stdio: "inherit" },
	);
}
writeFileSync(join(out, "OFL.txt"), await (await fetch(`${SOURCE}/OFL.txt`)).text());
console.log(`public/fonts: ${chars.length} characters, weights ${WEIGHTS.map(([w]) => w).join(", ")}`);
