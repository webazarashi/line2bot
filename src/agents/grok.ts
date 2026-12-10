import { z } from "zod";
import type { ConnectionByKind, FieldError, Result } from "../domain/types.ts";
import type { AgentAdapter } from "./adapter.ts";

const WEBHOOK_PATH = "/automations/webhook/";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);
const WAKE_TIMEOUT_MS = 10_000;

function isGrokWebhook(raw: string, hosts: readonly string[]): boolean {
	const url = URL.parse(raw);
	if (!url || !hosts.includes(url.host) || !url.pathname.startsWith(WEBHOOK_PATH)) return false;
	return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname));
}

const acceptedRun = z.object({ success: z.literal(true), runUuid: z.string().optional() });
const RATE_LIMITED = /rate limit/i;

function jsonOf(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

export function parseGrokConnection(input: unknown, hosts: readonly string[]): Result<ConnectionByKind["grok"], FieldError> {
	const parsed = z
		.object({
			kind: z.literal("grok"),
			webhookUrl: z.url().refine((s) => isGrokWebhook(s, hosts), "a Grok routine webhook URL"),
			webhookKey: z.string().min(1).max(512),
		})
		.safeParse(input);
	if (parsed.success) return { ok: true, value: parsed.data };
	const issue = parsed.error.issues[0];
	return { ok: false, error: { field: String(issue?.path[0] ?? "connection"), message: issue?.message ?? "invalid" } };
}

export function grokAdapter(hosts: readonly string[]): AgentAdapter<"grok"> {
	return {
		parseConnection: (input) => parseGrokConnection(input, hosts),
		answerTimeoutMs: 35 * 60_000,
		async wake(conn, req) {
			if (!isGrokWebhook(conn.webhookUrl, hosts)) return { ok: false, retry: false, reason: "wake_rejected" };
			let res: Response;
			try {
				res = await fetch(conn.webhookUrl, {
					method: "POST",
					redirect: "manual",
					signal: AbortSignal.timeout(WAKE_TIMEOUT_MS),
					headers: { Authorization: `Bearer ${conn.webhookKey}`, "Content-Type": "application/json" },
					body: JSON.stringify({ type: "line2bot.request", v: 1, request_id: req.ref, prompt: req.prompt }),
				});
			} catch {
				return { ok: false, retry: true };
			}
			const text = await res.text().catch(() => "");
			const accepted = res.status === 200 ? acceptedRun.safeParse(jsonOf(text)) : null;
			if (accepted?.success) return { ok: true, runRef: accepted.data.runUuid ?? null, thread: null };
			if (res.status === 429) return { ok: false, retry: false, reason: "agent_busy" };
			if (res.status === 401) return { ok: false, retry: false, reason: "agent_key_invalid" };
			if (res.status === 400) return { ok: false, retry: false, reason: RATE_LIMITED.test(text) ? "agent_busy" : "agent_paused" };
			if (res.status >= 500) return { ok: false, retry: true };
			return { ok: false, retry: false, reason: "wake_rejected" };
		},
	};
}
