export type Brand<T, B extends string> = T & { readonly __brand: B };

export type LineUserId = Brand<string, "LineUserId">;
export type LineGroupId = Brand<string, "LineGroupId">;
export type ChatKey = Brand<`u:${string}` | `g:${string}`, "ChatKey">;
export type JobId = Brand<string, "JobId">;
export type JobRef = Brand<string, "JobRef">;
export type WebhookEventId = Brand<string, "WebhookEventId">;
export type LineMessageId = Brand<string, "LineMessageId">;
export type TokenRowId = Brand<number, "TokenRowId">;
export type ClaimedReplyToken = Brand<string, "ClaimedReplyToken">;
export type BotName = Brand<string, "BotName">;
export type WatchKey = Brand<string, "WatchKey">;

const USER_ID = /^U[0-9a-f]{32}$/;
const GROUP_ID = /^C[0-9a-f]{32}$/;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const REF = /^[a-z2-7]{26}$/;
const WATCH_KEY = /^[a-z2-7]{32}$/;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/**
 * The longest nickname an owner can choose. A reply is signed「<nickname>のGrok Bot」, and
 * LINE takes 20 characters for that name, so 9 go to「のGrok Bot」.
 */
export const BOT_NAME_MAX = 11;
/** Nicknames saved while the limit was 14 still read back; the reply's name shortens them. */
const SAVED_BOT_NAME_MAX = 14;

export function parseLineUserId(s: string): LineUserId | null {
	return USER_ID.test(s) ? (s as LineUserId) : null;
}

export function parseLineGroupId(s: string): LineGroupId | null {
	return GROUP_ID.test(s) ? (s as LineGroupId) : null;
}

export function dmChatKey(userId: LineUserId): ChatKey {
	return `u:${userId}` as ChatKey;
}

export function groupChatKey(groupId: LineGroupId): ChatKey {
	return `g:${groupId}` as ChatKey;
}

export function parseChatKey(s: string): ChatKey | null {
	const id = s.slice(2);
	if (s.startsWith("u:") && parseLineUserId(id)) return s as ChatKey;
	if (s.startsWith("g:") && parseLineGroupId(id)) return s as ChatKey;
	return null;
}

export function parseJobId(s: string): JobId | null {
	return ULID.test(s) ? (s as JobId) : null;
}

export function parseJobRef(s: string): JobRef | null {
	return REF.test(s) ? (s as JobRef) : null;
}

export function parseWebhookEventId(s: string): WebhookEventId | null {
	return s.length > 0 && s.length <= 64 ? (s as WebhookEventId) : null;
}

export function parseLineMessageId(s: string): LineMessageId | null {
	return /^[0-9]{1,32}$/.test(s) ? (s as LineMessageId) : null;
}

export function parseTokenRowId(n: number): TokenRowId | null {
	return Number.isSafeInteger(n) && n > 0 ? (n as TokenRowId) : null;
}

/** LINE refuses display names that could pass for its own service, in any width or case. */
export function includesLine(s: string): boolean {
	return s.normalize("NFKC").toUpperCase().includes("LINE");
}

function parseName(s: string, max: number): BotName | null {
	const name = s.trim();
	const length = [...name].length;
	if (length < 1 || length > max) return null;
	if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) return null;
	if (includesLine(name)) return null;
	return name as BotName;
}

/** A nickname the owner is choosing now. */
export function parseBotName(s: string): BotName | null {
	return parseName(s, BOT_NAME_MAX);
}

/** A nickname read back from storage, which may predate the shorter limit. */
export function parseSavedBotName(s: string): BotName | null {
	return parseName(s, SAVED_BOT_NAME_MAX);
}

/**
 * Squeezes a LINE display name into something parseBotName accepts, so the nickname
 * field can open with it. Returns "" when no amount of trimming helps, which the field
 * shows as empty rather than as a name the owner never chose.
 */
export function fitBotName(displayName: string): string {
	const flattened = displayName.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ");
	const cut = [...flattened.trim()].slice(0, BOT_NAME_MAX).join("").trim();
	return parseBotName(cut) ?? "";
}

function randomChars(alphabet: string, count: number): string {
	const bytes = crypto.getRandomValues(new Uint8Array(count));
	let out = "";
	for (const b of bytes) out += alphabet[b & 31];
	return out;
}

export function newJobId(now: number): JobId {
	let time = "";
	let t = now;
	for (let i = 0; i < 10; i++) {
		time = CROCKFORD[t % 32] + time;
		t = Math.floor(t / 32);
	}
	return (time + randomChars(CROCKFORD, 16)) as JobId;
}

export function newJobRef(): JobRef {
	return randomChars(BASE32, 26) as JobRef;
}

/** 160 random bits: the whole credential of a URL anyone may fetch without a key. */
export function newWatchKey(): WatchKey {
	return randomChars(BASE32, 32) as WatchKey;
}

export function parseWatchKey(s: string): WatchKey | null {
	return WATCH_KEY.test(s) ? (s as WatchKey) : null;
}
