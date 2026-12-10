import { z } from "zod";
import type { ClaimedReplyToken, TokenRowId } from "../domain/ids.ts";
import type { TokenPurpose } from "../domain/types.ts";
import { parseTokenRow } from "./schema.ts";

export type TokenInfo = { id: TokenRowId; useBy: number; hardExpiry: number; claimed: boolean };
export type Claimed = { token: ClaimedReplyToken; quoteToken: string | null; capNotice: boolean; hardExpiry: number };

const claimedRow = z.object({ token: z.string().min(1), quote_token: z.string().nullable(), cap_notice: z.number(), hard_expiry: z.number() });

function parseClaimed(row: unknown): Claimed {
	const r = claimedRow.parse(row);
	return { token: r.token as ClaimedReplyToken, quoteToken: r.quote_token, capNotice: r.cap_notice === 1, hardExpiry: r.hard_expiry };
}

export class Ledger {
	constructor(private readonly sql: SqlStorage) {}

	insert(args: { token: string; quoteToken: string | null; eventId: string; useBy: number; hardExpiry: number; expiresAt: number }): void {
		this.sql.exec(
			"INSERT INTO reply_tokens (token, quote_token, event_id, use_by, hard_expiry, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
			args.token,
			args.quoteToken,
			args.eventId,
			args.useBy,
			args.hardExpiry,
			args.expiresAt,
		);
	}

	forEvent(eventId: string): TokenInfo | null {
		const row = this.sql.exec("SELECT * FROM reply_tokens WHERE event_id = ? ORDER BY id LIMIT 1", eventId).toArray()[0];
		if (!row) return null;
		const r = parseTokenRow(row);
		return { id: r.id, useBy: r.use_by, hardExpiry: r.hard_expiry, claimed: r.claimed_for !== null };
	}

	isOpen(id: TokenRowId, now: number): boolean {
		return this.sql.exec("SELECT 1 FROM reply_tokens WHERE id = ? AND claimed_for IS NULL AND ? < hard_expiry", id, now).toArray().length > 0;
	}

	flagCapNotice(id: TokenRowId): void {
		this.sql.exec("UPDATE reply_tokens SET cap_notice = 1 WHERE id = ?", id);
	}

	claim(id: TokenRowId, purpose: TokenPurpose, now: number): Claimed | null {
		const row = this.sql
			.exec(
				"UPDATE reply_tokens SET claimed_for = ?, claimed_at = ? WHERE id = ? AND claimed_for IS NULL AND ? < hard_expiry RETURNING token, quote_token, cap_notice, hard_expiry",
				purpose,
				now,
				id,
				now,
			)
			.toArray()[0];
		return row ? parseClaimed(row) : null;
	}
}
