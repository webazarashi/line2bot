import { DurableObject } from "cloudflare:workers";
import { type AgentThread, createRegistry } from "../agents/adapter.ts";
import { type Config, parseConfig } from "../config.ts";
import { type Audience, audienceOf } from "../domain/approval.ts";
import {
	type ChatKey,
	dmChatKey,
	type JobId,
	type JobRef,
	type LineMessageId,
	type LineUserId,
	newJobId,
	newJobRef,
	parseChatKey,
	type TokenRowId,
} from "../domain/ids.ts";
import { createJob, isActive, isOrphan, requesterFor, requesterUserId, scrubRequest, transition } from "../domain/job.ts";
import { decodePostback } from "../domain/postback.ts";
import { type Exchange, excerpt, RECENT_EXCHANGES_MAX } from "../domain/prompt.ts";
import { decide, type RoutingDecision, type RoutingInput } from "../domain/routing.ts";
import type {
	ActiveLink,
	AgentAnswer,
	Effect,
	FailReason,
	Job,
	JobEvent,
	JobRequest,
	JobState,
	Origin,
	Requester,
	TimerKind,
	TokenPurpose,
	UserSettings,
} from "../domain/types.ts";
import { createLineApi } from "../line/api.ts";
import type { InboundEvent } from "../line/parse.ts";
import { D1Store } from "../store/d1.ts";
import { Ledger, type TokenInfo } from "./ledger.ts";
import { type ChatCore, type Deps, jobPrompt, type ReplyBody, run, type Work } from "./runner.ts";
import {
	CHAT_TIMER_JOB,
	type ChatTimer,
	parseBotMessageRow,
	parseCount,
	parseExchangeRow,
	parseJob,
	parseMin,
	parsePendingEvent,
	parseThreadRow,
	parseTimerRow,
	SCHEMA_SQL,
} from "./schema.ts";

const HOUR_MS = 60 * 60 * 1000;
const EVENT_TTL_MS = HOUR_MS;
const BOT_MESSAGE_TTL_MS = 23 * HOUR_MS;
const NOTICE_TTL_MS = 23 * HOUR_MS;
const THREAD_IDLE_MS = 24 * HOUR_MS;
const EXCHANGE_TTL_MS = 24 * HOUR_MS;
const EXPIRING_TABLES = ["events", "reply_tokens", "bot_messages", "threads", "exchanges", "meta"];
const TOKEN_HARD_MS = 60_000;
const REDELIVERY_LIMIT_MS = 20 * 60_000;
const TOKEN_MIN_LEFT_MS = 5_000;
const ORPHANS_MAX = 4;
const DISPATCH_LEASE_MS = 90_000;
const TEST_REQUEST = "これは LINE Bot連携（line2bot）のテスト送信です。「テスト成功」とだけ返信してください。";

export type DeliverResult = { status: "delivered" | "queued_for_pickup" | "duplicate" | "rejected"; reason?: string };
export type TestJobView = { state: JobState["s"]; answer?: AgentAnswer; reason?: FailReason };
export type RequestView = { prompt: string | null; state: JobState["s"] };
export type PendingRequest = { ref: JobRef; prompt: string; createdAt: number };

type Turn = { eventId: string; token: TokenInfo; origin: Origin; sender: LineUserId | null; links: ActiveLink[]; request: JobRequest; parent: Job | null };

function isLinked(user: UserSettings | null): user is UserSettings {
	return user !== null && user.status === "active" && user.agent !== null;
}

export class ChatDO extends DurableObject<Env> {
	private readonly sql: SqlStorage;
	private readonly ledger: Ledger;
	private readonly config: Config;
	private readonly deps: Deps;
	private readonly core: ChatCore;
	private schemaReady = false;
	private purged = false;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.ledger = new Ledger(this.sql);
		this.config = parseConfig(env);
		this.deps = {
			config: this.config,
			line: createLineApi(this.config),
			store: new D1Store(env.DB, this.config),
			agents: createRegistry({ email: env.EMAIL, mailDomain: this.config.mailDomain, grokWebhookHosts: this.config.grokWebhookHosts }),
		};
		this.core = {
			chatId: ctx.id.toString(),
			job: (id) => this.loadJob(id),
			apply: (id, ev) => this.apply(id, ev),
			recordBotMessages: (sent) => this.recordBotMessages(sent),
			thread: (owner) => this.thread(owner),
			keepThread: (owner, thread) => this.keepThread(owner, thread),
			exchanges: (owner, before) => this.exchanges(owner, before),
			forgetMembers: (userIds) => this.forgetMembers(userIds),
		};
	}

	async ingest(chatKey: ChatKey, events: InboundEvent[]): Promise<void> {
		this.ensureSchema();
		this.rememberChat(chatKey);
		const now = Date.now();
		for (const ev of events) this.ingestOne(ev, now);
		this.setTimer({ job: null, kind: "process" }, now);
		await this.schedule();
	}

	/**
	 * `audience` is the send tool the agent reached for. line2bot knows who actually
	 * asked, so a request from anyone but the owner is turned away here rather than
	 * trusted to the agent's own rules. Nothing is written before the check, so a
	 * turned-away call leaves the job exactly as deliverable as it was.
	 */
	async deliverAnswer(ref: JobRef, principal: LineUserId, audience: Audience, answer: AgentAnswer): Promise<DeliverResult> {
		this.ensureSchema();
		const found = this.jobByRef(ref);
		if (!found) return { status: "rejected", reason: "unknown_request" };
		if (found.ownerId !== principal) return { status: "rejected", reason: "not_owner" };
		if (audienceOf(found.requester) !== audience) return { status: "rejected", reason: "wrong_tool" };
		const owner = await this.deps.store.getUser(principal);
		const job = this.jobByRef(ref);
		if (!job) return { status: "rejected", reason: "unknown_request" };
		if (!owner || owner.status !== "active") {
			await this.runAndSchedule(this.apply(job.id, { e: "cancel", reason: "owner_blocked" }));
			return { status: "rejected", reason: "owner_blocked" };
		}
		switch (job.state.s) {
			case "ready":
			case "delivered":
				return { status: "duplicate" };
			case "failed":
				return { status: "rejected", reason: job.state.reason };
			case "selecting":
			case "expired":
				return { status: "rejected", reason: job.state.s };
		}
		this.recordExchange(job, answer);
		await this.runAndSchedule(this.apply(job.id, { e: "answer", answer }));
		return this.loadJob(job.id)?.state.s === "delivered" ? { status: "delivered" } : { status: "queued_for_pickup" };
	}

	async readRequest(ref: JobRef, principal: LineUserId): Promise<RequestView | null> {
		this.ensureSchema();
		const job = this.jobByRef(ref);
		if (!job || job.ownerId !== principal) return null;
		const owner = job.request && (await this.ownerStillIn(job, principal)) ? await this.deps.store.getUser(principal) : null;
		const prompt = owner && job.request ? await jobPrompt(this.deps.store, job, owner, job.request, this.exchanges(principal, job.createdAt)) : null;
		return { prompt, state: job.state.s };
	}

	async pendingRequests(principal: LineUserId): Promise<PendingRequest[]> {
		this.ensureSchema();
		const waiting = this.allJobs().flatMap((job) => (job.ownerId === principal && job.state.s === "waiting" && job.request ? [{ job, request: job.request }] : []));
		const owner = waiting.length > 0 ? await this.deps.store.getUser(principal) : null;
		if (!owner) return [];
		const listed = await Promise.all(
			waiting.map(async ({ job, request }) =>
				(await this.ownerStillIn(job, principal))
					? [{ ref: job.ref, prompt: await jobPrompt(this.deps.store, job, owner, request, this.exchanges(principal, job.createdAt)), createdAt: job.createdAt }]
					: [],
			),
		);
		return listed.flat();
	}

	private async ownerStillIn(job: Job, owner: LineUserId): Promise<boolean> {
		return job.origin.kind !== "group" || (await this.deps.line.memberExists(job.origin.groupId, owner)) === true;
	}

	async createTestJob(owner: LineUserId): Promise<JobRef | null> {
		this.ensureSchema();
		if (!isLinked(await this.deps.store.getUser(owner))) return null;
		this.rememberChat(dmChatKey(owner));
		const job = this.newJob({ origin: { kind: "miniapp" }, requester: { kind: "owner" }, request: { text: TEST_REQUEST }, candidates: [owner], tapAuthority: "requester" });
		await this.runAndSchedule(this.apply(job.id, { e: "selected", owner, window: null }));
		return job.ref;
	}

	async readTestJob(ref: JobRef, owner: LineUserId): Promise<TestJobView | null> {
		this.ensureSchema();
		const found = this.jobByRef(ref);
		if (!found || found.ownerId !== owner || found.origin.kind !== "miniapp") return null;
		this.apply(found.id, { e: "viewed" });
		const st = this.loadJob(found.id)?.state ?? { s: "expired" };
		if (st.s === "ready" || st.s === "delivered") return { state: st.s, answer: st.answer };
		if (st.s === "failed") return { state: st.s, reason: st.reason };
		return { state: st.s };
	}

	async cancelBySource(messageId: LineMessageId): Promise<void> {
		this.ensureSchema();
		await this.runAndSchedule(this.cancelSource(messageId));
	}

	async purge(): Promise<void> {
		await this.ctx.storage.deleteAlarm();
		await this.ctx.storage.deleteAll();
		this.schemaReady = false;
		this.purged = true;
	}

	async alarm(): Promise<void> {
		this.ensureSchema();
		for (;;) {
			const due = this.nextDueTimer(Date.now());
			if (!due) break;
			try {
				await this.fire(due.timer);
			} catch (err) {
				console.error("timer failed", due.timer.kind, err);
			}
			if (this.purged) return;
			this.clearTimer(due.timer, due.at);
		}
		await this.schedule();
	}

	private ensureSchema(): void {
		this.purged = false;
		if (this.schemaReady) return;
		this.sql.exec(SCHEMA_SQL);
		this.schemaReady = true;
	}

	private async runAndSchedule(work: Work[]): Promise<void> {
		await this.schedule();
		await run(this.core, this.deps, work);
		if (!this.purged) await this.schedule();
	}

	private rememberChat(chatKey: ChatKey): void {
		this.sql.exec("INSERT OR IGNORE INTO meta (key, value, expires_at) VALUES ('chat_key', ?, NULL)", chatKey);
	}

	private chatKey(): ChatKey | null {
		const row = this.sql.exec("SELECT value FROM meta WHERE key = 'chat_key'").toArray()[0];
		const value = row?.value;
		return typeof value === "string" ? parseChatKey(value) : null;
	}

	private ingestOne(ev: InboundEvent, now: number): void {
		if (this.sql.exec("SELECT 1 FROM events WHERE webhook_event_id = ?", ev.id).toArray().length > 0) return;
		const hardExpiry = Math.min(now + TOKEN_HARD_MS, ev.timestamp + REDELIVERY_LIMIT_MS);
		const tokenUsable = ev.replyToken !== null && hardExpiry - now >= TOKEN_MIN_LEFT_MS;
		const keep = this.worthKeeping(ev, tokenUsable);
		this.sql.exec(
			"INSERT INTO events (webhook_event_id, body, timestamp, received_at, expires_at) VALUES (?, ?, ?, ?, ?)",
			ev.id,
			keep ? JSON.stringify(ev) : null,
			ev.timestamp,
			now,
			now + EVENT_TTL_MS,
		);
		this.ensureSweep(now + EVENT_TTL_MS);
		if (!keep || !tokenUsable || ev.replyToken === null) return;
		this.ledger.insert({
			token: ev.replyToken,
			quoteToken: ev.t === "text" ? ev.quoteToken : null,
			eventId: ev.id,
			useBy: Math.min(now + this.config.replyWindowMs, hardExpiry - TOKEN_MIN_LEFT_MS),
			hardExpiry,
			expiresAt: now + EVENT_TTL_MS,
		});
	}

	private worthKeeping(ev: InboundEvent, tokenUsable: boolean): boolean {
		if (ev.t !== "text" && ev.t !== "postback") return true;
		if (!tokenUsable) return false;
		if (ev.t === "text" && ev.chat.kind === "group" && !ev.mentioned && ev.quotedMessageId !== null) {
			return this.jobByBotMessage(ev.quotedMessageId) !== null;
		}
		return true;
	}

	private async fire(timer: ChatTimer): Promise<void> {
		if (timer.job === null) {
			if (timer.kind === "process") await this.processEvents();
			else this.sweep(Date.now());
			return;
		}
		const events: Record<Exclude<TimerKind, "dispatch">, JobEvent> = {
			deadline: { e: "deadline" },
			answerTimeout: { e: "answerTimeout" },
			ttl: { e: "ttl" },
		};
		const work: Work[] = timer.kind === "dispatch" ? this.dispatchWork(this.loadJob(timer.job)) : this.apply(timer.job, events[timer.kind]);
		await run(this.core, this.deps, work);
	}

	private async processEvents(): Promise<void> {
		for (;;) {
			const row = this.sql.exec("SELECT webhook_event_id, body FROM events WHERE body IS NOT NULL ORDER BY timestamp, received_at LIMIT 1").toArray()[0];
			if (!row) return;
			const { id, event } = parsePendingEvent(row);
			try {
				await this.handle(id, event);
			} catch (err) {
				console.error("event failed", event.t, err);
			}
			if (this.purged) return;
			this.consumeEvent(id);
		}
	}

	private async handle(eventId: string, ev: InboundEvent): Promise<void> {
		const { store } = this.deps;
		const now = Date.now();
		switch (ev.t) {
			case "text":
				return this.onText(eventId, ev);
			case "postback":
				return this.onPostback(eventId, ev);
			case "follow":
				await store.setUserStatus(ev.userId, "active", now);
				return this.replyToEvent(eventId, "guide", { kind: "welcome" });
			case "unfollow":
				return store.setUserStatus(ev.userId, "blocked", now);
			case "join":
				this.sql.exec("INSERT OR REPLACE INTO meta (key, value, expires_at) VALUES ('notice_shown_at', ?, ?)", String(now), now + NOTICE_TTL_MS);
				this.ensureSweep(now + NOTICE_TTL_MS);
				return this.replyToEvent(eventId, "notice", { kind: "join" });
			case "leave":
				await store.deleteGroupLinks(ev.groupId);
				await store.deleteJobRefsOf(this.core.chatId);
				return this.purge();
			case "memberLeft":
				for (const userId of ev.userIds) await store.deleteLink(ev.groupId, userId);
				return run(this.core, this.deps, this.forgetMembers(ev.userIds));
			case "unsend":
				return run(this.core, this.deps, this.cancelSource(ev.messageId));
		}
	}

	private async replyToEvent(eventId: string, purpose: TokenPurpose, body: ReplyBody): Promise<void> {
		const token = this.ledger.forEvent(eventId);
		if (token) await run(this.core, this.deps, this.claimReply(token.id, purpose, body, false));
	}

	private async onText(eventId: string, ev: Extract<InboundEvent, { t: "text" }>): Promise<void> {
		const token = this.ledger.forEvent(eventId);
		if (!token) return;
		const { store } = this.deps;
		const request: JobRequest = { text: ev.text, sourceMessageId: ev.messageId };
		if (ev.chat.kind === "dm") {
			const sender = ev.chat.userId;
			const user = await store.getUser(sender);
			const links = isLinked(user) ? [{ userId: sender, botName: user.botName }] : [];
			const decision = decide({ via: "dm", sender, senderLinked: isLinked(user) });
			return this.act(decision, { eventId, token, origin: { kind: "dm" }, sender, links, request, parent: null });
		}
		const { groupId } = ev.chat;
		const sender = ev.sender;
		const now = Date.now();
		let capRejected = false;
		if (ev.mentioned && sender && isLinked(await store.getUser(sender))) {
			capRejected = (await store.registerLink(groupId, sender, now)) === "capped";
		}
		const links = await store.activeLinks(groupId, now);
		const parent = ev.quotedMessageId === null ? null : this.jobByBotMessage(ev.quotedMessageId);
		const input: RoutingInput =
			ev.quotedMessageId === null
				? { via: "mention", sender, links, capRejected }
				: {
						via: "quote",
						quoted: parent?.ownerId ? { jobRef: parent.ref, ownerId: parent.ownerId } : null,
						mentioned: ev.mentioned,
						sender,
						links,
						capRejected,
					};
		return this.act(decide(input), { eventId, token, origin: { kind: "group", groupId }, sender, links, request, parent });
	}

	private async onPostback(eventId: string, ev: Extract<InboundEvent, { t: "postback" }>): Promise<void> {
		const token = this.ledger.forEvent(eventId);
		const data = decodePostback(ev.data);
		if (!token || !data) return;
		const { store } = this.deps;
		const job = this.loadJob(data.job);
		let links: ActiveLink[] = [];
		let origin: Origin = { kind: "dm" };
		let sender = ev.sender;
		if (ev.chat.kind === "dm") {
			sender = ev.chat.userId;
			const user = await store.getUser(sender);
			if (isLinked(user)) links = [{ userId: sender, botName: user.botName }];
		} else {
			origin = { kind: "group", groupId: ev.chat.groupId };
			if (data.k !== "pk") links = await store.activeLinks(ev.chat.groupId, Date.now());
		}
		const decision = decide({ via: "postback", data, tapper: sender, job, links });
		const request: JobRequest = { text: decision.d === "dispatch" && decision.button ? decision.button.label : "" };
		return this.act(decision, { eventId, token, origin, sender, links, request, parent: job });
	}

	private async act(decision: RoutingDecision, turn: Turn): Promise<void> {
		const { token } = turn;
		const window = { token: token.id, deadlineAt: token.useBy };
		let work: Work[] = [];
		switch (decision.d) {
			case "ignore":
				return;
			case "guide":
				work = this.claimReply(token.id, "guide", { kind: "guide", where: turn.origin.kind === "group" ? "group" : "dm" }, decision.capNotice);
				break;
			case "stale":
				work = this.claimReply(token.id, "notice", { kind: "stale" }, false);
				break;
			case "pickup":
				work = this.apply(decision.job, { e: "pickup", token: token.id });
				break;
			case "select":
				work = this.apply(decision.job, { e: "selected", owner: decision.owner, window });
				break;
			case "dispatch": {
				if (decision.capNotice) this.ledger.flagCapNotice(token.id);
				const parentAnswer = turn.parent && (turn.parent.state.s === "ready" || turn.parent.state.s === "delivered") ? turn.parent.state.answer : null;
				const request: JobRequest = { ...turn.request };
				if (decision.parentRef) request.parentRef = decision.parentRef;
				if (decision.parentRef && parentAnswer) request.parentExcerpt = excerpt(parentAnswer.text);
				if (decision.button) request.button = decision.button;
				const job = this.newJob({ origin: turn.origin, requester: this.requester(turn), request, candidates: [decision.owner], tapAuthority: "requester" });
				work = this.apply(job.id, { e: "selected", owner: decision.owner, window });
				break;
			}
			case "choose": {
				const job = this.newJob({ origin: turn.origin, requester: this.requester(turn), request: turn.request, candidates: decision.candidates, tapAuthority: decision.tapAuthority });
				const names = decision.candidates.flatMap((id) => turn.links.filter((l) => l.userId === id).map((l) => l.botName));
				work = this.claimReply(token.id, "chooser", { kind: "chooser", job: job.id, names }, decision.capNotice);
				break;
			}
		}
		this.consumeEvent(turn.eventId);
		await run(this.core, this.deps, work);
	}

	private consumeEvent(eventId: string): void {
		this.sql.exec("UPDATE events SET body = NULL WHERE webhook_event_id = ?", eventId);
	}

	private requester(turn: Turn): Requester {
		return requesterFor(
			turn.sender,
			turn.links.find((l) => l.userId === turn.sender),
		);
	}

	private newJob(args: Pick<Parameters<typeof createJob>[0], "origin" | "requester" | "request" | "candidates" | "tapAuthority">): Job {
		const now = Date.now();
		const { job, effects } = createJob({ ...args, id: newJobId(now), ref: newJobRef(), now });
		this.saveJob(job);
		this.commitEffects(job, effects);
		return job;
	}

	private apply(id: JobId, ev: JobEvent): Work[] {
		const job = this.loadJob(id);
		if (!job) return [];
		const now = Date.now();
		const tokenOpen = job.windowToken !== null && this.ledger.isOpen(job.windowToken, now);
		const result = transition(job, ev, { now, tokenOpen });
		if (result.job !== job) this.saveJob(result.job);
		return this.commitEffects(result.job, result.effects);
	}

	private commitEffects(job: Job, effects: Effect[]): Work[] {
		const work: Work[] = [];
		for (const fx of effects) {
			switch (fx.fx) {
				case "timer":
					this.setTimer({ job: fx.job, kind: fx.kind }, fx.at);
					break;
				case "dispatch":
					work.push(...this.dispatchWork(job));
					break;
				case "dropRef":
					work.push({ w: "dropRef", ref: fx.ref });
					break;
				case "reply":
					work.push(...this.claimReply(fx.token, fx.purpose, { kind: "job", purpose: fx.purpose, job, token: fx.token }, false));
					break;
			}
		}
		return work;
	}

	private claimReply(tokenId: TokenRowId, purpose: TokenPurpose, body: ReplyBody, capNotice: boolean): Work[] {
		const now = Date.now();
		const claimed = this.ledger.claim(tokenId, purpose, now);
		if (!claimed) return [];
		const self = body.kind === "job" ? body.job.id : null;
		const orphans = this.allJobs()
			.filter((job) => job.id !== self && isOrphan(job, job.windowToken !== null && this.ledger.isOpen(job.windowToken, now)))
			.slice(0, ORPHANS_MAX);
		const plan = { ...claimed, capNotice: claimed.capNotice || capNotice, body, firstUseNotice: this.takeFirstUseNotice(now), orphans };
		return [{ w: "reply", plan }];
	}

	private takeFirstUseNotice(now: number): boolean {
		if (!this.chatKey()?.startsWith("g:")) return false;
		const shown = this.sql.exec("SELECT 1 FROM meta WHERE key = 'notice_shown_at' AND expires_at > ?", now).toArray().length > 0;
		if (shown) return false;
		this.sql.exec("INSERT OR REPLACE INTO meta (key, value, expires_at) VALUES ('notice_shown_at', ?, ?)", String(now), now + NOTICE_TTL_MS);
		this.ensureSweep(now + NOTICE_TTL_MS);
		return true;
	}

	private forgetMembers(userIds: readonly LineUserId[]): Work[] {
		for (const userId of userIds) {
			this.keepThread(userId, null);
			this.sql.exec("DELETE FROM exchanges WHERE owner_id = ?1 OR requester_id = ?1", userId);
		}
		const leavers = new Set<string>(userIds);
		return this.allJobs().flatMap((job) => {
			if (leavers.has(job.ownerId ?? "")) return this.apply(job.id, { e: "memberGone", reason: "owner_left" });
			if (leavers.has(requesterUserId(job) ?? "")) return this.apply(job.id, { e: "memberGone", reason: "requester_left" });
			return [];
		});
	}

	private cancelSource(messageId: LineMessageId): Work[] {
		this.sql.exec("DELETE FROM exchanges WHERE source_message_id = ?", messageId);
		const work: Work[] = [];
		for (const job of this.allJobs()) {
			if (job.request?.sourceMessageId !== messageId) continue;
			if (isActive(job)) work.push(...this.apply(job.id, { e: "cancel", reason: "unsent" }));
			else this.saveJob(scrubRequest(job));
		}
		return work;
	}

	private loadJob(id: JobId): Job | null {
		const row = this.sql.exec("SELECT body FROM jobs WHERE id = ?", id).toArray()[0];
		return row ? parseJob(row) : null;
	}

	private jobByRef(ref: JobRef): Job | null {
		const row = this.sql.exec("SELECT body FROM jobs WHERE ref = ?", ref).toArray()[0];
		return row ? parseJob(row) : null;
	}

	private jobByBotMessage(messageId: LineMessageId): Job | null {
		const row = this.sql.exec("SELECT job_id FROM bot_messages WHERE line_message_id = ? AND expires_at > ?", messageId, Date.now()).toArray()[0];
		return row ? this.loadJob(parseBotMessageRow(row).job_id) : null;
	}

	private allJobs(): Job[] {
		return this.sql
			.exec("SELECT body FROM jobs ORDER BY id")
			.toArray()
			.map((row) => parseJob(row));
	}

	private saveJob(job: Job): void {
		if (job.state.s === "expired") {
			this.sql.exec("DELETE FROM jobs WHERE id = ?", job.id);
			this.sql.exec("DELETE FROM timers WHERE job_id = ?", job.id);
			return;
		}
		this.sql.exec("INSERT OR REPLACE INTO jobs (id, ref, body, expires_at) VALUES (?, ?, ?, ?)", job.id, job.ref, JSON.stringify(job), job.expiresAt);
		if (job.state.s !== "dispatching") this.sql.exec("DELETE FROM timers WHERE job_id = ? AND kind = 'dispatch'", job.id);
	}

	private dispatchWork(job: Job | null): Work[] {
		if (job?.state.s !== "dispatching") return [];
		this.setTimer({ job: job.id, kind: "dispatch" }, Date.now() + DISPATCH_LEASE_MS);
		return [{ w: "dispatch", job: job.id }];
	}

	private recordBotMessages(sent: { messageId: LineMessageId; job: JobId }[]): void {
		const expiresAt = Date.now() + BOT_MESSAGE_TTL_MS;
		for (const { messageId, job } of sent) {
			this.sql.exec("INSERT OR REPLACE INTO bot_messages (line_message_id, job_id, expires_at) VALUES (?, ?, ?)", messageId, job, expiresAt);
		}
		if (sent.length > 0) this.ensureSweep(expiresAt);
	}

	private thread(owner: LineUserId): AgentThread | null {
		const row = this.sql.exec("SELECT body FROM threads WHERE owner_id = ? AND expires_at > ?", owner, Date.now()).toArray()[0];
		return row ? parseThreadRow(row) : null;
	}

	private keepThread(owner: LineUserId, thread: AgentThread | null): void {
		if (!thread) {
			this.sql.exec("DELETE FROM threads WHERE owner_id = ?", owner);
			return;
		}
		const expiresAt = Date.now() + THREAD_IDLE_MS;
		this.sql.exec("INSERT OR REPLACE INTO threads (owner_id, body, expires_at) VALUES (?, ?, ?)", owner, JSON.stringify(thread), expiresAt);
		this.ensureSweep(expiresAt);
	}

	private recordExchange(job: Job, answer: AgentAnswer): void {
		if (!job.request || !job.ownerId || job.origin.kind === "miniapp") return;
		const now = Date.now();
		const expiresAt = now + EXCHANGE_TTL_MS;
		this.sql.exec(
			`INSERT OR REPLACE INTO exchanges (job_id, owner_id, requester_id, source_message_id, request, answer, created_at, expires_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			job.id,
			job.ownerId,
			requesterUserId(job),
			job.request.sourceMessageId ?? null,
			excerpt(job.request.text),
			excerpt(answer.text),
			now,
			expiresAt,
		);
		this.sql.exec(
			`DELETE FROM exchanges WHERE owner_id = ?1 AND job_id NOT IN
			 (SELECT job_id FROM exchanges WHERE owner_id = ?1 ORDER BY created_at DESC, job_id DESC LIMIT ?2)`,
			job.ownerId,
			RECENT_EXCHANGES_MAX,
		);
		this.ensureSweep(expiresAt);
	}

	private exchanges(owner: LineUserId, before: number): Exchange[] {
		return this.sql
			.exec(
				"SELECT request, answer FROM exchanges WHERE owner_id = ? AND created_at < ? AND expires_at > ? ORDER BY created_at DESC, job_id DESC LIMIT ?",
				owner,
				before,
				Date.now(),
				RECENT_EXCHANGES_MAX,
			)
			.toArray()
			.map((row) => parseExchangeRow(row))
			.reverse();
	}

	private setTimer(timer: ChatTimer, at: number): void {
		this.sql.exec(
			"INSERT INTO timers (job_id, kind, at) VALUES (?, ?, ?) ON CONFLICT (job_id, kind) DO UPDATE SET at = excluded.at",
			timer.job ?? CHAT_TIMER_JOB,
			timer.kind,
			at,
		);
	}

	private ensureSweep(at: number): void {
		this.sql.exec(
			"INSERT INTO timers (job_id, kind, at) VALUES (?, 'sweep', ?) ON CONFLICT (job_id, kind) DO UPDATE SET at = MIN(at, excluded.at)",
			CHAT_TIMER_JOB,
			at,
		);
	}

	private clearTimer(timer: ChatTimer, at: number): void {
		this.sql.exec("DELETE FROM timers WHERE job_id = ? AND kind = ? AND at = ?", timer.job ?? CHAT_TIMER_JOB, timer.kind, at);
	}

	private nextDueTimer(now: number): { timer: ChatTimer; at: number } | null {
		const row = this.sql.exec("SELECT job_id, kind, at FROM timers WHERE at <= ? ORDER BY at LIMIT 1", now).toArray()[0];
		return row ? parseTimerRow(row) : null;
	}

	private nextExpiry(): number | null {
		const mins = EXPIRING_TABLES.flatMap((table) => parseMin(this.sql.exec(`SELECT MIN(expires_at) AS at FROM ${table}`).toArray()[0]) ?? []);
		return mins.length > 0 ? Math.min(...mins) : null;
	}

	private sweep(now: number): void {
		for (const table of EXPIRING_TABLES) this.sql.exec(`DELETE FROM ${table} WHERE expires_at <= ?`, now);
		const next = this.nextExpiry();
		if (next !== null) this.setTimer({ job: null, kind: "sweep" }, next);
	}

	private async schedule(): Promise<void> {
		const next = parseMin(this.sql.exec("SELECT MIN(at) AS at FROM timers").toArray()[0]);
		if (next === null) {
			const jobs = parseCount(this.sql.exec("SELECT COUNT(*) AS n FROM jobs").toArray()[0]);
			if (jobs > 0 || this.nextExpiry() !== null) return;
			await this.purge();
			return;
		}
		if ((await this.ctx.storage.getAlarm()) !== next) await this.ctx.storage.setAlarm(next);
	}
}
