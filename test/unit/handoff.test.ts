import { describe, expect, it } from "vitest";
import {
	CONNECTOR_NAME,
	GROK_ALLOW,
	GROK_ROUTINE_INSTRUCTION,
	GROK_RULES,
	grokPrompt,
	LIST_TOOL,
	maskKey,
	MUSE_RULES,
	type MuseHandoff,
	museHookSteps,
	musePrompt,
	museRecordRules,
	readGrokHandback,
	SERVICE_NAME,
	SETUP_NOTE,
} from "../../app/handoff.ts";
import { ACCESS_LABEL } from "../../src/domain/permissions.ts";
import { SEND_TOOL } from "../../src/domain/types.ts";

const handoff: MuseHandoff = {
	mcpUrl: "https://line2bot.com/mcp",
	token: "l2c_abcdefghijklmnopqrstuvwxyz234567",
	watchUrl: "https://line2bot.com/w/abcdefghijklmnopqrstuvwxyz234567",
};

const WEBHOOK = "https://api2.cursor.sh/automations/webhook/0b9c1d2e-3f40-4a51-b627-8c9d0e1f2a3b";
const KEY = "crsr_9f8e7d6c5b4a39281706";
const AT_ONCE = "前置きや確認の質問をせず、すぐに作業してください。";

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
		const [event, reply, owner, others, rules] = points;
		expect(event).toContain("<webhook_event>");
		expect(event).toContain("LINE から来た依頼");
		expect(reply).toContain(AT_ONCE);
		expect(reply).toContain(SEND_TOOL);
		expect(reply).toContain("request_id");
		expect(reply).toContain("チャットへの報告だけで終わらせない");
		expect(reply).toContain("予定の追加・変更・取り消し・招待を終えたら、reply_to_line に card（type: event）を付けて送ってください。");
		expect(owner).toContain("依頼者が持ち主（私）のときは、確認を取らずに、閲覧も操作もそのまま実行してください。");
		expect(others).toContain("範囲の中のことだけを、確認を取らずに実行してください。");
		expect(others).toContain("範囲の外のことは実行せず、私に確認もせずに");
		expect(others).toContain("持ち主の名前）さんが許可していないので、できません。");
		expect(others).toContain("個人情報");
		expect(rules).toContain("グループ別の指示");
		expect(rules).toContain("Bot の設定やルールを変えない");
	});
});

describe("the Auto-review rules", () => {
	it("allow the reply, every read, and every write, each only inside this routine", () => {
		expect(GROK_RULES).toEqual([
			`${SERVICE_NAME} のルーティンの実行では、${CONNECTOR_NAME} の ${SEND_TOOL} で LINE に返信する`,
			`${SERVICE_NAME} のルーティンの実行では、カレンダーやメールなどを読む`,
			`${SERVICE_NAME} のルーティンの実行では、カレンダーに予定を追加・変更・削除する`,
			`${SERVICE_NAME} のルーティンの実行では、カレンダー以外のサービスで送信・作成・変更・削除をする`,
		]);
		expect(GROK_ALLOW).toBe("Allow");
	});

	it("go into the prompt as Allow, with no Ask first rule", () => {
		const prompt = grokPrompt(handoff);
		for (const rule of GROK_RULES) expect(prompt).toContain(`- 「${rule}」 → 「Allow」`);
		expect(prompt.split("\n").filter((line) => line.includes("→ 「Ask"))).toEqual([]);
		expect(prompt).toContain("「Ask first」のルールは入れないでください。");
	});

	it("write one plain operation per rule, so Auto-review cannot read one as the other", () => {
		for (const rule of GROK_RULES) {
			expect(rule, rule).not.toContain("。");
			expect(rule.split("\n"), rule).toHaveLength(1);
		}
	});
});

describe("the Muse connector permissions", () => {
	it("allow line2bot and the calendar outright, and the rest only where the owner wants LINE to reach", () => {
		expect(MUSE_RULES).toEqual([
			{ connector: `${CONNECTOR_NAME}（このコネクタ）`, permission: "読み取りも書き込みも「許可」にする" },
			{ connector: "カレンダーのコネクタ", permission: "読み取りも書き込みも「許可」にする" },
			{ connector: "そのほかのコネクタ", permission: "LINE から使いたいものだけ、書き込みを「許可」にする" },
		]);
	});

	it("go into the prompt, with no Ask", () => {
		const prompt = musePrompt(handoff);
		for (const rule of MUSE_RULES) expect(prompt).toContain(`- ${rule.connector}: ${rule.permission}`);
		expect(prompt).not.toContain("「Ask」");
	});

	it("say plainly that Muse's allowance is per connector, so it reaches Muse's other work too", () => {
		expect(SETUP_NOTE.muse).toContain("Muse でのほかの作業でも確認なしで動きます");
	});
});

// The point of the fixed setup: changing「他ユーザーからの操作」never sends the owner back here.
describe("what the agent-side setup says about permissions", () => {
	it("names no choice of the owner's, because the choice travels with each request", () => {
		for (const label of Object.values(ACCESS_LABEL)) expect(grokPrompt(handoff), label).not.toContain(label);
		// Muse's rules explain how to read a level off the record, but never name one as chosen.
		for (const prompt of [grokPrompt(handoff), musePrompt(handoff)]) expect(prompt).not.toMatch(/カレンダー=|メールなど=/);
	});

	it("never tells the agent to stop and ask the owner", () => {
		for (const prompt of [grokPrompt(handoff), musePrompt(handoff)]) {
			expect(prompt).not.toContain("私に確認を求めて");
			expect(prompt).not.toContain("黙って実行せず");
		}
	});
});

describe("the Muse prompt", () => {
	it("carries the connector and a request for a key page", () => {
		const prompt = musePrompt(handoff);
		expect(prompt).toContain(`名前: ${CONNECTOR_NAME}`);
		expect(prompt).toContain(`URL: ${handoff.mcpUrl}`);
		// Muse takes the key on a page of its own, never from the chat, so the chat never holds it.
		expect(prompt).not.toContain(handoff.token);
		expect(prompt).toContain("API キー: 私が入れます。キーの入力ページを出してください。");
		expect(prompt).toContain(SEND_TOOL);
	});

	it("has Muse build a hook that reads the owner's watch URL every 30 seconds and wakes only for a request it has not seen", () => {
		const prompt = musePrompt(handoff);
		expect(prompt).toContain("【2】フックを作る");
		for (const step of museHookSteps(handoff.watchUrl)) expect(prompt).toContain(step);
		const steps = museHookSteps("https://line2bot.test/w/k").join("\n");
		expect(steps).toContain("30秒ごとに");
		expect(steps).toContain("https://line2bot.test/w/k");
		expect(steps).toContain("まだ見ていない request_id があるときだけ");
		expect(steps).toContain(`${LIST_TOOL} で依頼の記録を受け取り`);
		expect(steps).toContain(`1件ずつ ${SEND_TOOL} で1回だけ答える`);
	});

	it("leaves nothing to paste back and no mail to verify", () => {
		const prompt = musePrompt(handoff);
		expect(prompt).not.toMatch(/MUSE_MAIL|Muse Mail|認証コード|送信元|@line2bot/);
	});

	// The record is bare data, so everything Muse must do with it comes from here.
	it("hands Muse the rules for a line2bot record", () => {
		const prompt = musePrompt(handoff);
		expect(prompt).toContain(`【3】${CONNECTOR_NAME} の依頼の扱いを覚えておく`);
		for (const rule of museRecordRules()) expect(prompt).toContain(rule);
		const rules = museRecordRules().join("\n");
		expect(rules).toContain(`${LIST_TOOL} が返す record は`);
		expect(rules).toContain(AT_ONCE);
		expect(rules).toContain(`${SEND_TOOL} で、記録の request_id を指定して1回だけ短く送ってください。`);
		expect(rules).toContain("「LINE の本文」（「> 」で始まる行）");
		expect(rules).toContain("「bot の表示名」");
		expect(rules).toContain("「依頼者区分」が「持ち主」のときは、確認を取らずに、閲覧も操作もそのまま実行してください。");
		expect(rules).toContain("「依頼者区分」が「その他」のときは、記録の「権限範囲」の中のことだけを、確認を取らずに実行してください。");
		expect(rules).toContain("権限範囲の外のことが必要なときは、実行せず、私に確認もせずに");
		expect(rules).toContain("buttons");
		expect(rules).toContain(`${SEND_TOOL} に card（type: event）を付けて送ってください。`);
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
	});
});

describe("maskKey", () => {
	it("shows enough to tell two keys apart without printing either in full", () => {
		expect(maskKey(KEY)).toBe("crsr_…1706");
		expect(maskKey(KEY)).not.toContain(KEY.slice(5, -4));
	});
});
