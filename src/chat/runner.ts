import { type AgentRegistry, type AgentThread, type WakeResult, wakeAgent } from "../agents/adapter.ts";
import type { Config } from "../config.ts";
import type { BotName, JobId, JobRef, LineMessageId, LineUserId, TokenRowId } from "../domain/ids.ts";
import { requesterUserId } from "../domain/job.ts";
import {
	answerMessages,
	capNoticeMessage,
	chooserMessage,
	failureMessage,
	firstUseNoticeMessage,
	guideMessage,
	joinMessages,
	type LineMessage,
	orphanMessage,
	pendingMessage,
	REPLY_MESSAGES_MAX,
	staleMessage,
	welcomeMessage,
} from "../domain/messages.ts";
import { type Exchange, renderMuseMail, renderPrompt } from "../domain/prompt.ts";
import type { AgentKind, Job, JobEvent, JobReplyPurpose, JobRequest, UserSettings } from "../domain/types.ts";
import type { LineApi } from "../line/api.ts";
import { zConnectionFailure } from "../schemas.ts";
import type { D1Store } from "../store/d1.ts";
import type { Claimed } from "./ledger.ts";

export type ReplyBody =
	| { kind: "job"; purpose: JobReplyPurpose; job: Job; token: TokenRowId }
	| { kind: "chooser"; job: JobId; names: BotName[] }
	| { kind: "guide"; where: "dm" | "group" }
	| { kind: "stale" }
	| { kind: "welcome" }
	| { kind: "join" };

export type ReplyPlan = Claimed & { body: ReplyBody; firstUseNotice: boolean; orphans: Job[] };

export type Work = { w: "reply"; plan: ReplyPlan } | { w: "dispatch"; job: JobId } | { w: "dropRef"; ref: JobRef };

export interface ChatCore {
	readonly chatId: string;
	job(id: JobId): Job | null;
	apply(id: JobId, ev: JobEvent): Work[];
	recordBotMessages(sent: { messageId: LineMessageId; job: JobId }[]): void;
	thread(owner: LineUserId): AgentThread | null;
	keepThread(owner: LineUserId, thread: AgentThread | null): void;
	exchanges(owner: LineUserId, before: number): Exchange[];
	forgetMembers(userIds: readonly LineUserId[]): Work[];
}

export type Deps = { config: Config; line: LineApi; store: D1Store; agents: AgentRegistry };

const LOADING_SECONDS = 60;

export async function run(core: ChatCore, deps: Deps, initial: Work[]): Promise<void> {
	const queue = [...initial];
	for (let item = queue.shift(); item; item = queue.shift()) {
		try {
			queue.push(...(await step(core, deps, item)));
		} catch (err) {
			console.error("chat work failed", item.w, err);
		}
	}
}

function step(core: ChatCore, deps: Deps, item: Work): Promise<Work[]> {
	switch (item.w) {
		case "reply":
			return sendReply(core, deps, item.plan);
		case "dispatch":
			return dispatch(core, deps, item.job);
		case "dropRef":
			return deps.store.deleteJobRef(item.ref).then(() => []);
	}
}

async function botNameOf(store: D1Store, userId: LineUserId | null): Promise<BotName | null> {
	const user = userId ? await store.getUser(userId) : null;
	return user?.botName ?? null;
}

type Tagged = { message: LineMessage; job: JobId | null };

async function jobMessages(deps: Deps, purpose: JobReplyPurpose, job: Job, quoteToken: string | null): Promise<LineMessage[]> {
	const botName = await botNameOf(deps.store, job.ownerId);
	const base = deps.config.publicBaseUrl;
	const st = job.state;
	if (purpose === "pending") return [pendingMessage(job.id, botName, base)];
	if (st.s === "failed") return [failureMessage(st.reason, botName, { baseUrl: base, appUrl: deps.config.appUrl, toOwner: job.requester.kind === "owner" })];
	if (st.s === "delivered" || st.s === "ready") {
		return answerMessages({ job: job.id, answer: st.answer, botName, baseUrl: base, quoteToken: purpose === "answer" ? quoteToken : null });
	}
	return [];
}

async function bodyMessages(deps: Deps, plan: ReplyPlan): Promise<Tagged[]> {
	const { body } = plan;
	const untagged = (messages: LineMessage[]) => messages.map((message) => ({ message, job: null }));
	switch (body.kind) {
		case "job":
			return (await jobMessages(deps, body.purpose, body.job, plan.quoteToken)).map((message) => ({ message, job: body.job.id }));
		case "chooser":
			return untagged([chooserMessage(body.job, body.names)]);
		case "guide":
			return untagged([guideMessage(body.where, deps.config.appUrl)]);
		case "stale":
			return untagged([staleMessage()]);
		case "welcome":
			return untagged([welcomeMessage(deps.config.appUrl, deps.config.publicBaseUrl)]);
		case "join":
			return untagged(joinMessages());
	}
}

async function sendReply(core: ChatCore, deps: Deps, plan: ReplyPlan): Promise<Work[]> {
	const tagged = await bodyMessages(deps, plan);
	if (plan.capNotice) tagged.push({ message: capNoticeMessage(), job: null });
	if (plan.firstUseNotice) tagged.push({ message: firstUseNoticeMessage(), job: null });
	const shown: JobId[] = [];
	for (const orphan of plan.orphans) {
		if (tagged.length >= REPLY_MESSAGES_MAX) break;
		tagged.push({ message: orphanMessage(orphan.id, await botNameOf(deps.store, orphan.ownerId), deps.config.publicBaseUrl), job: orphan.id });
		shown.push(orphan.id);
	}
	if (Date.now() >= plan.hardExpiry) return [];
	const result = await deps.line.reply(plan.token, tagged.map((t) => t.message));
	if (!result.ok) return [];
	const sent: { messageId: LineMessageId; job: JobId }[] = [];
	result.sentMessageIds.forEach((messageId, i) => {
		const job = tagged[i]?.job;
		if (job) sent.push({ messageId, job });
	});
	core.recordBotMessages(sent);
	const { body } = plan;
	const work = shown.flatMap((id) => core.apply(id, { e: "pickupShown" }));
	if (body.kind === "job" && body.purpose === "answer") work.push(...core.apply(body.job.id, { e: "answerShown", token: body.token }));
	if (body.kind === "job" && body.purpose === "pending") work.push(...core.apply(body.job.id, { e: "pickupShown" }));
	return work;
}

async function dispatch(core: ChatCore, deps: Deps, id: JobId): Promise<Work[]> {
	const job = core.job(id);
	if (!job || job.state.s !== "dispatching" || !job.ownerId || !job.request) return [];
	const owner = await deps.store.getUser(job.ownerId);
	if (!owner || owner.status !== "active") return core.apply(id, { e: "dispatchFail", reason: "owner_blocked" });
	const stored = await deps.store.getConnection(owner.userId);
	if (!stored) return core.apply(id, { e: "dispatchFail", reason: "wake_rejected" });
	const { conn, revision } = stored;
	const gate = await groupGate(core, deps, job, owner.userId);
	if (gate) return gate;
	await deps.store.putJobRef({ ref: job.ref, chatId: core.chatId, ownerId: owner.userId, createdAt: job.createdAt, expiresAt: job.expiresAt });
	if (job.origin.kind === "dm") await deps.line.loading(owner.userId, LOADING_SECONDS).catch(() => undefined);
	const prompt = await jobPrompt(deps.store, job, owner, job.request, core.exchanges(owner.userId, job.createdAt), conn.kind);
	const threaded = job.origin.kind !== "miniapp";
	const thread = threaded ? core.thread(owner.userId) : null;
	const result = await wakeAgent(deps.agents, conn.kind, conn, { ref: job.ref, prompt, origin: job.origin.kind, thread }).catch((err): WakeResult => {
		console.error("wake threw", conn.kind, err);
		return { ok: false, retry: true };
	});
	if (!result.ok) {
		if (result.retry) return core.apply(id, { e: "dispatchRetry", reason: "dispatch_exhausted" });
		const work = core.apply(id, { e: "dispatchFail", reason: result.reason });
		const reason = zConnectionFailure.safeParse(result.reason);
		if (reason.success) await deps.store.recordWakeFailure(owner.userId, revision, { reason: reason.data, at: Date.now() }).catch(logStoreError);
		return work;
	}
	if (threaded) core.keepThread(owner.userId, result.thread);
	const work = core.apply(id, { e: "dispatchOk", runRef: result.runRef, answerBy: Date.now() + deps.agents[conn.kind].answerTimeoutMs });
	await deps.store.clearWakeFailure(owner.userId, revision).catch(logStoreError);
	return work;
}

function logStoreError(err: unknown): void {
	console.error("wake failure not recorded", err);
}

async function groupGate(core: ChatCore, deps: Deps, job: Job, ownerId: LineUserId): Promise<Work[] | null> {
	if (job.origin.kind !== "group") return null;
	const { groupId } = job.origin;
	const link = await deps.store.getLink(groupId, ownerId, Date.now());
	if (!link?.enabled) return core.apply(job.id, { e: "dispatchFail", reason: "owner_unlinked" });
	const people = [ownerId];
	const requester = requesterUserId(job);
	if (requester && requester !== ownerId) people.push(requester);
	for (const userId of people) {
		const present = await deps.line.memberExists(groupId, userId);
		if (present === null) return core.apply(job.id, { e: "dispatchRetry", reason: "member_unknown" });
		if (!present) {
			await deps.store.deleteLink(groupId, userId);
			return core.forgetMembers([userId]);
		}
		await deps.store.touchLink(groupId, userId, Date.now());
	}
	return null;
}

/** Grok Bot's routine reads the instructions with the request; Muse only takes a record of it (renderMuseMail). */
export async function jobPrompt(store: D1Store, job: Job, owner: UserSettings, request: JobRequest, recent: Exchange[], kind: AgentKind): Promise<string> {
	const link = job.origin.kind === "group" ? await store.getLink(job.origin.groupId, owner.userId, Date.now()) : null;
	const input = { ref: job.ref, owner, requester: job.requester, origin: job.origin, request, groupPrompt: link?.groupPrompt ?? null, recent, receivedAt: job.createdAt };
	return kind === "muse" ? renderMuseMail(input) : renderPrompt(input);
}
