import { z } from "zod";
import type { JobRef, LineGroupId, LineUserId } from "../domain/ids.ts";
import { groupExpiry, type RetentionMode } from "../domain/retention.ts";
import { parseAgentConnection } from "../agents/adapter.ts";
import { open, seal } from "../crypto/seal.ts";
import type { Permissions } from "../domain/permissions.ts";
import type { ActiveLink, AgentConnection, GroupLink, UserSettings, WakeFailure } from "../domain/types.ts";
import { zAccess, zAgentKind, zConnectionFailure, zJobRef, zLineGroupId, zLineUserId, zSavedBotName, zStoredCalendarAccess } from "../schemas.ts";

export const GROUP_LINK_CAP = 12;

const userRow = z
	.object({
		user_id: zLineUserId,
		bot_name: zSavedBotName,
		perm_calendar: zStoredCalendarAccess,
		perm_actions: zAccess,
		status: z.enum(["active", "blocked"]),
		agent: zAgentKind.nullable(),
	})
	.transform(
		(r): UserSettings => ({
			userId: r.user_id,
			botName: r.bot_name,
			permissions: { calendar: r.perm_calendar, actions: r.perm_actions },
			status: r.status,
			agent: r.agent,
		}),
	);

/** users.icon is NOT NULL from migration 0001. Nothing reads it since the icon picker went away. */
const UNUSED_ICON = "bot";

const activeLinkRow = z
	.object({ user_id: zLineUserId, bot_name: zSavedBotName, agent: zAgentKind })
	.transform((r): ActiveLink => ({ userId: r.user_id, botName: r.bot_name, agent: r.agent }));

const groupLinkRow = z
	.object({
		group_id: zLineGroupId,
		user_id: zLineUserId,
		enabled: z.number(),
		group_prompt: z.string().nullable(),
		observed_at: z.number(),
		expires_at: z.number().nullable(),
	})
	.transform(
		(r): GroupLink => ({
			groupId: r.group_id,
			userId: r.user_id,
			enabled: r.enabled === 1,
			groupPrompt: r.group_prompt,
			observedAt: r.observed_at,
			expiresAt: r.expires_at,
		}),
	);

const jobRefRow = z.object({ chat_id: z.string().min(1), owner_id: zLineUserId.nullable() }).transform((r) => ({ chatId: r.chat_id, ownerId: r.owner_id }));
const awaitingRefRow = z.object({ ref: zJobRef, chat_id: z.string().min(1) }).transform((r): AwaitingRef => ({ ref: r.ref, chatId: r.chat_id }));

/**
 * The most requests the watch URL and list_pending_requests hand over at once, oldest
 * first. Answering one makes room for the next, so nothing is lost past the cap.
 */
export const AWAITING_MAX = 20;

export type AwaitingRef = { ref: JobRef; chatId: string };
export type LinkResult = "registered" | "refreshed" | "capped";
export type LinkPatch = { enabled?: boolean; groupPrompt?: string | null };
export type JobRefTarget = { chatId: string; ownerId: LineUserId | null };
export type StoredConnection = { conn: AgentConnection; revision: number };

const connectionRow = z.object({ sealed: z.string(), updated_at: z.number() });
const wakeFailureRow = z.object({ last_failure: zConnectionFailure, last_failure_at: z.number() }).transform((r): WakeFailure => ({ reason: r.last_failure, at: r.last_failure_at }));

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

export type StoreOptions = { retentionMode: RetentionMode; connectionKek: string; grokWebhookHosts: readonly string[] };

export class D1Store {
	private readonly retentionMode: RetentionMode;
	private readonly kek: string;
	private readonly grokWebhookHosts: readonly string[];

	constructor(
		private readonly db: D1Database,
		options: StoreOptions,
	) {
		this.retentionMode = options.retentionMode;
		this.kek = options.connectionKek;
		this.grokWebhookHosts = options.grokWebhookHosts;
	}

	async getUser(userId: LineUserId): Promise<UserSettings | null> {
		const row = await this.db
			.prepare("SELECT u.*, COALESCE(f.status, 'active') AS status FROM users u LEFT JOIN follows f ON f.user_id = u.user_id WHERE u.user_id = ?")
			.bind(userId)
			.first();
		return row ? userRow.parse(row) : null;
	}

	/** The row is born here, with the nickname. `users.approval` keeps the default its
	 *  migration gave it; nothing reads that column any more. */
	async putUser(user: Omit<UserSettings, "status">, now: number): Promise<void> {
		await this.db
			.prepare(
				`INSERT INTO users (user_id, bot_name, icon, perm_calendar, perm_actions, agent, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT (user_id) DO UPDATE SET bot_name = excluded.bot_name,
				   perm_calendar = excluded.perm_calendar, perm_actions = excluded.perm_actions,
				   agent = excluded.agent, updated_at = excluded.updated_at`,
			)
			.bind(user.userId, user.botName, UNUSED_ICON, user.permissions.calendar, user.permissions.actions, user.agent, now)
			.run();
	}

	/** Its own write, so saving the nickname cannot carry a stale permission back. */
	async setPermissions(userId: LineUserId, permissions: Permissions, now: number): Promise<boolean> {
		const { meta } = await this.db
			.prepare("UPDATE users SET perm_calendar = ?, perm_actions = ?, updated_at = ? WHERE user_id = ?")
			.bind(permissions.calendar, permissions.actions, now, userId)
			.run();
		return meta.changes > 0;
	}

	async setUserStatus(userId: LineUserId, status: UserSettings["status"], now: number): Promise<void> {
		await this.db
			.prepare("INSERT INTO follows (user_id, status, updated_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at")
			.bind(userId, status, now)
			.run();
	}

	async getConnection(userId: LineUserId): Promise<StoredConnection | null> {
		const row = await this.db.prepare("SELECT sealed, updated_at FROM connections WHERE user_id = ?").bind(userId).first();
		if (!row) return null;
		const { sealed, updated_at } = connectionRow.parse(row);
		const plain = await open(this.kek, userId, sealed);
		const parsed = plain === null ? null : parseAgentConnection(parseJson(plain), this.grokWebhookHosts);
		return parsed?.ok ? { conn: parsed.value, revision: updated_at } : null;
	}

	async putConnection(userId: LineUserId, conn: AgentConnection, now: number): Promise<void> {
		const sealed = await seal(this.kek, userId, JSON.stringify(conn));
		await this.db.batch([
			this.db
				.prepare(
					`INSERT INTO connections (user_id, kind, sealed, updated_at) VALUES (?, ?, ?, ?)
					 ON CONFLICT (user_id) DO UPDATE SET kind = excluded.kind, sealed = excluded.sealed,
					   updated_at = excluded.updated_at, last_failure = NULL, last_failure_at = NULL`,
				)
				.bind(userId, conn.kind, sealed, now),
			this.db.prepare("UPDATE users SET agent = ?, updated_at = ? WHERE user_id = ?").bind(conn.kind, now, userId),
		]);
	}

	/**
	 * Undoes the handoff. The sealed connection, the MCP key, the watch key and every group
	 * link go, so the agent's Bearer stops working, the watch URL answers 404, and the bot
	 * drops out of every group's candidate list. The `users` row stays: the nickname and the
	 * permissions are the owner's own settings, and keeping them makes relinking one screen
	 * instead of five.
	 */
	async unlinkConnection(userId: LineUserId, now: number): Promise<boolean> {
		const [connections] = await this.db.batch([
			this.db.prepare("DELETE FROM connections WHERE user_id = ?").bind(userId),
			this.db.prepare("DELETE FROM mcp_tokens WHERE user_id = ?").bind(userId),
			this.db.prepare("DELETE FROM watch_keys WHERE user_id = ?").bind(userId),
			this.db.prepare("DELETE FROM group_links WHERE user_id = ?").bind(userId),
			this.db.prepare("UPDATE users SET agent = NULL, updated_at = ? WHERE user_id = ?").bind(now, userId),
		]);
		return (connections?.meta.changes ?? 0) > 0;
	}

	async wakeFailure(userId: LineUserId): Promise<WakeFailure | null> {
		const row = await this.db.prepare("SELECT last_failure, last_failure_at FROM connections WHERE user_id = ? AND last_failure IS NOT NULL").bind(userId).first();
		return row ? wakeFailureRow.parse(row) : null;
	}

	async recordWakeFailure(userId: LineUserId, revision: number, failure: WakeFailure): Promise<void> {
		await this.db
			.prepare("UPDATE connections SET last_failure = ?, last_failure_at = ? WHERE user_id = ? AND updated_at = ?")
			.bind(failure.reason, failure.at, userId, revision)
			.run();
	}

	async clearWakeFailure(userId: LineUserId, revision: number): Promise<void> {
		await this.db
			.prepare("UPDATE connections SET last_failure = NULL, last_failure_at = NULL WHERE user_id = ? AND updated_at = ? AND last_failure IS NOT NULL")
			.bind(userId, revision)
			.run();
	}

	async registerLink(groupId: LineGroupId, userId: LineUserId, now: number): Promise<LinkResult> {
		const expiresAt = groupExpiry(now, this.retentionMode);
		const [, updated, inserted] = await this.db.batch([
			this.db.prepare("DELETE FROM group_links WHERE group_id = ?1 AND expires_at IS NOT NULL AND expires_at <= ?2").bind(groupId, now),
			this.db.prepare("UPDATE group_links SET observed_at = ?2, expires_at = ?3 WHERE group_id = ?1 AND user_id = ?4").bind(groupId, now, expiresAt, userId),
			this.db
				.prepare(
					`INSERT INTO group_links (group_id, user_id, enabled, group_prompt, observed_at, expires_at)
					 SELECT ?1, ?4, 1, NULL, ?2, ?3
					 WHERE NOT EXISTS (SELECT 1 FROM group_links WHERE group_id = ?1 AND user_id = ?4)
					   AND (SELECT COUNT(*) FROM group_links WHERE group_id = ?1) < ?5`,
				)
				.bind(groupId, now, expiresAt, userId, GROUP_LINK_CAP),
		]);
		if ((updated?.meta.changes ?? 0) > 0) return "refreshed";
		if ((inserted?.meta.changes ?? 0) > 0) return "registered";
		return "capped";
	}

	async touchLink(groupId: LineGroupId, userId: LineUserId, now: number): Promise<void> {
		await this.db
			.prepare("UPDATE group_links SET observed_at = ?, expires_at = ? WHERE group_id = ? AND user_id = ?")
			.bind(now, groupExpiry(now, this.retentionMode), groupId, userId)
			.run();
	}

	async activeLinks(groupId: LineGroupId, now: number): Promise<ActiveLink[]> {
		const { results } = await this.db
			.prepare(
				`SELECT gl.user_id, u.bot_name, u.agent FROM group_links gl JOIN users u ON u.user_id = gl.user_id
				 LEFT JOIN follows f ON f.user_id = gl.user_id
				 WHERE gl.group_id = ? AND gl.enabled = 1 AND (gl.expires_at IS NULL OR gl.expires_at > ?)
				   AND COALESCE(f.status, 'active') = 'active' AND u.agent IS NOT NULL
				 ORDER BY gl.rowid`,
			)
			.bind(groupId, now)
			.all();
		return results.map((row) => activeLinkRow.parse(row));
	}

	async getLink(groupId: LineGroupId, userId: LineUserId, now: number): Promise<GroupLink | null> {
		const row = await this.db
			.prepare("SELECT * FROM group_links WHERE group_id = ? AND user_id = ? AND (expires_at IS NULL OR expires_at > ?)")
			.bind(groupId, userId, now)
			.first();
		return row ? groupLinkRow.parse(row) : null;
	}

	async linksOf(userId: LineUserId, now: number): Promise<GroupLink[]> {
		const { results } = await this.db
			.prepare("SELECT * FROM group_links WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY observed_at DESC")
			.bind(userId, now)
			.all();
		return results.map((row) => groupLinkRow.parse(row));
	}

	async updateLink(groupId: LineGroupId, userId: LineUserId, patch: LinkPatch, now: number): Promise<boolean> {
		const { meta } = await this.db
			.prepare(
				`UPDATE group_links SET enabled = COALESCE(?3, enabled), group_prompt = CASE WHEN ?4 THEN ?5 ELSE group_prompt END
				 WHERE group_id = ?1 AND user_id = ?2 AND (expires_at IS NULL OR expires_at > ?6)`,
			)
			.bind(groupId, userId, patch.enabled === undefined ? null : Number(patch.enabled), patch.groupPrompt === undefined ? 0 : 1, patch.groupPrompt ?? null, now)
			.run();
		return meta.changes > 0;
	}

	async deleteLink(groupId: LineGroupId, userId: LineUserId): Promise<boolean> {
		const { meta } = await this.db.prepare("DELETE FROM group_links WHERE group_id = ? AND user_id = ?").bind(groupId, userId).run();
		return meta.changes > 0;
	}

	async deleteGroupLinks(groupId: LineGroupId): Promise<void> {
		await this.db.prepare("DELETE FROM group_links WHERE group_id = ?").bind(groupId).run();
	}

	/** Written as the job is handed to the agent, which from then on owes it an answer. The
	 *  watch URL lists it from watchAfter on; 0 is at once. */
	async putJobRef(args: { ref: string; chatId: string; ownerId: LineUserId | null; createdAt: number; expiresAt: number; watchAfter: number }): Promise<void> {
		await this.db
			.prepare(
				`INSERT INTO job_refs (ref, chat_id, owner_id, created_at, expires_at, watch_after, awaiting_answer) VALUES (?, ?, ?, ?, ?, ?, 1)
				 ON CONFLICT (ref) DO UPDATE SET owner_id = excluded.owner_id, watch_after = excluded.watch_after, awaiting_answer = 1`,
			)
			.bind(args.ref, args.chatId, args.ownerId, args.createdAt, args.expiresAt, args.watchAfter)
			.run();
	}

	/** The relay did not take the notice, so the hook is to find the request right away. */
	async listOnWatch(ref: string): Promise<void> {
		await this.db.prepare("UPDATE job_refs SET watch_after = 0 WHERE ref = ?").bind(ref).run();
	}

	/** The job stopped waiting for its answer: one arrived, or the job failed. The ref still
	 *  resolves, so a second answer is told it is a duplicate instead of an unknown id. */
	async settleJobRef(ref: string): Promise<void> {
		await this.db.prepare("UPDATE job_refs SET awaiting_answer = 0 WHERE ref = ?").bind(ref).run();
	}

	async awaitingRefsOf(ownerId: LineUserId, now: number): Promise<AwaitingRef[]> {
		const { results } = await this.db
			.prepare("SELECT ref, chat_id FROM job_refs WHERE owner_id = ? AND awaiting_answer = 1 AND expires_at > ? ORDER BY created_at, ref LIMIT ?")
			.bind(ownerId, now, AWAITING_MAX)
			.all();
		return results.map((row) => awaitingRefRow.parse(row));
	}

	async deleteJobRef(ref: string): Promise<void> {
		await this.db.prepare("DELETE FROM job_refs WHERE ref = ?").bind(ref).run();
	}

	async deleteJobRefsOf(chatId: string): Promise<void> {
		await this.db.prepare("DELETE FROM job_refs WHERE chat_id = ?").bind(chatId).run();
	}

	async getJobRef(ref: string, now: number): Promise<JobRefTarget | null> {
		const row = await this.db.prepare("SELECT chat_id, owner_id FROM job_refs WHERE ref = ? AND expires_at > ?").bind(ref, now).first();
		return row ? jobRefRow.parse(row) : null;
	}

	async purgeExpired(now: number): Promise<void> {
		await this.db.batch([
			this.db.prepare("DELETE FROM group_links WHERE expires_at IS NOT NULL AND expires_at <= ?").bind(now),
			this.db.prepare("DELETE FROM job_refs WHERE expires_at <= ?").bind(now),
		]);
	}
}
