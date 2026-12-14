import type { BotName, JobId, JobRef, LineGroupId, LineMessageId, LineUserId, TokenRowId } from "./ids.ts";
import type { Permissions } from "./permissions.ts";

export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };
export type FieldError = { field: string; message: string };

/** Muse comes first wherever the two are listed, the mini app's own picker included. */
export type AgentKind = "muse" | "grok";
export const AGENT_KINDS: readonly AgentKind[] = ["muse", "grok"];
export const AGENT_NAME: Record<AgentKind, string> = { muse: "Muse", grok: "Grok Bot" };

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
};

export type ConnectionByKind = {
	/** Nothing to keep: Muse's own hook watches for requests, so line2bot never calls Muse. */
	muse: { kind: "muse" };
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

/** Who a reply speaks as in LINE: the owner's nickname, and the AI that took the request. */
export type Speaker = { botName: BotName; agent: AgentKind };

export type ActiveLink = Speaker & { userId: LineUserId };

export type Origin = { kind: "dm" } | { kind: "group"; groupId: LineGroupId } | { kind: "miniapp" };

export type Requester =
	| { kind: "owner" }
	| { kind: "linked"; userId: LineUserId; botName: BotName }
	| { kind: "member"; userId: LineUserId | null };

export type AgentButton = { label: string; value: string };
export type AgentAnswer = { text: string; buttons: AgentButton[]; card?: AnswerCard };
export const ANSWER_TEXT_MAX = 4500;
export const ANSWER_BUTTONS_MAX = 4;

/** What the agent just did to a calendar event, read off the card's top line. */
export type EventStatus = "created" | "updated" | "canceled" | "invited";
export const EVENT_STATUSES = ["created", "updated", "canceled", "invited"] as const satisfies readonly EventStatus[];
/**
 * When the event happens, parsed once from the agent's ISO 8601. An all-day event keeps
 * its days (YYYY-MM-DD) and an end that is the last day itself; a timed one keeps instants.
 * An end equal to the start is dropped, so a missing end is the only "no end".
 */
export type EventWhen = { allDay: true; start: string; end?: string } | { allDay: false; start: number; end?: number };
export type EventCard = { type: "event"; status: EventStatus; title: string; when: EventWhen; location?: string; note?: string; url?: string };
/** The cards an answer can carry. One kind so far. */
export type AnswerCard = EventCard;
export const EVENT_TITLE_MAX = 80;
export const EVENT_LOCATION_MAX = 100;
export const EVENT_NOTE_MAX = 200;
/** LINE takes a 10,000-character URI; a calendar link this long is a mistake. */
export const EVENT_URL_MAX = 1000;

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
	/** The AI the request goes to, fixed with the owner. Null while the owner is still being picked. */
	agent: AgentKind | null;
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
	| { e: "selected"; owner: ActiveLink; window: ReplyWindow | null }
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

/**
 * `pending` is the first word that the AI is on it, with [結果を見る]. `stillPending` answers
 * that button while the AI has not answered yet.
 */
export type JobReplyPurpose = "answer" | "pending" | "stillPending" | "failure" | "repeat";
export type TokenPurpose = JobReplyPurpose | "chooser" | "notice" | "guide";
export type TimerKind = "dispatch" | "deadline" | "answerTimeout" | "ttl";

export type Effect =
	| { fx: "reply"; token: TokenRowId; purpose: JobReplyPurpose; job: JobId }
	| { fx: "dispatch"; job: JobId }
	| { fx: "dropRef"; ref: JobRef }
	| { fx: "timer"; job: JobId; kind: TimerKind; at: number };
