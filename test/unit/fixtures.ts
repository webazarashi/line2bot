import {
	type BotName,
	type JobId,
	type JobRef,
	type LineGroupId,
	type LineUserId,
	type TokenRowId,
	parseBotName,
	parseJobId,
	parseJobRef,
	parseLineGroupId,
	parseLineUserId,
	parseSavedBotName,
	parseTokenRowId,
} from "../../src/domain/ids.ts";

function must<T>(value: T | null, what: string): T {
	if (value === null) throw new Error(`bad fixture: ${what}`);
	return value;
}

export const userId = (hex: string): LineUserId => must(parseLineUserId(`U${hex.repeat(32).slice(0, 32)}`), hex);
export const groupId = (hex: string): LineGroupId => must(parseLineGroupId(`C${hex.repeat(32).slice(0, 32)}`), hex);
export const botName = (s: string): BotName => must(parseBotName(s), s);
/** A nickname saved under the old limit of 14, longer than an owner may choose now. */
export const savedBotName = (s: string): BotName => must(parseSavedBotName(s), s);
export const tokenRow = (n: number): TokenRowId => must(parseTokenRowId(n), String(n));
export const jobId = (c: string): JobId => must(parseJobId(`01JABCDEFGHJKMNPQRSTVWXY${c.repeat(2).slice(0, 2)}`), c);
export const jobRef = (c: string): JobRef => must(parseJobRef(c.repeat(26).slice(0, 26)), c);

export const A = userId("a");
export const B = userId("b");
export const C = userId("c");
export const G = groupId("1");
