import type { Permissions } from "../domain/permissions.ts";
import type { AgentAnswer, AgentKind, ConnectionByKind, FailReason, JobState, WakeFailure } from "../domain/types.ts";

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
	agent: AgentKind | null;
	connected: boolean;
	mcpUrl: string;
	wakeFailure?: WakeFailure;
};

/** One screen, one call: saving the nickname cannot carry a stale permission with it. */
export type NameInput = { botName: string };
export type PermissionsInput = { permissions: Permissions };
export type ConnectionInput = ConnectionByKind[AgentKind];

/**
 * Everything the owner's prompt needs, issued in one call so a single copy covers the
 * whole handoff. Both keys replace whatever the owner had; watchUrl only for Muse.
 */
export type HandoffView = { token: string; watchUrl?: string };
export type HandoffInput = { kind: AgentKind };
export type TestStartView = { ref: string };
export type TestView = { state: JobState["s"]; answer?: AgentAnswer; reason?: FailReason };

export type GroupView = { groupId: string; name: string | null; iconUrl: string | null; enabled: boolean; groupPrompt: string | null };
export type GroupPatch = { enabled?: boolean; groupPrompt?: string | null };

export const GROUP_PROMPT_MAX = 500;
