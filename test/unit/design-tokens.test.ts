import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const tokens = readFileSync(join(import.meta.dirname, "..", "..", "design", "tokens.css"), "utf8");

function value(token: string): string {
	const found = tokens.match(new RegExp(`--${token}:\\s*(#[0-9a-f]{6})`));
	if (!found) throw new Error(`design/tokens.css に --${token} の色が無い`);
	return found[1];
}

function luminance(color: string): number {
	const packed = Number.parseInt(color.slice(1), 16);
	const [r, g, b] = [(packed >> 16) & 255, (packed >> 8) & 255, packed & 255].map((part) => {
		const ratio = part / 255;
		return ratio <= 0.03928 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(ink: string, surface: string): number {
	const [brighter, darker] = [luminance(ink), luminance(surface)].sort((a, b) => b - a);
	return (brighter + 0.05) / (darker + 0.05);
}

const TEXT_ON_SURFACE = [
	["text", "bg"],
	["text", "bg-sub"],
	["text", "primary-pale"],
	["text-sub", "bg"],
	["text-sub", "bg-sub"],
	["on-primary", "primary"],
	["on-primary", "primary-hover"],
	["error", "bg"],
	["error", "bg-sub"],
	["ok", "bg"],
	["ok", "bg-sub"],
	["text", "warning-pale"],
] as const;

describe("LP とミニアプリのカラートークン", () => {
	for (const [ink, surface] of TEXT_ON_SURFACE) {
		it(`${ink} は ${surface} の上で WCAG AA（4.5:1）を満たす`, () => {
			expect(contrast(value(ink), value(surface))).toBeGreaterThanOrEqual(4.5);
		});
	}

	it("ダークテーマへの切り替えを持たない", () => {
		expect(tokens).not.toMatch(/prefers-color-scheme/);
	});
});
