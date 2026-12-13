import type { BotName, JobId, JobRef, LineGroupId, LineMessageId, LineUserId, TokenRowId } from "./ids.ts";
import type { Permissions } from "./permissions.ts";

export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };
export type FieldError = { field: string; message: string };

/** Muse comes first wherever the two are listed, the mini app's own picker included. */
export type AgentKind = "muse" | "grok";
export const AGENT_KINDS: readonly AgentKind[] = ["muse", "grok"];

/**
 * The one tool that puts an answer in LINE. The owner allows it outright in their agent,
 * so an allowed request is answered without a confirmation step. Who asked is still
 * line2bot's call, read off the LINE event and written into the prompt.
 */
export const SEND_TOOL = "reply_to_line";

export type UserSettings = {
	userId: LineUserId;
	botName: BotName;
	permissions: Permissions;
	status: "active" | "blocked";
	agent: AgentKind | null;
	/** Local part of the owner's relay address, set the first time a Muse handoff is prepared. */
	relayLocal: string | null;
};

export type ConnectionByKind = {
	muse: { kind: "muse"; museAddress: string; relayLocal: string };
	grok: { kind: "grok"; webhookUrl: string; webhookKey: string };
};
export type AgentConnection = ConnectionByKind[AgentKind];

export type GroupLink = {
	groupId: LineGroupId;
	userId: LineUserId;
	enabled: boolean;
	groupPrompt: string | null;
	observedAt: number;
	expiresAt: number | null;
};

export type ActiveLink = { userId: LineUserId; botName: BotName };

export type Origin = { kind: "dm" } | { kind: "group"; groupId: LineGroupId } | { kind: "miniapp" };

export type Requester =
	| { kind: "owner" }
	| { kind: "linked"; userId: LineUserId; botName: BotName }
	| { kind: "member"; userId: LineUserId | null };

export type AgentButton = { label: string; value: string };
export type AgentAnswer = { text: string; buttons: AgentButton[] };
export const ANSWER_TEXT_MAX = 4500;
export const ANSWER_BUTTONS_MAX = 4;

export type ConnectionFailure = "agent_key_invalid" | "agent_paused";
export type WakeFailure = { reason: ConnectionFailure; at: number };

export type FailReason =
	| "wake_rejected"
	| ConnectionFailure
	| "agent_busy"
	| "dispatch_exhausted"
	| "member_unknown"
	| "no_answer"
	| "owner_left"
	| "owner_unlinked"
	| "requester_left"
	| "owner_blocked"
	| "unsent";

export type JobRequest = {
	text: string;
	parentRef?: JobRef;
	parentExcerpt?: string;
	button?: AgentButton;
	sourceMessageId?: LineMessageId;
};

export type JobState =
	| { s: "selecting"; candidates: LineUserId[]; tapAuthority: "requester" | "anyone" }
	| { s: "dispatching"; attempt: number }
	| { s: "waiting"; dispatchedAt: number }
	| { s: "ready"; answer: AgentAnswer }
	| { s: "delivered"; answer: AgentAnswer; via: "inline" | "pickup" | "miniapp" }
	| { s: "failed"; reason: FailReason }
	| { s: "expired" };

export type Job = {
	id: JobId;
	ref: JobRef;
	origin: Origin;
	requester: Requester;
	ownerId: LineUserId | null;
	request: JobRequest | null;
	windowToken: TokenRowId | null;
	hasPickupButton: boolean;
	runRef: string | null;
	state: JobState;
	createdAt: number;
	expiresAt: number;
};

export type ReplyWindow = { token: TokenRowId; deadlineAt: number };

export type JobEvent =
	| { e: "selected"; owner: LineUserId; window: ReplyWindow | null }
	| { e: "dispatchOk"; runRef: string | null; answerBy: number }
	| { e: "dispatchRetry"; reason: FailReason }
	| { e: "dispatchFail"; reason: FailReason }
	| { e: "answer"; answer: AgentAnswer }
	| { e: "deadline" }
	| { e: "answerTimeout" }
	| { e: "pickup"; token: TokenRowId }
	| { e: "answerShown"; token: TokenRowId }
	| { e: "pickupShown" }
	| { e: "viewed" }
	| { e: "memberGone"; reason: FailReason }
	| { e: "cancel"; reason: FailReason }
	| { e: "ttl" };

export type JobReplyPurpose = "answer" | "pending" | "failure" | "repeat";
export type TokenPurpose = JobReplyPurpose | "chooser" | "notice" | "guide";
export type TimerKind = "dispatch" | "deadline" | "answerTimeout" | "ttl";

export type Effect =
	| { fx: "reply"; token: TokenRowId; purpose: JobReplyPurpose; job: JobId }
	| { fx: "dispatch"; job: JobId }
	| { fx: "dropRef"; ref: JobRef }
	| { fx: "timer"; job: JobId; kind: TimerKind; at: number };
