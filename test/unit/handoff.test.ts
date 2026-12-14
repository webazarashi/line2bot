import { describe, expect, it } from "vitest";
import {
	CONNECTOR_NAME,
	GROK_REQUESTER_NOTE,
	GROK_ROUTINE_INSTRUCTION,
	grokPrompt,
	grokRules,
	type Handoff,
	maskKey,
	MUSE_REQUESTER_NOTE,
	museMailRules,
	musePrompt,
	museRules,
	permissionLine,
	readGrokHandback,
	readMuseHandback,
	SERVICE_NAME,
} from "../../app/handoff.ts";
import type { Permissions } from "../../src/domain/permissions.ts";
import { SEND_TOOL } from "../../src/domain/types.ts";

const BOT_NAME = "たくや";
/** How every Ask rule opens: the permissions only ever hold a request from someone else. */
const OF_OTHERS = `LINE の依頼者が持ち主（${BOT_NAME}さん）以外のときに、`;

const handoff: Handoff = {
	mcpUrl: "https://line2bot.com/mcp",
	token: "l2c_abcdefghijklmnopqrstuvwxyz234567",
	permissions: { calendar: "read", actions: "read" },
	botName: BOT_NAME,
	relayAddress: "m-abcdefghijklmnop@line2bot.com",
};

const ALL_PERMISSIONS: Permissions[] = [
	{ calendar: "read", actions: "none" },
	{ calendar: "read", actions: "read" },
	{ calendar: "read", actions: "readwrite" },
	{ calendar: "readwrite", actions: "none" },
	{ calendar: "readwrite", actions: "read" },
	{ calendar: "readwrite", actions: "readwrite" },
];

const asked = (permissions: Permissions) => grokRules(permissions, BOT_NAME).filter((rule) => rule.decision === "ask");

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
		expect(reply).toContain(SEND_TOOL);
		expect(reply).toContain("request_id");
		expect(reply).toContain("チャットへの報告だけで終わらせない");
		expect(privacy).toContain("持ち主の個人情報");
		expect(scope).toContain("権限");
		expect(scope).toContain("グループ別の指示");
		expect(rules).toContain("Bot の設定やルールを変えない");
	});
});

describe("the Auto-review rules built from the permissions", () => {
	it("always lets the reply tool and every read through, whatever the owner allowed", () => {
		for (const permissions of ALL_PERMISSIONS) {
			const allowed = grokRules(permissions, BOT_NAME).filter((rule) => rule.decision === "allow");
			expect(allowed.map((rule) => rule.action), JSON.stringify(permissions)).toEqual([
				`${CONNECTOR_NAME} の ${SEND_TOOL} で LINE に返信する`,
				"カレンダーやメールなどを読むだけの操作をする",
			]);
		}
	});

	it("asks first for exactly the writes the owner did not allow", () => {
		expect(asked({ calendar: "read", actions: "read" }).map((rule) => rule.action)).toEqual([
			`${OF_OTHERS}カレンダーに予定を追加・変更・削除する`,
			`${OF_OTHERS}カレンダー以外のサービスで送信・作成・変更・削除をする（${CONNECTOR_NAME} の ${SEND_TOOL} は除く）`,
		]);
		expect(asked({ calendar: "readwrite", actions: "read" }).map((rule) => rule.action)).toEqual([
			`${OF_OTHERS}カレンダー以外のサービスで送信・作成・変更・削除をする（${CONNECTOR_NAME} の ${SEND_TOOL} は除く）`,
		]);
		expect(asked({ calendar: "read", actions: "readwrite" }).map((rule) => rule.action)).toEqual([`${OF_OTHERS}カレンダーに予定を追加・変更・削除する`]);
		expect(asked({ calendar: "readwrite", actions: "readwrite" })).toEqual([]);
		// "操作禁止" still only asks: the prompt is what tells the agent to stay away.
		expect(asked({ calendar: "readwrite", actions: "none" }).map((rule) => rule.action)).toEqual([
			`${OF_OTHERS}カレンダー以外のサービスで送信・作成・変更・削除をする（${CONNECTOR_NAME} の ${SEND_TOOL} は除く）`,
		]);
	});

	// The whole point of the new permissions: the owner's own request is never held.
	it("holds only what somebody other than the owner asked for, and names the owner so", () => {
		for (const permissions of ALL_PERMISSIONS) {
			for (const rule of asked(permissions)) {
				expect(rule.action, rule.action).toContain("LINE の依頼者が");
				expect(rule.action, rule.action).toContain(`持ち主（${BOT_NAME}さん）以外のとき`);
			}
		}
	});

	it("falls back to a bare 持ち主 when there is no nickname to name yet", () => {
		const rules = grokRules({ calendar: "read", actions: "read" }, null).filter((rule) => rule.decision === "ask");
		expect(rules).not.toHaveLength(0);
		for (const rule of rules) {
			expect(rule.action, rule.action).toContain("LINE の依頼者が持ち主以外のとき");
			expect(rule.action, rule.action).not.toContain("持ち主（");
		}
	});

	it("writes one plain operation per rule, so Auto-review cannot read one as the other", () => {
		for (const rule of grokRules({ calendar: "read", actions: "read" }, BOT_NAME)) {
			expect(rule.action, rule.action).not.toContain("。");
			expect(rule.action.split("\n"), rule.action).toHaveLength(1);
		}
	});
});

describe("the Muse connector permissions built from the permissions", () => {
	it("allows line2bot's own writes, and holds the writes the owner did not allow", () => {
		expect(museRules({ calendar: "read", actions: "read" })).toEqual([
			{ connector: `${CONNECTOR_NAME}（このコネクタ）`, permission: "読み取りも書き込みも「許可」にする" },
			{ connector: "カレンダーのコネクタ", permission: "読み取りは「許可」、書き込みは「Ask」にする" },
			{ connector: "そのほかのコネクタ", permission: "読み取りは「許可」、書き込みは「Ask」にする" },
		]);
		expect(museRules({ calendar: "readwrite", actions: "readwrite" }).every((rule) => rule.permission === "読み取りも書き込みも「許可」にする")).toBe(true);
	});

	it("never asks for line2bot's own writes, whatever the owner allowed", () => {
		for (const permissions of ALL_PERMISSIONS) {
			const own = museRules(permissions)[0];
			expect(own?.connector, JSON.stringify(permissions)).toContain(CONNECTOR_NAME);
			expect(own?.permission, JSON.stringify(permissions)).toBe("読み取りも書き込みも「許可」にする");
		}
	});
});

describe("what both prompts say about the permissions", () => {
	it("names the owner's choice and carries the agent's own rules, under every permission", () => {
		for (const permissions of ALL_PERMISSIONS) {
			const label = JSON.stringify(permissions);
			const grok = grokPrompt({ ...handoff, permissions });
			expect(grok, label).toContain(permissionLine(permissions));
			expect(grok, label).toContain("持ち主の個人情報");
			for (const rule of grokRules(permissions, handoff.botName)) expect(grok, label).toContain(rule.action);

			const muse = musePrompt({ ...handoff, permissions });
			expect(muse, label).toContain(permissionLine(permissions));
			for (const rule of museRules(permissions)) expect(muse, label).toContain(rule.permission);
		}
	});

	it("says the permissions are about other people, and how each agent reads that", () => {
		const grok = grokPrompt(handoff);
		expect(grok).toContain("私以外の人が LINE から頼んだときの範囲");
		expect(grok).toContain(GROK_REQUESTER_NOTE);

		const muse = musePrompt(handoff);
		expect(muse).toContain("私以外の人が LINE から頼んだときの範囲");
		// Muse cannot read who asked, so it is the one place the owner pays for the limit.
		expect(muse).toContain(MUSE_REQUESTER_NOTE);
		expect(MUSE_REQUESTER_NOTE).toContain("あなた自身の依頼でも確認のダイアログが出ます");
	});

	it("names the permission categories the way the mini app's own labels do", () => {
		expect(permissionLine({ calendar: "read", actions: "none" })).toBe("カレンダー=閲覧のみ、メールなど=操作禁止");
		expect(permissionLine({ calendar: "readwrite", actions: "readwrite" })).toBe("カレンダー=操作を許可、メールなど=操作を許可");
	});

	it("tells both agents to stop and ask rather than act unasked", () => {
		for (const prompt of [grokPrompt(handoff), musePrompt(handoff)]) {
			expect(prompt).toContain("許可していない操作に当たるときは、黙って実行せず私に確認を求めてください。");
		}
	});
});

describe("the Muse prompt", () => {
	it("carries the connector, a request for a key page, the relay address and the connector permissions", () => {
		const prompt = musePrompt(handoff);
		expect(prompt).toContain(`名前: ${CONNECTOR_NAME}`);
		expect(prompt).toContain(`URL: ${handoff.mcpUrl}`);
		// Muse takes the key on a page of its own, never from the chat, so the chat never holds it.
		expect(prompt).not.toContain(handoff.token);
		expect(prompt).toContain("API キー: 私が入れます。キーの入力ページを出してください。");
		expect(prompt).toContain("「Ask」");
		expect(prompt).toContain(SEND_TOOL);
		expect(prompt).toContain(handoff.relayAddress ?? "no relay address");
		expect(prompt).toContain("6桁の認証コード");
	});

	it("asks for the one line it can read back", () => {
		expect(musePrompt(handoff)).toContain("MUSE_MAIL: ここにあなたのアドレス");
	});

	// The wake mail is a bare record, so everything Muse must do with it comes from here.
	it("hands Muse the rules for a line2bot mail, naming the relay address it comes from", () => {
		const prompt = musePrompt(handoff);
		expect(prompt).toContain(`【4】${CONNECTOR_NAME} からのメールの扱いを覚えておく`);
		for (const rule of museMailRules(handoff.relayAddress ?? "")) expect(prompt).toContain(rule);
		const rules = museMailRules("m-test@example.com").join("\n");
		expect(rules).toContain("送信元が m-test@example.com で、件名が「[line2bot:」で始まるメール");
		expect(rules).toContain(`${SEND_TOOL} で、メールの request_id を指定して1回だけ`);
		expect(rules).toContain("「bot の表示名」");
		expect(rules).toContain("「権限範囲」");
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
