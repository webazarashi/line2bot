import { describe, expect, it } from "vitest";
import { open, seal, signSession, verifySession } from "../../src/crypto/seal.ts";
import { fitBotName, newJobId, newJobRef, parseBotName, parseJobId, parseJobRef, parseSavedBotName } from "../../src/domain/ids.ts";
import { stripSelfMentions } from "../../src/domain/mention.ts";
import { GROUP_LINK_TTL_MS, groupExpiry, parseRetentionMode } from "../../src/domain/retention.ts";
import { verifySignature } from "../../src/line/signature.ts";
import { A, B } from "./fixtures.ts";

describe("bot name", () => {
	// 「のGrok Bot」is 9 characters, so 11 keeps the whole reply name inside LINE's 20.
	it("accepts 1 to 11 characters without LINE in any width or case", () => {
		expect(parseBotName("たくや")).toBe("たくや");
		expect(parseBotName("あ".repeat(11))).not.toBeNull();
		expect(parseBotName("あ".repeat(12))).toBeNull();
		expect(parseBotName("  ")).toBeNull();
		for (const bad of ["LINE", "myLine", "ＬＩＮＥ公式"]) expect(parseBotName(bad)).toBeNull();
	});

	it("rejects control, format, line separator and paragraph separator characters inside the name", () => {
		const cases = { Cc: ["\n", "\r", "\u0085"], Cf: ["\u200b", "\u202e"], Zl: ["\u2028"], Zp: ["\u2029"] };
		for (const [category, chars] of Object.entries(cases)) {
			for (const ch of chars) expect(parseBotName(`たく${ch}や`), `${category} ${JSON.stringify(ch)}`).toBeNull();
		}
	});
});

describe("a nickname saved under the old limit of 14", () => {
	it("still reads back, so the owner's records keep working", () => {
		expect(parseSavedBotName("あ".repeat(14))).toBe("あ".repeat(14));
		expect(parseSavedBotName("あ".repeat(15))).toBeNull();
		expect(parseSavedBotName("LINE")).toBeNull();
	});
});

describe("fitting a LINE display name into the nickname field", () => {
	it("keeps a name the rules already accept", () => {
		expect(fitBotName("たくや")).toBe("たくや");
		expect(fitBotName("  たくや  ")).toBe("たくや");
	});

	it("cuts a long name down to the limit", () => {
		expect(fitBotName("あ".repeat(30))).toBe("あ".repeat(11));
		expect(fitBotName(`${"あ".repeat(10)} まつざき`)).toBe("あ".repeat(10));
	});

	it("flattens the characters the rules bar, rather than handing back a name that cannot be saved", () => {
		for (const ch of ["\n", "\r", "\u0085", "​", "‮", " ", " "]) {
			expect(fitBotName(`たく${ch}や`), JSON.stringify(ch)).toBe("たく や");
		}
	});

	it("gives back nothing when no amount of trimming helps", () => {
		for (const hopeless of ["", "   ", "LINE", "ＬＩＮＥ公式", "team line support"]) {
			expect(fitBotName(hopeless), hopeless).toBe("");
		}
	});

	it("only ever returns a name the server will take, or nothing", () => {
		const samples = ["たくや", "あ".repeat(30), "LINE", "", "‮たくや", "Takuya Matsuzaki さん", "😀".repeat(20)];
		for (const sample of samples) {
			const fitted = fitBotName(sample);
			expect(fitted === "" || parseBotName(fitted) !== null, JSON.stringify(sample)).toBe(true);
		}
	});
});

describe("ids", () => {
	it("mints job ids and refs that their parsers accept", () => {
		const id = newJobId(Date.UTC(2026, 11, 9));
		expect(parseJobId(id)).toBe(id);
		const ref = newJobRef();
		expect(parseJobRef(ref)).toBe(ref);
		expect(newJobRef()).not.toBe(ref);
	});
});

describe("retention", () => {
	it("expires group links after 23h in strict mode and never in relaxed mode", () => {
		expect(groupExpiry(1000, "strict")).toBe(1000 + GROUP_LINK_TTL_MS);
		expect(GROUP_LINK_TTL_MS).toBe(23 * 3600 * 1000);
		expect(groupExpiry(1000, "relaxed")).toBeNull();
		expect(parseRetentionMode("loose")).toBeNull();
	});
});

describe("stripSelfMentions", () => {
	it("removes the bot mention by UTF-16 index and length, after emoji", () => {
		const text = "👍🏻 @bot お店も探して";
		const index = text.indexOf("@bot");
		expect(index).toBe(5);
		expect(stripSelfMentions(text, [{ index, length: 4, isSelf: true }])).toEqual({ mentioned: true, text: "👍🏻  お店も探して" });
	});

	it("keeps other people's mentions and treats @All as not addressed to the bot", () => {
		const text = "@All @けんじ 飲み会";
		expect(stripSelfMentions(text, [{ index: 0, length: 4, isSelf: false }, { index: 5, length: 4, isSelf: false }])).toEqual({
			mentioned: false,
			text,
		});
	});

	it("removes several bot mentions", () => {
		expect(stripSelfMentions("@bot a @bot b", [{ index: 0, length: 4, isSelf: true }, { index: 7, length: 4, isSelf: true }])).toEqual({
			mentioned: true,
			text: "a  b",
		});
	});
});

describe("webhook signature", () => {
	const secret = "channel-secret";
	const bytes = (s: string) => Uint8Array.from(new TextEncoder().encode(s));
	const body = bytes('{"destination":"U0","events":[]}');

	async function sign(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
		const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
		const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes));
		return btoa(String.fromCharCode(...mac));
	}

	it("accepts LINE's base64 HMAC-SHA256 of the raw body and rejects anything else", async () => {
		const signature = await sign(body);
		expect(await verifySignature(secret, body.buffer, signature)).toBe(true);
		expect(await verifySignature("other", body.buffer, signature)).toBe(false);
		expect(await verifySignature(secret, bytes('{"destination":"U0","events":[ ]}').buffer, signature)).toBe(false);
		expect(await verifySignature(secret, body.buffer, null)).toBe(false);
		expect(await verifySignature(secret, body.buffer, "%%%")).toBe(false);
	});
});

describe("seal", () => {
	it("opens only with the same key and user", async () => {
		const sealed = await seal("kek", A, '{"kind":"grok"}');
		expect(sealed).not.toContain("grok");
		expect(await open("kek", A, sealed)).toBe('{"kind":"grok"}');
		expect(await open("kek", B, sealed)).toBeNull();
		expect(await open("other", A, sealed)).toBeNull();
	});

	it("signs sessions that verify until they expire and fail when tampered", async () => {
		const token = await signSession("k", { sub: A, exp: 2000 });
		expect(await verifySession("k", token, 1000)).toEqual({ sub: A, exp: 2000 });
		expect(await verifySession("k", token, 2000)).toBeNull();
		expect(await verifySession("x", token, 1000)).toBeNull();
		const [payload, mac] = token.split(".");
		const forged = btoa(JSON.stringify({ sub: B, exp: 2000 })).replace(/=+$/, "");
		expect(await verifySession("k", `${forged}.${mac}`, 1000)).toBeNull();
		expect(payload).toBeDefined();
	});
});
