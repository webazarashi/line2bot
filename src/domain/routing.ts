import type { JobId, JobRef, LineUserId } from "./ids.ts";
import { requesterUserId } from "./job.ts";
import type { PostbackData } from "./postback.ts";
import type { ActiveLink, AgentButton, Job } from "./types.ts";

export type RoutingInput =
	| { via: "dm"; sender: LineUserId; senderLinked: boolean }
	| { via: "mention"; sender: LineUserId | null; links: ActiveLink[]; capRejected: boolean }
	| {
			via: "quote";
			quoted: { jobRef: JobRef; ownerId: LineUserId } | null;
			mentioned: boolean;
			sender: LineUserId | null;
			links: ActiveLink[];
			capRejected: boolean;
	  }
	| { via: "postback"; data: PostbackData; tapper: LineUserId | null; job: Job | null; links: ActiveLink[] };

export type RoutingDecision =
	| { d: "ignore" }
	| { d: "guide"; capNotice: boolean }
	| { d: "dispatch"; owner: LineUserId; parentRef?: JobRef; button?: AgentButton; capNotice: boolean }
	| { d: "choose"; candidates: LineUserId[]; tapAuthority: "requester" | "anyone"; capNotice: boolean }
	| { d: "select"; job: JobId; owner: LineUserId }
	| { d: "pickup"; job: JobId }
	| { d: "stale"; job: JobId };

const IGNORE: RoutingDecision = { d: "ignore" };

function byMention(sender: LineUserId | null, links: ActiveLink[], capNotice: boolean): RoutingDecision {
	const [only, ...others] = links;
	if (!only) return { d: "guide", capNotice };
	if (others.length === 0) return { d: "dispatch", owner: only.userId, capNotice };
	return {
		d: "choose",
		candidates: links.map((l) => l.userId),
		tapAuthority: sender ? "requester" : "anyone",
		capNotice,
	};
}

function isCandidate(links: ActiveLink[], userId: LineUserId | null): userId is LineUserId {
	return links.some((l) => l.userId === userId);
}

function byPostback(data: PostbackData, tapper: LineUserId | null, job: Job | null, links: ActiveLink[]): RoutingDecision {
	if (!job || job.id !== data.job) return { d: "stale", job: data.job };
	const st = job.state;
	switch (data.k) {
		case "pk":
			return { d: "pickup", job: job.id };
		case "sel": {
			if (st.s !== "selecting") return { d: "stale", job: job.id };
			const allowed = st.tapAuthority === "anyone" || (tapper !== null && tapper === requesterUserId(job));
			const owner = st.candidates[data.idx];
			if (!allowed || !owner) return IGNORE;
			if (!isCandidate(links, owner)) return { d: "stale", job: job.id };
			return { d: "select", job: job.id, owner };
		}
		case "btn": {
			const button = st.s === "ready" || st.s === "delivered" ? st.answer.buttons[data.idx] : undefined;
			if (!button) return { d: "stale", job: job.id };
			if (!isCandidate(links, job.ownerId)) return IGNORE;
			return { d: "dispatch", owner: job.ownerId, parentRef: job.ref, button, capNotice: false };
		}
	}
}

export function decide(input: RoutingInput): RoutingDecision {
	switch (input.via) {
		case "dm":
			return input.senderLinked ? { d: "dispatch", owner: input.sender, capNotice: false } : { d: "guide", capNotice: false };
		case "mention":
			return byMention(input.sender, input.links, input.capRejected);
		case "quote": {
			const owner = input.quoted?.ownerId ?? null;
			if (input.quoted && isCandidate(input.links, owner)) {
				return { d: "dispatch", owner, parentRef: input.quoted.jobRef, capNotice: input.capRejected };
			}
			return input.mentioned ? byMention(input.sender, input.links, input.capRejected) : IGNORE;
		}
		case "postback":
			return byPostback(input.data, input.tapper, input.job, input.links);
	}
}
