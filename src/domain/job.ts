import type { JobId, JobRef, LineUserId } from "./ids.ts";
import type { ActiveLink, Effect, FailReason, Job, JobEvent, JobRequest, Origin, Requester } from "./types.ts";

export const JOB_TTL_MS = 24 * 60 * 60 * 1000;
export const DISPATCH_RETRY_DELAYS_MS: readonly number[] = [5_000, 20_000, 60_000];

export type TransitionCtx = { now: number; tokenOpen: boolean };
export type Transition = { job: Job; effects: Effect[] };

export function requesterFor(sender: LineUserId | null, senderLink: ActiveLink | undefined): Requester {
	if (senderLink) return { kind: "linked", userId: senderLink.userId, botName: senderLink.botName };
	return { kind: "member", userId: sender };
}

export function requesterUserId(job: Job): LineUserId | null {
	return job.requester.kind === "owner" ? job.ownerId : job.requester.userId;
}

export function createJob(args: {
	id: JobId;
	ref: JobRef;
	origin: Origin;
	requester: Requester;
	request: JobRequest;
	candidates: LineUserId[];
	tapAuthority: "requester" | "anyone";
	now: number;
}): Transition {
	const expiresAt = args.now + JOB_TTL_MS;
	const job: Job = {
		id: args.id,
		ref: args.ref,
		origin: args.origin,
		requester: args.requester,
		ownerId: null,
		agent: null,
		request: args.request,
		windowToken: null,
		hasPickupButton: false,
		runRef: null,
		state: { s: "selecting", candidates: args.candidates, tapAuthority: args.tapAuthority },
		createdAt: args.now,
		expiresAt,
	};
	return { job, effects: [{ fx: "timer", job: job.id, kind: "ttl", at: expiresAt }] };
}

export function isActive(job: Job): boolean {
	const s = job.state.s;
	return s === "selecting" || s === "dispatching" || s === "waiting";
}

/** Handed to the agent, which has yet to answer. A job still choosing its owner is with nobody yet. */
export function awaitsAnswer(job: Job): boolean {
	const s = job.state.s;
	return s === "dispatching" || s === "waiting";
}

export function isOrphan(job: Job, tokenOpen: boolean): boolean {
	return job.state.s === "ready" && job.origin.kind !== "miniapp" && !job.hasPickupButton && !tokenOpen;
}

function fail(job: Job, reason: FailReason, ctx: TransitionCtx): Transition {
	const next: Job = { ...job, request: null, state: { s: "failed", reason } };
	if (!ctx.tokenOpen || job.windowToken === null) return { job: next, effects: [] };
	return { job: next, effects: [{ fx: "reply", token: job.windowToken, purpose: "failure", job: job.id }] };
}

function asOwnerIfSame(requester: Requester, owner: LineUserId): Requester {
	return requester.kind !== "owner" && requester.userId === owner ? { kind: "owner" } : requester;
}

export function transition(job: Job, ev: JobEvent, ctx: TransitionCtx): Transition {
	const same: Transition = { job, effects: [] };
	const st = job.state;
	switch (ev.e) {
		case "selected": {
			if (st.s !== "selecting") return same;
			const next: Job = {
				...job,
				ownerId: ev.owner.userId,
				agent: ev.owner.agent,
				requester: asOwnerIfSame(job.requester, ev.owner.userId),
				windowToken: ev.window?.token ?? null,
				state: { s: "dispatching", attempt: 0 },
			};
			const effects: Effect[] = [{ fx: "dispatch", job: job.id }];
			if (ev.window) effects.push({ fx: "timer", job: job.id, kind: "deadline", at: ev.window.deadlineAt });
			return { job: next, effects };
		}
		case "dispatchOk": {
			if (st.s !== "dispatching") return same;
			const effects: Effect[] = [{ fx: "timer", job: job.id, kind: "answerTimeout", at: ev.answerBy }];
			// An answer takes over a minute, longer than a group sits waiting in silence, so a
			// group hears at once that the AI has the request. A 1:1 chat shows the typing
			// animation instead, and waits out the reply window for the answer itself.
			if (job.origin.kind === "group" && ctx.tokenOpen && job.windowToken !== null) {
				effects.push({ fx: "reply", token: job.windowToken, purpose: "pending", job: job.id });
			}
			return { job: { ...job, runRef: ev.runRef, state: { s: "waiting", dispatchedAt: ctx.now } }, effects };
		}
		case "dispatchRetry": {
			if (st.s !== "dispatching") return same;
			const delay = DISPATCH_RETRY_DELAYS_MS[st.attempt];
			if (delay === undefined) return fail(job, ev.reason, ctx);
			return {
				job: { ...job, state: { s: "dispatching", attempt: st.attempt + 1 } },
				effects: [{ fx: "timer", job: job.id, kind: "dispatch", at: ctx.now + delay }],
			};
		}
		case "dispatchFail":
		case "cancel":
			return isActive(job) ? fail(job, ev.reason, ctx) : same;
		case "memberGone":
			return isActive(job) || st.s === "ready" ? fail(job, ev.reason, ctx) : same;
		case "answerTimeout":
			return isActive(job) ? fail(job, "no_answer", ctx) : same;
		case "answer": {
			if (st.s !== "dispatching" && st.s !== "waiting") return same;
			const ready: Job = { ...job, state: { s: "ready", answer: ev.answer } };
			if (!ctx.tokenOpen || job.windowToken === null) return { job: ready, effects: [] };
			return { job: ready, effects: [{ fx: "reply", token: job.windowToken, purpose: "answer", job: job.id }] };
		}
		case "deadline":
			if (st.s !== "dispatching" && st.s !== "waiting") return same;
			if (!ctx.tokenOpen || job.windowToken === null) return same;
			return { job, effects: [{ fx: "reply", token: job.windowToken, purpose: "pending", job: job.id }] };
		case "pickup":
			if (st.s === "ready") return { job, effects: [{ fx: "reply", token: ev.token, purpose: "answer", job: job.id }] };
			if (st.s === "delivered" || st.s === "failed") {
				return { job, effects: [{ fx: "reply", token: ev.token, purpose: "repeat", job: job.id }] };
			}
			if (isActive(job)) return { job, effects: [{ fx: "reply", token: ev.token, purpose: "stillPending", job: job.id }] };
			return same;
		case "answerShown":
			if (st.s !== "ready") return same;
			return { job: { ...job, request: null, state: { s: "delivered", answer: st.answer, via: ev.token === job.windowToken ? "inline" : "pickup" } }, effects: [] };
		case "pickupShown":
			return st.s === "ready" || isActive(job) ? { job: { ...job, hasPickupButton: true }, effects: [] } : same;
		case "viewed":
			if (st.s !== "ready" || job.origin.kind !== "miniapp") return same;
			return { job: { ...job, request: null, state: { s: "delivered", answer: st.answer, via: "miniapp" } }, effects: [] };
		case "ttl":
			if (st.s === "expired") return same;
			return { job: { ...job, request: null, state: { s: "expired" } }, effects: [{ fx: "dropRef", ref: job.ref }] };
	}
}

export function scrubRequest(job: Job): Job {
	return job.request === null ? job : { ...job, request: null };
}
