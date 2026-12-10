import type { JobRef } from "../domain/ids.ts";
import type { AgentConnection, AgentKind, ConnectionByKind, FailReason, FieldError, Origin, Result } from "../domain/types.ts";
import { grokAdapter, parseGrokConnection } from "./grok.ts";
import { museAdapter, parseMuseConnection } from "./muse.ts";

export type AgentThread = { threadTag: string; lastMessageId: string; from: string; to: string };
export type AgentRequest = { ref: JobRef; prompt: string; origin: Origin["kind"]; thread: AgentThread | null };
export type WakeResult =
	| { ok: true; runRef: string | null; thread: AgentThread | null }
	| { ok: false; retry: true }
	| { ok: false; retry: false; reason: FailReason };

export interface AgentAdapter<K extends AgentKind> {
	parseConnection(input: unknown): Result<ConnectionByKind[K], FieldError>;
	wake(conn: ConnectionByKind[K], req: AgentRequest): Promise<WakeResult>;
	answerTimeoutMs: number;
}

export type AgentDeps = { email: SendEmail; mailDomain: string };
export type AgentRegistry = { [K in AgentKind]: AgentAdapter<K> };

const CONNECTION_PARSERS: { [K in AgentKind]: (input: unknown, grokWebhookHosts: readonly string[]) => Result<ConnectionByKind[K], FieldError> } = {
	muse: parseMuseConnection,
	grok: parseGrokConnection,
};

export function createRegistry(deps: AgentDeps & { grokWebhookHosts: readonly string[] }): AgentRegistry {
	return { muse: museAdapter(deps), grok: grokAdapter(deps.grokWebhookHosts) };
}

function isAgentKind(kind: unknown): kind is AgentKind {
	return kind === "muse" || kind === "grok";
}

export function parseAgentConnection(input: unknown, grokWebhookHosts: readonly string[]): Result<AgentConnection, FieldError> {
	const kind = typeof input === "object" && input !== null && "kind" in input ? input.kind : undefined;
	if (!isAgentKind(kind)) return { ok: false, error: { field: "kind", message: "muse or grok" } };
	return CONNECTION_PARSERS[kind](input, grokWebhookHosts);
}

export function wakeAgent<K extends AgentKind>(registry: AgentRegistry, kind: K, conn: ConnectionByKind[K], req: AgentRequest): Promise<WakeResult> {
	return registry[kind].wake(conn, req);
}
