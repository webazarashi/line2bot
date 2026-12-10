import { z } from "zod";
import { isRelayLocal, newThreadTag } from "../domain/ids.ts";
import { JOB_TTL_MS } from "../domain/job.ts";
import type { ConnectionByKind, FieldError, Origin, Result } from "../domain/types.ts";
import type { AgentAdapter, AgentDeps, WakeResult } from "./adapter.ts";

const connectionSchema = z.object({
	kind: z.literal("muse"),
	museAddress: z
		.email()
		.refine((s) => s.toLowerCase().endsWith("@muse.ai"), "an @muse.ai address")
		.transform((s) => s.toLowerCase()),
	relayLocal: z.string().refine(isRelayLocal, "m- and 16 base32 letters"),
	wake: z.enum(["mail", "poll"]),
});

const SUBJECT_LABEL: Record<Origin["kind"], string> = { dm: "LINE からの依頼", miniapp: "LINE からの依頼", group: "LINE グループからの依頼" };

const SEND_FAILURES = new Map<string, WakeResult>([
	["E_RATE_LIMIT_EXCEEDED", { ok: false, retry: true }],
	["E_INTERNAL_SERVER_ERROR", { ok: false, retry: true }],
	["E_EMAIL_SENDING_NOT_READY", { ok: false, retry: true }],
	["E_DELIVERY_FAILED", { ok: false, retry: true }],
	["E_DAILY_LIMIT_EXCEEDED", { ok: false, retry: false, reason: "agent_busy" }],
]);

export function parseMuseConnection(input: unknown): Result<ConnectionByKind["muse"], FieldError> {
	const parsed = connectionSchema.safeParse(input);
	if (parsed.success) return { ok: true, value: parsed.data };
	const issue = parsed.error.issues[0];
	return { ok: false, error: { field: String(issue?.path[0] ?? "connection"), message: issue?.message ?? "invalid" } };
}

function sendFailure(err: unknown): WakeResult {
	const code = err instanceof Error && "code" in err && typeof err.code === "string" ? err.code : null;
	console.error("muse wake mail failed", code ?? String(err));
	if (code === null) return err instanceof TypeError ? { ok: false, retry: false, reason: "wake_rejected" } : { ok: false, retry: true };
	return SEND_FAILURES.get(code) ?? { ok: false, retry: false, reason: "wake_rejected" };
}

export function museAdapter(deps: AgentDeps): AgentAdapter<"muse"> {
	return {
		parseConnection: parseMuseConnection,
		answerTimeoutMs: JOB_TTL_MS,
		async wake(conn, req) {
			if (conn.wake === "poll") return { ok: true, runRef: null, thread: null };
			const from = `${conn.relayLocal}@${deps.mailDomain}`;
			const to = conn.museAddress;
			const thread = req.thread?.from === from && req.thread.to === to ? req.thread : null;
			const threadTag = thread?.threadTag ?? newThreadTag();
			try {
				const sent = await deps.email.send({
					from,
					to,
					subject: `[line2bot:${threadTag}] ${SUBJECT_LABEL[req.origin]}`,
					text: req.prompt,
					...(thread ? { headers: { "In-Reply-To": thread.lastMessageId, References: thread.lastMessageId } } : {}),
				});
				return { ok: true, runRef: sent.messageId, thread: { threadTag, lastMessageId: sent.messageId, from, to } };
			} catch (err) {
				return sendFailure(err);
			}
		},
	};
}
