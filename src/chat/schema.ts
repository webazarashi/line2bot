import { z } from "zod";
import type { AgentThread } from "../agents/adapter.ts";
import type { JobId } from "../domain/ids.ts";
import type { Exchange } from "../domain/prompt.ts";
import type { Job, TimerKind } from "../domain/types.ts";
import { type InboundEvent, inboundEventSchema } from "../line/parse.ts";
import {
	zAgentAnswer,
	zAgentButton,
	zBotName,
	zFailReason,
	zJobId,
	zJobRef,
	zLineGroupId,
	zLineMessageId,
	zLineUserId,
	zTokenRowId,
} from "../schemas.ts";

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS events (
	webhook_event_id TEXT PRIMARY KEY,
	body TEXT,
	timestamp INTEGER NOT NULL,
	received_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reply_tokens (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	token TEXT NOT NULL,
	quote_token TEXT,
	event_id TEXT NOT NULL,
	use_by INTEGER NOT NULL,
	hard_expiry INTEGER NOT NULL,
	cap_notice INTEGER NOT NULL DEFAULT 0,
	claimed_for TEXT,
	claimed_at INTEGER,
	expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reply_tokens_event ON reply_tokens (event_id);
CREATE TABLE IF NOT EXISTS jobs (
	id TEXT PRIMARY KEY,
	ref TEXT NOT NULL UNIQUE,
	body TEXT NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_messages (
	line_message_id TEXT PRIMARY KEY,
	job_id TEXT NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS timers (
	job_id TEXT NOT NULL,
	kind TEXT NOT NULL,
	at INTEGER NOT NULL,
	PRIMARY KEY (job_id, kind)
);
CREATE TABLE IF NOT EXISTS threads (
	owner_id TEXT PRIMARY KEY,
	body TEXT NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS exchanges (
	job_id TEXT PRIMARY KEY,
	owner_id TEXT NOT NULL,
	requester_id TEXT,
	source_message_id TEXT,
	request TEXT NOT NULL,
	answer TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS exchanges_owner ON exchanges (owner_id, created_at);
CREATE TABLE IF NOT EXISTS meta (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL,
	expires_at INTEGER
);
`;

const zOrigin = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("dm") }),
	z.object({ kind: z.literal("group"), groupId: zLineGroupId }),
	z.object({ kind: z.literal("miniapp") }),
]);

const zRequester = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("owner") }),
	z.object({ kind: z.literal("linked"), userId: zLineUserId, botName: zBotName }),
	z.object({ kind: z.literal("member"), userId: zLineUserId.nullable() }),
]);

const zJobState = z.discriminatedUnion("s", [
	z.object({ s: z.literal("selecting"), candidates: z.array(zLineUserId), tapAuthority: z.enum(["requester", "anyone"]) }),
	z.object({ s: z.literal("dispatching"), attempt: z.number().int() }),
	z.object({ s: z.literal("waiting"), dispatchedAt: z.number() }),
	z.object({ s: z.literal("ready"), answer: zAgentAnswer }),
	z.object({ s: z.literal("delivered"), answer: zAgentAnswer, via: z.enum(["inline", "pickup", "miniapp"]) }),
	z.object({ s: z.literal("failed"), reason: zFailReason }),
	z.object({ s: z.literal("expired") }),
]);

const zJob = z.object({
	id: zJobId,
	ref: zJobRef,
	origin: zOrigin,
	requester: zRequester,
	ownerId: zLineUserId.nullable(),
	request: z
		.object({
			text: z.string(),
			parentRef: zJobRef.optional(),
			parentExcerpt: z.string().optional(),
			button: zAgentButton.optional(),
			sourceMessageId: zLineMessageId.optional(),
		})
		.nullable(),
	windowToken: zTokenRowId.nullable(),
	hasPickupButton: z.boolean(),
	runRef: z.string().nullable(),
	state: zJobState,
	createdAt: z.number(),
	expiresAt: z.number(),
});

const jobRow = z.object({ body: z.string() });
const eventRow = z.object({ webhook_event_id: z.string(), body: z.string() });
const tokenRow = z.object({
	id: zTokenRowId,
	quote_token: z.string().nullable(),
	use_by: z.number(),
	hard_expiry: z.number(),
	cap_notice: z.number(),
	claimed_for: z.string().nullable(),
});
export type ChatTimer = { job: JobId; kind: TimerKind } | { job: null; kind: "process" | "sweep" };
export const CHAT_TIMER_JOB = "";

const timerRow = z.union([
	z.object({ job_id: z.literal(CHAT_TIMER_JOB), kind: z.enum(["process", "sweep"]), at: z.number() }).transform((r) => ({ timer: { job: null, kind: r.kind } satisfies ChatTimer, at: r.at })),
	z.object({ job_id: zJobId, kind: z.enum(["dispatch", "deadline", "answerTimeout", "ttl"]), at: z.number() }).transform((r) => ({ timer: { job: r.job_id, kind: r.kind } satisfies ChatTimer, at: r.at })),
]);
const botMessageRow = z.object({ job_id: zJobId });
const threadRow = z.object({ body: z.string() });
const exchangeRow = z.object({ request: z.string(), answer: z.string() }).transform((r): Exchange => ({ request: r.request, answer: r.answer }));
const zAgentThread = z.object({ threadTag: z.string(), lastMessageId: z.string(), from: z.string(), to: z.string() });
const minRow = z.object({ at: z.number().nullable() });
const countRow = z.object({ n: z.number() });

export function parseJob(row: unknown): Job {
	return zJob.parse(JSON.parse(jobRow.parse(row).body));
}

export function parsePendingEvent(row: unknown): { id: string; event: InboundEvent } {
	const r = eventRow.parse(row);
	return { id: r.webhook_event_id, event: inboundEventSchema.parse(JSON.parse(r.body)) };
}

export const parseTokenRow = (row: unknown) => tokenRow.parse(row);
export const parseTimerRow = (row: unknown): { timer: ChatTimer; at: number } => timerRow.parse(row);
export const parseBotMessageRow = (row: unknown) => botMessageRow.parse(row);
export const parseExchangeRow = (row: unknown): Exchange => exchangeRow.parse(row);
export const parseThreadRow = (row: unknown): AgentThread => zAgentThread.parse(JSON.parse(threadRow.parse(row).body));
export const parseMin = (row: unknown) => minRow.parse(row).at;
export const parseCount = (row: unknown) => countRow.parse(row).n;
