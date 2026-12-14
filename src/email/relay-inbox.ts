import { z } from "zod";
import { RELAY_CODE_TTL_MS } from "../api/contract.ts";
import type { LineUserId } from "../domain/ids.ts";

export type RelayCode = { code: string; receivedAt: number };

/** A verification subject, in Japanese or English. The sender and DMARC are what make the mail
 *  trustworthy; the subject only keeps other Muse mail with a six-digit number in it out. */
const VERIFICATION_SUBJECT = /認証コード|verification code/i;
/** A reply or a forward quotes someone else's code; it is never the mail Muse sent. */
const QUOTED_SUBJECT = /^\s*(re|fwd?)\s*:/i;
const SIX_DIGITS = /(?<!\d)\d{6}(?!\d)/;

/** Muse puts the code in the subject (「Museメール認証コードは482913です」) and in the body, or
 *  masks it in the subject; either way the six digits are found. */
export function museVerificationCode(subject: string, text: string): string | null {
	if (QUOTED_SUBJECT.test(subject) || !VERIFICATION_SUBJECT.test(subject)) return null;
	return SIX_DIGITS.exec(subject)?.[0] ?? SIX_DIGITS.exec(text)?.[0] ?? null;
}

export async function saveRelayCode(db: D1Database, userId: LineUserId, found: RelayCode): Promise<void> {
	await db
		.prepare(
			`INSERT INTO relay_inbox (user_id, code, received_at, expires_at) VALUES (?, ?, ?, ?)
			 ON CONFLICT (user_id) DO UPDATE SET code = excluded.code, received_at = excluded.received_at, expires_at = excluded.expires_at`,
		)
		.bind(userId, found.code, found.receivedAt, found.receivedAt + RELAY_CODE_TTL_MS)
		.run();
}

const relayRow = z.object({ code: z.string(), received_at: z.number() }).transform((r): RelayCode => ({ code: r.code, receivedAt: r.received_at }));

export async function readRelayCode(db: D1Database, userId: LineUserId, now: number): Promise<RelayCode | null> {
	await db.prepare("DELETE FROM relay_inbox WHERE user_id = ? AND expires_at <= ?").bind(userId, now).run();
	const row = await db.prepare("SELECT code, received_at FROM relay_inbox WHERE user_id = ? AND expires_at > ?").bind(userId, now).first();
	return row ? relayRow.parse(row) : null;
}
