import { type LineUserId, parseLineUserId } from "../domain/ids.ts";

const encoder = new TextEncoder();
const IV_BYTES = 12;

function toBase64Url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> | null {
	try {
		return Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
	} catch {
		return null;
	}
}

async function connectionKey(kek: string, userId: LineUserId): Promise<CryptoKey> {
	const base = await crypto.subtle.importKey("raw", encoder.encode(kek), "HKDF", false, ["deriveKey"]);
	return crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt: encoder.encode("line2chat/connection/v1"), info: encoder.encode(userId) },
		base,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}

export async function seal(kek: string, userId: LineUserId, plaintext: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const key = await connectionKey(kek, userId);
	const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(plaintext)));
	const out = new Uint8Array(IV_BYTES + cipher.length);
	out.set(iv);
	out.set(cipher, IV_BYTES);
	return toBase64Url(out);
}

export async function open(kek: string, userId: LineUserId, sealed: string): Promise<string | null> {
	const bytes = fromBase64Url(sealed);
	if (!bytes || bytes.length <= IV_BYTES) return null;
	const key = await connectionKey(kek, userId);
	try {
		const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, IV_BYTES) }, key, bytes.slice(IV_BYTES));
		return new TextDecoder().decode(plain);
	} catch {
		return null;
	}
}

const RELAY_CHARS = "abcdefghijklmnopqrstuvwxyz234567";

/**
 * The local part of the owner's relay address, derived so that it exists before any
 * connection is saved and never changes. Re-connecting Muse keeps the address the
 * owner already verified there.
 */
export async function relayLocalFor(kek: string, userId: LineUserId): Promise<string> {
	const base = await crypto.subtle.importKey("raw", encoder.encode(kek), "HKDF", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "HKDF", hash: "SHA-256", salt: encoder.encode("line2bot/relay/v1"), info: encoder.encode(userId) },
		base,
		128,
	);
	let local = "m-";
	for (const b of new Uint8Array(bits)) local += RELAY_CHARS[b & 31];
	return local;
}

export async function hashToken(token: string): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(token)));
	return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export type Session = { sub: LineUserId; exp: number };

async function sessionKey(secret: string): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signSession(secret: string, session: Session): Promise<string> {
	const payload = toBase64Url(encoder.encode(JSON.stringify(session)));
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await sessionKey(secret), encoder.encode(payload)));
	return `${payload}.${toBase64Url(mac)}`;
}

function parseSession(json: string): Session | null {
	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch {
		return null;
	}
	if (typeof value !== "object" || value === null || !("sub" in value) || !("exp" in value)) return null;
	const sub = typeof value.sub === "string" ? parseLineUserId(value.sub) : null;
	return sub && typeof value.exp === "number" ? { sub, exp: value.exp } : null;
}

export async function verifySession(secret: string, token: string, now: number): Promise<Session | null> {
	const [payload, macRaw, ...rest] = token.split(".");
	if (payload === undefined || macRaw === undefined || rest.length > 0) return null;
	const mac = fromBase64Url(macRaw);
	if (!mac) return null;
	const valid = await crypto.subtle.verify("HMAC", await sessionKey(secret), mac, encoder.encode(payload));
	if (!valid) return null;
	const bytes = fromBase64Url(payload);
	const session = bytes ? parseSession(new TextDecoder().decode(bytes)) : null;
	return session && session.exp > now ? session : null;
}
