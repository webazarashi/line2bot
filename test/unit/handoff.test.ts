import { describe, expect, it } from "vitest";
import {
	APPROVAL_CHOICE,
	CONNECTOR_NAME,
	GROK_ROUTINE_INSTRUCTION,
	grokAskFirstRule,
	grokPrompt,
	type Handoff,
	maskKey,
	musePrompt,
	readGrokHandback,
	readMuseHandback,
	SERVICE_NAME,
} from "../../app/handoff.ts";
import { APPROVAL_MODES, heldForApproval, SEND_TOOL } from "../../src/domain/approval.ts";

const handoff: Handoff = {
	mcpUrl: "https://line2bot.com/mcp",
	token: "l2c_abcdefghijklmnopqrstuvwxyz234567",
	approval: "others",
	relayAddress: "m-abcdefghijklmnop@line2bot.com",
};

const WEBHOOK = "https://api2.cursor.sh/automations/webhook/0b9c1d2e-3f40-4a51-b627-8c9d0e1f2a3b";
const KEY = "crsr_9f8e7d6c5b4a39281706";

describe("the Grok prompt", () => {
	it("carries the routine, the connector and the MCP bearer, so one copy covers the whole setup", () => {
		const prompt = grokPrompt(handoff);
		expect(prompt).toContain(GROK_ROUTINE_INSTRUCTION);
		expect(prompt).toContain(`名前: ${CONNECTOR_NAME}`);
		expect(prompt).toContain(`URL: ${handoff.mcpUrl}`);
		expect(prompt).toContain(`Bearer ${handoff.token}`);
		expect(prompt).toContain("Authorization");
		expect(prompt).toContain(`「${SERVICE_NAME}」`);
	});

	it("asks for the two lines it can read back, and for a fallback when the agent cannot read them", () => {
		const prompt = grokPrompt(handoff);
		expect(prompt).toContain("URL: ここに POST 先の URL");
		expect(prompt).toContain("KEY: ここに crsr_ で始まるキー");
		expect(prompt).toContain("Webhook 欄から");
		expect(prompt).toContain("できなかった設定があれば");
	});

	it("covers the five points the routine needs (design.md 10, R10)", () => {
		const points = GROK_ROUTINE_INSTRUCTION.split("\n").filter((line) => /^\d\. /.test(line));
		expect(points).toHaveLength(5);
		const [event, reply, privacy, scope, rules] = points;
		expect(event).toContain("<webhook_event>");
		expect(event).toContain("LINE から来た依頼");
		expect(reply).toContain(SEND_TOOL.owner);
		expect(reply).toContain(SEND_TOOL.other);
		expect(reply).toContain("request_id");
		expect(reply).toContain("チャットへの報告だけで終わらせない");
		expect(privacy).toContain("持ち主の個人情報");
		expect(scope).toContain("権限");
		expect(scope).toContain("グループ別の指示");
		expect(rules).toContain("Bot の設定やルールを変えない");
	});
});

describe("what the owner chose about confirmation", () => {
	it("tells both agents which choice it was, and keeps the privacy rule under every one", () => {
		for (const approval of APPROVAL_MODES) {
			for (const prompt of [musePrompt({ ...handoff, approval }), grokPrompt({ ...handoff, approval })]) {
				expect(prompt, approval).toContain(APPROVAL_CHOICE[approval].title);
				expect(prompt, approval).toContain("持ち主の個人情報");
			}
		}
	});

	it("asks Muse to hold the writes the choice calls for, and nothing more", () => {
		expect(musePrompt({ ...handoff, approval: "always" })).toContain("書き込みアクションの権限を「Ask」にしてください");
		// Muse's documented permissions are per connector, so the fallback has to be said.
		const others = musePrompt({ ...handoff, approval: "others" });
		expect(others).toContain("権限をツールごとに選べるか見てください");
		expect(others).toContain(`${SEND_TOOL.other} だけを「Ask」`);
		expect(others).toContain("ツールごとに選べないなら、書き込みアクションをすべて「Ask」");
		expect(musePrompt({ ...handoff, approval: "never" })).toContain("「Ask」にしないでください");
	});

	it("writes one Auto-review rule per send tool, and none when nothing is held", () => {
		expect(heldForApproval("always").map(grokAskFirstRule)).toEqual([
			`${CONNECTOR_NAME} の ${SEND_TOOL.owner} ツールを使って、私自身の依頼への返信を LINE に送るとき`,
			`${CONNECTOR_NAME} の ${SEND_TOOL.other} ツールを使って、ほかの人の依頼への返信を LINE に送るとき`,
		]);
		expect(heldForApproval("others").map(grokAskFirstRule)).toEqual([`${CONNECTOR_NAME} の ${SEND_TOOL.other} ツールを使って、ほかの人の依頼への返信を LINE に送るとき`]);
		expect(heldForApproval("never")).toEqual([]);
	});
});

describe("the Muse prompt", () => {
	it("carries the connector, the API key, the relay address and the Ask permission", () => {
		const prompt = musePrompt(handoff);
		expect(prompt).toContain(`名前: ${CONNECTOR_NAME}`);
		expect(prompt).toContain(`URL: ${handoff.mcpUrl}`);
		expect(prompt).toContain(`API キー: ${handoff.token}`);
		expect(prompt).toContain("「Ask」");
		expect(prompt).toContain(SEND_TOOL.other);
		expect(prompt).toContain(handoff.relayAddress ?? "no relay address");
		expect(prompt).toContain("6桁の認証コード");
	});

	it("asks for the one line it can read back", () => {
		expect(musePrompt(handoff)).toContain("MUSE_MAIL: ここにあなたのアドレス");
	});
});

describe("reading what the agent sent back", () => {
	it("takes the URL and the key out of the two requested lines", () => {
		expect(readGrokHandback(`ルーティンを作りました。\nURL: ${WEBHOOK}\nKEY: ${KEY}\n以上です。`)).toEqual({ url: WEBHOOK, key: KEY });
	});

	it("takes them out of free prose, in either order", () => {
		const prose = `キーは ${KEY} で、POST 先は ${WEBHOOK} です。`;
		expect(readGrokHandback(prose)).toEqual({ url: WEBHOOK, key: KEY });
	});

	it("takes them out of what the owner copied by hand, trailing punctuation and all", () => {
		expect(readGrokHandback(`${WEBHOOK}\n${KEY}`)).toEqual({ url: WEBHOOK, key: KEY });
		expect(readGrokHandback(`「${WEBHOOK}」と「${KEY}」`)).toEqual({ url: WEBHOOK, key: KEY });
	});

	it("reports each piece it could not find, rather than guessing", () => {
		expect(readGrokHandback(`URL: ${WEBHOOK}`)).toEqual({ url: WEBHOOK, key: null });
		expect(readGrokHandback(`KEY: ${KEY}`)).toEqual({ url: null, key: KEY });
		expect(readGrokHandback("ルーティンは作れませんでした。")).toEqual({ url: null, key: null });
		expect(readGrokHandback("")).toEqual({ url: null, key: null });
	});

	it("keeps the whole key, including a key that is only hex", () => {
		const hexKey = "crsr_0123456789abcdef0123456789abcdef";
		expect(readGrokHandback(`KEY: ${hexKey}`).key).toBe(hexKey);
	});

	it("does not mistake the MCP endpoint or the bearer for the routine's webhook", () => {
		const echoed = `URL: ${handoff.mcpUrl}\nBearer ${handoff.token}`;
		expect(readGrokHandback(echoed)).toEqual({ url: null, key: null });
	});

	it("finds nothing in the prompt it just handed out, so pasting the whole conversation back is safe", () => {
		expect(readGrokHandback(grokPrompt(handoff))).toEqual({ url: null, key: null });
		expect(readMuseHandback(musePrompt(handoff))).toEqual({ museAddress: null });
		expect(readMuseHandback(grokPrompt(handoff))).toEqual({ museAddress: null });
	});

	it("takes the Muse address and lowercases it", () => {
		expect(readMuseHandback("MUSE_MAIL: Hanako@Muse.ai")).toEqual({ museAddress: "hanako@muse.ai" });
		expect(readMuseHandback("私のアドレスは hanako.b+line@muse.ai です。")).toEqual({ museAddress: "hanako.b+line@muse.ai" });
	});

	it("ignores the relay address, which is not a Muse address", () => {
		expect(readMuseHandback(`送信元に ${handoff.relayAddress} を追加しました。`)).toEqual({ museAddress: null });
		expect(readMuseHandback("コネクタは追加できませんでした。")).toEqual({ museAddress: null });
	});
});

describe("maskKey", () => {
	it("shows enough to tell two keys apart without printing either in full", () => {
		expect(maskKey(KEY)).toBe("crsr_…1706");
		expect(maskKey(KEY)).not.toContain(KEY.slice(5, -4));
	});
});
