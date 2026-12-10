import type { ApprovalMode } from "../domain/approval.ts";
import type { AgentAnswer, AgentKind, ConnectionByKind, FailReason, JobState, Permissions, WakeFailure } from "../domain/types.ts";

export type ApiErrorCode =
	| "invalid_json"
	| "invalid_body"
	| "invalid_id_token"
	| "unauthorized"
	| "not_found"
	| "settings_required"
	| "not_connected"
	| "payload_too_large";
export type ApiErrorBody = { error: ApiErrorCode; field?: string };

export type SessionView = { session: string; expiresAt: number };

export type MeView = {
	botName: string | null;
	permissions: Permissions;
	approval: ApprovalMode;
	agent: AgentKind | null;
	connected: boolean;
	relayAddress?: string;
	mcpUrl: string;
	wakeFailure?: WakeFailure;
};

export type SettingsInput = { botName: string; permissions: Permissions };
/** Its own call, so saving the name and the permissions cannot move it by accident. */
export type ApprovalInput = { approval: ApprovalMode };
export type ConnectionInput = Omit<ConnectionByKind["muse"], "relayLocal"> | ConnectionByKind["grok"];

/**
 * Everything the owner's prompt needs, issued in one call so a single copy covers the
 * whole handoff. The key replaces whatever the owner had; relayAddress only for Muse.
 */
export type HandoffView = { token: string; relayAddress?: string };
export type HandoffInput = { kind: AgentKind };
export type RelayCodeView = { code: string; receivedAt: number };
export type TestStartView = { ref: string };
export type TestView = { state: JobState["s"]; answer?: AgentAnswer; reason?: FailReason };

export type GroupView = { groupId: string; name: string | null; iconUrl: string | null; enabled: boolean; groupPrompt: string | null };
export type GroupPatch = { enabled?: boolean; groupPrompt?: string | null };

export const GROUP_PROMPT_MAX = 500;
export const RELAY_CODE_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_PERMISSIONS: Permissions = { calendar: "none", actions: "none" };
