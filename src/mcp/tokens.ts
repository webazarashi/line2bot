import { z } from "zod";
import { hashToken } from "../crypto/seal.ts";
import type { LineUserId } from "../domain/ids.ts";
import type { AgentKind } from "../domain/types.ts";
import { zLineUserId } from "../schemas.ts";

const TOKEN_PREFIX = "l2c_";
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

function randomToken(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	let out = "";
	for (const b of bytes) out += BASE32[b % 32];
	return TOKEN_PREFIX + out;
}

/** One bearer per owner, for one agent. Issuing replaces whatever the owner had. */
export async function issueMcpToken(db: D1Database, userId: LineUserId, agent: AgentKind, now: number): Promise<string> {
	const token = randomToken();
	await db
		.prepare(
			`INSERT INTO mcp_tokens (token_hash, user_id, agent, created_at) VALUES (?, ?, ?, ?)
			 ON CONFLICT (user_id) DO UPDATE SET token_hash = excluded.token_hash, agent = excluded.agent, created_at = excluded.created_at`,
		)
		.bind(await hashToken(token), userId, agent, now)
		.run();
	return token;
}

const ownerRow = z.object({ user_id: zLineUserId });

/**
 * The owner a bearer speaks for, or null when it does not match the agent they have
 * connected. A bearer from before migration 0005 has no agent and matches any.
 */
export async function ownerOfMcpToken(db: D1Database, token: string): Promise<LineUserId | null> {
	if (!token.startsWith(TOKEN_PREFIX)) return null;
	const row = await db
		.prepare(
			`SELECT t.user_id FROM mcp_tokens t JOIN users u ON u.user_id = t.user_id
			 WHERE t.token_hash = ? AND (t.agent IS NULL OR t.agent = u.agent)`,
		)
		.bind(await hashToken(token))
		.first();
	return row ? ownerRow.parse(row).user_id : null;
}
