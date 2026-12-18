// The watch URL: what Muse's hook reads every 30 seconds to decide whether to wake the agent.
// It names no one and carries no text, only the opaque ids of the owner's requests that still
// wait for an answer; the request itself is handed over by list_pending_requests, behind the
// owner's MCP key. Every Muse owner calls it twice a minute, so it is one D1 query and no
// Durable Object.
import { z } from "zod";
import { hashToken } from "./crypto/seal.ts";
import { type LineUserId, newWatchKey, parseWatchKey, type WatchKey } from "./domain/ids.ts";
import { zJobRef } from "./schemas.ts";
import { AWAITING_MAX } from "./store/d1.ts";

export const WATCH_PATH = "/w/";

export function watchUrl(publicBaseUrl: string, key: WatchKey): string {
	return `${publicBaseUrl}${WATCH_PATH}${key}`;
}

/** One watch key per owner. Issuing replaces whatever the owner had, so the old URL answers 404. */
export async function issueWatchKey(db: D1Database, userId: LineUserId, now: number): Promise<WatchKey> {
	const key = newWatchKey();
	await db
		.prepare(
			`INSERT INTO watch_keys (key_hash, user_id, created_at) VALUES (?, ?, ?)
			 ON CONFLICT (user_id) DO UPDATE SET key_hash = excluded.key_hash, created_at = excluded.created_at`,
		)
		.bind(await hashToken(key), userId, now)
		.run();
	return key;
}

export async function deleteWatchKey(db: D1Database, userId: LineUserId): Promise<void> {
	await db.prepare("DELETE FROM watch_keys WHERE user_id = ?").bind(userId).run();
}

const watchRow = z.object({ ref: zJobRef.nullable() });

/**
 * The refs awaiting an answer for the key's owner, oldest first, or null for a key nobody
 * holds. The LEFT JOIN tells the two apart in the one query: no row at all means no such
 * key, a single row with no ref means nothing is waiting. A request the owner's relay took
 * is left out until its watch_after, so the hook does not wake a second agent for it.
 */
async function awaitingRefsForKey(db: D1Database, key: WatchKey, now: number): Promise<string[] | null> {
	const { results } = await db
		.prepare(
			`SELECT r.ref FROM watch_keys w
			 LEFT JOIN job_refs r ON r.owner_id = w.user_id AND r.awaiting_answer = 1 AND r.expires_at > ?2 AND r.watch_after <= ?2
			 WHERE w.key_hash = ?1
			 ORDER BY r.created_at, r.ref LIMIT ?3`,
		)
		.bind(await hashToken(key), now, AWAITING_MAX)
		.all();
	if (results.length === 0) return null;
	return results.flatMap((row) => {
		const { ref } = watchRow.parse(row);
		return ref === null ? [] : [ref];
	});
}

const NO_STORE = { "Cache-Control": "no-store" };

/** The key is the whole credential, so it is never logged, and a miss says nothing about why. */
export async function handleWatch(request: Request, env: Env): Promise<Response> {
	const key = parseWatchKey(new URL(request.url).pathname.slice(WATCH_PATH.length));
	const pending = key ? await awaitingRefsForKey(env.DB, key, Date.now()) : null;
	if (!pending) return new Response("Not Found", { status: 404, headers: NO_STORE });
	return Response.json({ pending }, { headers: NO_STORE });
}
