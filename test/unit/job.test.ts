import { describe, expect, it } from "vitest";
import type { TokenRowId } from "../../src/domain/ids.ts";
import { createJob, DISPATCH_RETRY_DELAYS_MS, isOrphan, JOB_TTL_MS, transition } from "../../src/domain/job.ts";
import type { ActiveLink, AgentAnswer, Effect, FailReason, Job, JobEvent, JobState } from "../../src/domain/types.ts";
import { A, B, botName, G, jobId, jobRef, tokenRow } from "./fixtures.ts";

const NOW = 1_000_000;
const T1 = tokenRow(1);
const T2 = tokenRow(2);
const LA: ActiveLink = { userId: A, botName: botName("A"), agent: "grok" };
const LB: ActiveLink = { userId: B, botName: botName("B"), agent: "muse" };
const ANSWER: AgentAnswer = { text: "金曜の19時はどうですか", buttons: [{ label: "賛成", value: "yes" }] };
const open = { now: NOW, tokenOpen: true };
const closed = { now: NOW, tokenOpen: false };

function selecting(): Job {
	return createJob({
		id: jobId("A"),
		ref: jobRef("a"),
		origin: { kind: "group", groupId: G },
		requester: { kind: "member", userId: B },
		request: { text: "お店も探して" },
		candidates: [A, B],
		tapAuthority: "requester",
		now: NOW,
	}).job;
}

function inState(state: JobState, windowToken: TokenRowId | null = T1): Job {
	return { ...selecting(), ownerId: A, agent: "grok", windowToken, state };
}

const replies = (effects: Effect[]) => effects.filter((f) => f.fx === "reply");

describe("createJob", () => {
	it("starts in selecting and schedules the 24h ttl", () => {
		const { job, effects } = createJob({
			id: jobId("A"),
			ref: jobRef("a"),
			origin: { kind: "dm" },
			requester: { kind: "member", userId: A },
			request: { text: "hi" },
			candidates: [A],
			tapAuthority: "requester",
			now: NOW,
		});
		expect(job.state.s).toBe("selecting");
		expect(effects).toEqual([{ fx: "timer", job: job.id, kind: "ttl", at: NOW + JOB_TTL_MS }]);
	});
});

describe("transition table", () => {
	it("selecting + selected -> dispatching with dispatch and the deadline timer, fixing the owner's AI", () => {
		const { job, effects } = transition(selecting(), { e: "selected", owner: LA, window: { token: T2, deadlineAt: NOW + 50_000 } }, open);
		expect(job.state).toEqual({ s: "dispatching", attempt: 0 });
		expect(job.ownerId).toBe(A);
		expect(job.agent).toBe("grok");
		expect(job.windowToken).toBe(T2);
		expect(effects).toEqual([
			{ fx: "dispatch", job: job.id },
			{ fx: "timer", job: job.id, kind: "deadline", at: NOW + 50_000 },
		]);
	});

	it("selected turns the requester into the owner when they pick their own bot", () => {
		const { job } = transition(selecting(), { e: "selected", owner: LB, window: null }, open);
		expect(job.requester).toEqual({ kind: "owner" });
		expect(job.agent).toBe("muse");
		expect(job.windowToken).toBeNull();
	});

	it("dispatching + dispatchOk in a 1:1 chat -> waiting with the answer timeout only, keeping the run id on the job", () => {
		const dm: Job = { ...inState({ s: "dispatching", attempt: 0 }), origin: { kind: "dm" } };
		const { job, effects } = transition(dm, { e: "dispatchOk", runRef: "run-1", answerBy: NOW + 99 }, open);
		expect(job.state).toEqual({ s: "waiting", dispatchedAt: NOW });
		expect(job.runRef).toBe("run-1");
		expect(transition(job, { e: "answer", answer: { text: "a", buttons: [] } }, closed).job.runRef).toBe("run-1");
		expect(effects).toEqual([{ fx: "timer", job: job.id, kind: "answerTimeout", at: NOW + 99 }]);
	});

	it("dispatching + dispatchOk in a group replies pending at once, without waiting for the answer", () => {
		const { job, effects } = transition(inState({ s: "dispatching", attempt: 0 }), { e: "dispatchOk", runRef: null, answerBy: NOW + 99 }, open);
		expect(job.state).toEqual({ s: "waiting", dispatchedAt: NOW });
		expect(effects).toEqual([
			{ fx: "timer", job: job.id, kind: "answerTimeout", at: NOW + 99 },
			{ fx: "reply", token: T1, purpose: "pending", job: job.id },
		]);
		expect(replies(transition(inState({ s: "dispatching", attempt: 0 }), { e: "dispatchOk", runRef: null, answerBy: NOW + 99 }, closed).effects)).toEqual([]);
	});

	it.each<FailReason>(["dispatch_exhausted", "member_unknown"])("dispatchRetry backs off 5s, 20s, 60s, then fails with the reason it carries (%s)", (reason) => {
		let job = inState({ s: "dispatching", attempt: 0 });
		const delays: number[] = [];
		for (let i = 0; i < DISPATCH_RETRY_DELAYS_MS.length; i++) {
			const step = transition(job, { e: "dispatchRetry", reason }, closed);
			job = step.job;
			for (const f of step.effects) if (f.fx === "timer") delays.push(f.at - NOW);
		}
		expect(delays).toEqual([5_000, 20_000, 60_000]);
		expect(transition(job, { e: "dispatchRetry", reason }, closed).job.state).toEqual({ s: "failed", reason });
	});

	it.each<[JobEvent, string]>([
		[{ e: "dispatchFail", reason: "wake_rejected" }, "wake_rejected"],
		[{ e: "memberGone", reason: "owner_left" }, "owner_left"],
		[{ e: "cancel", reason: "unsent" }, "unsent"],
		[{ e: "answerTimeout" }, "no_answer"],
	])("active + %o -> failed, replying the failure only while the token is open", (ev, reason) => {
		for (const state of [{ s: "dispatching", attempt: 0 }, { s: "waiting", dispatchedAt: NOW }] satisfies JobState[]) {
			const withToken = transition(inState(state), ev, open);
			expect(withToken.job.state).toEqual({ s: "failed", reason });
			expect(withToken.job.request).toBeNull();
			expect(withToken.effects).toEqual([{ fx: "reply", token: T1, purpose: "failure", job: withToken.job.id }]);
			expect(transition(inState(state), ev, closed).effects).toEqual([]);
		}
		expect(transition(selecting(), ev, closed).job.state).toEqual({ s: "failed", reason });
	});

	it("memberGone drops an answer still waiting for pickup but leaves a delivered one", () => {
		const ev: JobEvent = { e: "memberGone", reason: "owner_left" };
		expect(transition(inState({ s: "ready", answer: ANSWER }), ev, closed).job.state).toEqual({ s: "failed", reason: "owner_left" });
		const delivered: JobState = { s: "delivered", answer: ANSWER, via: "inline" };
		expect(transition(inState(delivered), ev, closed).job.state).toEqual(delivered);
	});

	it("answer with an open token replies on the window token but stays ready until LINE confirms it", () => {
		const { job, effects } = transition(inState({ s: "waiting", dispatchedAt: NOW }), { e: "answer", answer: ANSWER }, open);
		expect(job.state).toEqual({ s: "ready", answer: ANSWER });
		expect(isOrphan(job, false)).toBe(true);
		expect(effects).toEqual([{ fx: "reply", token: T1, purpose: "answer", job: job.id }]);
		const shown = transition(job, { e: "answerShown", token: T1 }, closed).job;
		expect(shown.state).toEqual({ s: "delivered", answer: ANSWER, via: "inline" });
		expect(shown.request).toBeNull();
	});

	it("answer after the token closed is stored as ready with no reply", () => {
		const { job, effects } = transition(inState({ s: "dispatching", attempt: 1 }), { e: "answer", answer: ANSWER }, closed);
		expect(job.state).toEqual({ s: "ready", answer: ANSWER });
		expect(effects).toEqual([]);
	});

	it("deadline with an open token replies pending and marks the pickup button once LINE confirms it", () => {
		const { job, effects } = transition(inState({ s: "waiting", dispatchedAt: NOW }), { e: "deadline" }, open);
		expect(job.hasPickupButton).toBe(false);
		expect(effects).toEqual([{ fx: "reply", token: T1, purpose: "pending", job: job.id }]);
		expect(transition(job, { e: "pickupShown" }, closed).job.hasPickupButton).toBe(true);
		expect(transition(inState({ s: "waiting", dispatchedAt: NOW }), { e: "deadline" }, closed).effects).toEqual([]);
	});

	it("pickup on ready replies the answer on the pickup token and is delivered once LINE confirms it", () => {
		const { job, effects } = transition(inState({ s: "ready", answer: ANSWER }), { e: "pickup", token: T2 }, closed);
		expect(job.state).toEqual({ s: "ready", answer: ANSWER });
		expect(effects).toEqual([{ fx: "reply", token: T2, purpose: "answer", job: job.id }]);
		expect(transition(job, { e: "answerShown", token: T2 }, closed).job.state).toEqual({ s: "delivered", answer: ANSWER, via: "pickup" });
	});

	it("pickup on delivered or failed repeats, on an active job says it is still thinking", () => {
		for (const state of [{ s: "delivered", answer: ANSWER, via: "inline" }, { s: "failed", reason: "no_answer" }] satisfies JobState[]) {
			const step = transition(inState(state), { e: "pickup", token: T2 }, closed);
			expect(step.job.state).toEqual(state);
			expect(step.effects).toEqual([{ fx: "reply", token: T2, purpose: "repeat", job: step.job.id }]);
		}
		const pending = transition(inState({ s: "waiting", dispatchedAt: NOW }), { e: "pickup", token: T2 }, closed);
		expect(pending.effects).toEqual([{ fx: "reply", token: T2, purpose: "stillPending", job: pending.job.id }]);
	});

	it("the first answer wins", () => {
		const other: AgentAnswer = { text: "second", buttons: [] };
		for (const state of [{ s: "ready", answer: ANSWER }, { s: "delivered", answer: ANSWER, via: "pickup" }, { s: "failed", reason: "no_answer" }] satisfies JobState[]) {
			const step = transition(inState(state), { e: "answer", answer: other }, open);
			expect(step.job.state).toEqual(state);
			expect(step.effects).toEqual([]);
		}
	});

	it("ttl expires every live job, drops the request and answer, and drops its D1 index", () => {
		for (const state of [{ s: "waiting", dispatchedAt: NOW }, { s: "ready", answer: ANSWER }, { s: "delivered", answer: ANSWER, via: "inline" }] satisfies JobState[]) {
			const { job, effects } = transition(inState(state), { e: "ttl" }, closed);
			expect(job.state).toEqual({ s: "expired" });
			expect(job.request).toBeNull();
			expect(effects).toEqual([{ fx: "dropRef", ref: job.ref }]);
		}
	});

	it("a pending reply LINE never confirmed leaves the later answer an orphan until a button is shown", () => {
		const waiting = transition(inState({ s: "waiting", dispatchedAt: NOW }), { e: "deadline" }, open).job;
		const ready = transition(waiting, { e: "answer", answer: ANSWER }, closed).job;
		expect(isOrphan(ready, false)).toBe(true);
		expect(isOrphan(transition(ready, { e: "pickupShown" }, closed).job, false)).toBe(false);
	});

	it("unlisted combinations return the same job and no effects", () => {
		const job = inState({ s: "ready", answer: ANSWER });
		for (const ev of [{ e: "deadline" }, { e: "dispatchOk", runRef: null, answerBy: 0 }, { e: "selected", owner: LA, window: null }] satisfies JobEvent[]) {
			expect(transition(job, ev, open)).toEqual({ job, effects: [] });
		}
	});
});

function prng(seed: number): () => number {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe("transition over random event sequences", () => {
	it("never replies twice on a token and leaves every ready job delivered, buttoned or orphaned", () => {
		for (let seed = 1; seed <= 3000; seed++) {
			const rand = prng(seed);
			const pick = <T>(xs: readonly T[]): T => {
				const x = xs[Math.floor(rand() * xs.length)];
				if (x === undefined) throw new Error("empty");
				return x;
			};
			const claimed = new Set<number>();
			const expired = new Set<number>();
			let nextToken = 1;
			const freshToken = () => tokenRow(nextToken++);
			let job = selecting();
			let answered = false;
			let answerReplies = 0;
			const trace: string[] = [];

			for (let step = 0; step < 25; step++) {
				const owner = pick([LA, LB]);
				const events: JobEvent[] = [
					{ e: "selected", owner, window: rand() < 0.8 ? { token: freshToken(), deadlineAt: NOW + 50_000 } : null },
					{ e: "dispatchOk", runRef: null, answerBy: NOW + 1 },
					{ e: "dispatchRetry", reason: "dispatch_exhausted" },
					{ e: "dispatchFail", reason: "wake_rejected" },
					{ e: "answer", answer: ANSWER },
					{ e: "deadline" },
					{ e: "answerTimeout" },
					{ e: "pickup", token: freshToken() },
					{ e: "memberGone", reason: "requester_left" },
					{ e: "cancel", reason: "unsent" },
				];
				if (rand() < 0.05) events.push({ e: "ttl" });
				if (rand() < 0.3 && job.windowToken !== null) expired.add(job.windowToken);
				const ev = pick(events);
				trace.push(ev.e);
				const tokenOpen = job.windowToken !== null && !claimed.has(job.windowToken) && !expired.has(job.windowToken);
				const result = transition(job, ev, { now: NOW, tokenOpen });
				job = result.job;
				for (const fx of replies(result.effects)) {
					if (claimed.has(fx.token)) throw new Error(`seed ${seed}: token ${fx.token} replied twice after ${trace.join(",")}`);
					claimed.add(fx.token);
					if (rand() < 0.3) continue;
					if (fx.purpose === "answer") {
						answerReplies++;
						job = transition(job, { e: "answerShown", token: fx.token }, { now: NOW, tokenOpen: false }).job;
					}
					if (fx.purpose === "pending" || fx.purpose === "stillPending") job = transition(job, { e: "pickupShown" }, { now: NOW, tokenOpen: false }).job;
				}
				if (ev.e === "answer" && (job.state.s === "ready" || job.state.s === "delivered")) answered = true;
				if (ev.e === "memberGone" && job.state.s === "failed") answered = false;

				const windowOpen = job.windowToken !== null && !claimed.has(job.windowToken) && !expired.has(job.windowToken);
				if (job.state.s === "ready" && windowOpen) throw new Error(`seed ${seed}: ready job with an unused open token after ${trace.join(",")}`);
				if (job.state.s === "ready" && !job.hasPickupButton && !isOrphan(job, windowOpen)) throw new Error(`seed ${seed}: unbuttoned ready job not seen as an orphan`);
				if (job.state.s === "delivered" && answerReplies === 0) throw new Error(`seed ${seed}: delivered without an answer reply`);
				if (answered && job.state.s !== "expired" && job.state.s !== "ready" && job.state.s !== "delivered") {
					throw new Error(`seed ${seed}: stored answer lost (${job.state.s}) after ${trace.join(",")}`);
				}
			}
		}
	});
});
