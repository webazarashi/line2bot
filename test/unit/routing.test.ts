import { describe, expect, it } from "vitest";
import { createJob } from "../../src/domain/job.ts";
import { decide } from "../../src/domain/routing.ts";
import type { ActiveLink, Job, JobState } from "../../src/domain/types.ts";
import { A, B, C, G, botName, jobId, jobRef } from "./fixtures.ts";

const LA: ActiveLink = { userId: A, botName: botName("A") };
const LB: ActiveLink = { userId: B, botName: botName("B") };
const ANSWER = { text: "投票してください", buttons: [{ label: "金曜", value: "fri" }] };

function job(state: JobState, requester: Job["requester"] = { kind: "member", userId: B }): Job {
	const base = createJob({
		id: jobId("A"),
		ref: jobRef("a"),
		origin: { kind: "group", groupId: G },
		requester,
		request: { text: "x" },
		candidates: [A, B],
		tapAuthority: "requester",
		now: 0,
	}).job;
	return { ...base, ownerId: state.s === "selecting" ? null : A, state };
}

describe("decide: 1:1", () => {
	it("sends a linked sender to their own bot and guides an unlinked one", () => {
		expect(decide({ via: "dm", sender: A, senderLinked: true })).toEqual({ d: "dispatch", owner: A, capNotice: false });
		expect(decide({ via: "dm", sender: A, senderLinked: false })).toEqual({ d: "guide", capNotice: false });
	});
});

describe("decide: mention", () => {
	it("guides with 0 links, dispatches to the only link with 1, and chooses with 2+", () => {
		expect(decide({ via: "mention", sender: C, links: [], capRejected: false })).toEqual({ d: "guide", capNotice: false });
		expect(decide({ via: "mention", sender: C, links: [LA], capRejected: false })).toEqual({ d: "dispatch", owner: A, capNotice: false });
		expect(decide({ via: "mention", sender: C, links: [LA, LB], capRejected: false })).toEqual({
			d: "choose",
			candidates: [A, B],
			tapAuthority: "requester",
			capNotice: false,
		});
	});

	it("lets anyone pick when LINE gave no sender userId", () => {
		expect(decide({ via: "mention", sender: null, links: [LA, LB], capRejected: false })).toMatchObject({ d: "choose", tapAuthority: "anyone" });
	});

	it("carries the cap notice for the 13th linked member", () => {
		expect(decide({ via: "mention", sender: C, links: [LA], capRejected: true })).toEqual({ d: "dispatch", owner: A, capNotice: true });
	});
});

describe("decide: quote", () => {
	const quoted = { jobRef: jobRef("q"), ownerId: A };

	it("continues with the quoted bot without a chooser", () => {
		expect(decide({ via: "quote", quoted, mentioned: false, sender: C, links: [LA, LB], capRejected: false })).toEqual({
			d: "dispatch",
			owner: A,
			parentRef: quoted.jobRef,
			capNotice: false,
		});
	});

	it("falls back to the mention rule when the quoted owner is gone, and ignores without a mention", () => {
		expect(decide({ via: "quote", quoted, mentioned: true, sender: C, links: [LB], capRejected: false })).toEqual({ d: "dispatch", owner: B, capNotice: false });
		expect(decide({ via: "quote", quoted, mentioned: false, sender: C, links: [LB], capRejected: false })).toEqual({ d: "ignore" });
		expect(decide({ via: "quote", quoted: null, mentioned: false, sender: C, links: [LA], capRejected: false })).toEqual({ d: "ignore" });
	});
});

describe("decide: postback", () => {
	const selecting = job({ s: "selecting", candidates: [A, B], tapAuthority: "requester" });

	it("lets only the requester select", () => {
		expect(decide({ via: "postback", data: { k: "sel", job: selecting.id, idx: 0 }, tapper: B, job: selecting, links: [LA, LB] })).toEqual({ d: "select", job: selecting.id, owner: A });
		expect(decide({ via: "postback", data: { k: "sel", job: selecting.id, idx: 0 }, tapper: C, job: selecting, links: [] })).toEqual({ d: "ignore" });
		expect(decide({ via: "postback", data: { k: "sel", job: selecting.id, idx: 0 }, tapper: null, job: selecting, links: [] })).toEqual({ d: "ignore" });
	});

	it("lets anyone select when the chooser was opened for anyone", () => {
		const open = job({ s: "selecting", candidates: [A, B], tapAuthority: "anyone" }, { kind: "member", userId: null });
		expect(decide({ via: "postback", data: { k: "sel", job: open.id, idx: 1 }, tapper: C, job: open, links: [LA, LB] })).toEqual({ d: "select", job: open.id, owner: B });
	});

	it("answers a sel for a bot that is no longer active in the group as stale", () => {
		expect(decide({ via: "postback", data: { k: "sel", job: selecting.id, idx: 0 }, tapper: B, job: selecting, links: [LB] })).toEqual({ d: "stale", job: selecting.id });
	});

	it("answers a second sel or a vanished job as stale", () => {
		const dispatched = job({ s: "dispatching", attempt: 0 });
		expect(decide({ via: "postback", data: { k: "sel", job: dispatched.id, idx: 0 }, tapper: B, job: dispatched, links: [] })).toEqual({ d: "stale", job: dispatched.id });
		expect(decide({ via: "postback", data: { k: "pk", job: jobId("Z") }, tapper: B, job: null, links: [] })).toEqual({ d: "stale", job: jobId("Z") });
	});

	it("routes pk to pickup", () => {
		const waiting = job({ s: "waiting", dispatchedAt: 0 });
		expect(decide({ via: "postback", data: { k: "pk", job: waiting.id }, tapper: C, job: waiting, links: [] })).toEqual({ d: "pickup", job: waiting.id });
	});

	it("sends an agent button back to the bot that showed it, and ignores it once that owner is gone", () => {
		const answered = job({ s: "delivered", answer: ANSWER, via: "inline" });
		expect(decide({ via: "postback", data: { k: "btn", job: answered.id, idx: 0 }, tapper: C, job: answered, links: [LA, LB] })).toEqual({
			d: "dispatch",
			owner: A,
			parentRef: answered.ref,
			button: { label: "金曜", value: "fri" },
			capNotice: false,
		});
		expect(decide({ via: "postback", data: { k: "btn", job: answered.id, idx: 0 }, tapper: C, job: answered, links: [LB] })).toEqual({ d: "ignore" });
		expect(decide({ via: "postback", data: { k: "btn", job: answered.id, idx: 3 }, tapper: C, job: answered, links: [LA] })).toEqual({ d: "stale", job: answered.id });
	});
});
