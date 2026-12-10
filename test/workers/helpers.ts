import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { parseConfig } from "../../src/config.ts";
import {
	type BotName,
	type LineGroupId,
	type LineUserId,
	parseBotName,
	parseLineGroupId,
	parseLineUserId,
} from "../../src/domain/ids.ts";
import { type ApprovalMode, DEFAULT_APPROVAL } from "../../src/domain/approval.ts";
import type { AgentKind, UserSettings } from "../../src/domain/types.ts";
import { D1Store } from "../../src/store/d1.ts";

function must<T>(value: T | null, what: string): T {
	if (value === null) throw new Error(`bad fixture: ${what}`);
	return value;
}

export const userId = (n: number): LineUserId => must(parseLineUserId(`U${n.toString(16).padStart(32, "0")}`), String(n));
export const groupId = (n: number): LineGroupId => must(parseLineGroupId(`C${n.toString(16).padStart(32, "0")}`), String(n));
export const botName = (s: string): BotName => must(parseBotName(s), s);

export const config = parseConfig(env);

export async function freshDb(): Promise<D1Store> {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
	return new D1Store(env.DB, config);
}

export function user(id: LineUserId, name: string, agent: AgentKind | null = "grok", approval: ApprovalMode = DEFAULT_APPROVAL): UserSettings {
	return {
		userId: id,
		botName: botName(name),
		permissions: { calendar: "read", actions: "none" },
		approval,
		status: "active",
		agent,
		relayLocal: null,
	};
}
