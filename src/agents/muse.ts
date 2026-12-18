import { z } from "zod";
import { JOB_TTL_MS } from "../domain/job.ts";
import type { ConnectionByKind, FieldError, Result } from "../domain/types.ts";
import type { AgentAdapter } from "./adapter.ts";

/** A connection saved while Muse was woken by mail still carries its addresses; they are dropped here. */
const connectionSchema = z.object({ kind: z.literal("muse") });

export function parseMuseConnection(input: unknown): Result<ConnectionByKind["muse"], FieldError> {
	const parsed = connectionSchema.safeParse(input);
	if (parsed.success) return { ok: true, value: { kind: parsed.data.kind } };
	const issue = parsed.error.issues[0];
	return { ok: false, error: { field: String(issue?.path[0] ?? "connection"), message: issue?.message ?? "invalid" } };
}

/**
 * line2bot itself does not reach Muse (the one exception is muse-relay.ts, for the person who
 * runs this deployment). The owner's hook in Muse reads the watch URL every
 * 30 seconds and wakes the agent when a request is waiting, and the agent picks the request
 * up with list_pending_requests. So the wake only marks the job as handed over.
 */
export const museAdapter: AgentAdapter<"muse"> = {
	parseConnection: parseMuseConnection,
	answerTimeoutMs: JOB_TTL_MS,
	async wake() {
		return { ok: true, runRef: null };
	},
};
