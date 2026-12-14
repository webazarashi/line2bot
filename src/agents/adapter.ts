import type { JobRef } from "../domain/ids.ts";
import type { AgentConnection, AgentKind, ConnectionByKind, FailReason, FieldError, Result } from "../domain/types.ts";
import { grokAdapter, parseGrokConnection } from "./grok.ts";
import { museAdapter, parseMuseConnection } from "./muse.ts";

export type AgentRequest = { ref: JobRef; prompt: string };
export type WakeResult = { ok: true; runRef: string | null } | { ok: false; retry: true } | { ok: false; retry: false; reason: FailReason };

export interface AgentAdapter<K extends AgentKind> {
	parseConnection(input: unknown): Result<ConnectionByKind[K], FieldError>;
	wake(conn: ConnectionByKind[K], req: AgentRequest): Promise<WakeResult>;
	answerTimeoutMs: number;
}

export type AgentRegistry = { [K in AgentKind]: AgentAdapter<K> };

const CONNECTION_PARSERS: { [K in AgentKind]: (input: unknown, grokWebhookHosts: readonly string[]) => Result<ConnectionByKind[K], FieldError> } = {
	muse: parseMuseConnection,
	grok: parseGrokConnection,
};

export function createRegistry(grokWebhookHosts: readonly string[]): AgentRegistry {
	return { muse: museAdapter, grok: grokAdapter(grokWebhookHosts) };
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
