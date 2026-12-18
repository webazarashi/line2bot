// An optional shortcut for one owner, the person who runs this deployment: a relay of their
// own (MuseKnock's /v1/hooks/custom, or anything that takes the same POST) that posts into
// their Muse chat, so Muse starts without waiting for its hook to read the watch URL. The
// relay is told a request_id and nothing else; the request is still read over MCP.
import { z } from "zod";
import { type JobRef, type LineUserId, parseLineUserId } from "../domain/ids.ts";

export type MuseRelay = { url: string; token: string; owner: LineUserId };

/**
 * How long a request the relay took stays off the watch URL. Muse answers in about a minute;
 * past this the hook picks the request up, in case the relay took it and never delivered it.
 */
export const RELAY_HOLD_MS = 5 * 60_000;
const KNOCK_TIMEOUT_MS = 5_000;

const relayEnv = z.object({
	MUSE_RELAY_URL: z.url({ protocol: /^https$/ }),
	MUSE_RELAY_TOKEN: z.string().min(1),
	MUSE_RELAY_OWNER: z.string().transform((s, ctx) => {
		const owner = parseLineUserId(s);
		if (owner) return owner;
		ctx.addIssue({ code: "custom", message: "MUSE_RELAY_OWNER must be a LINE user id" });
		return z.NEVER;
	}),
});

/**
 * Null unless all three are set and well formed. A mistake here must not stop the bot for
 * everyone else, so it is logged by name, never by value, and the relay is left off.
 */
export function parseMuseRelay(env: object): MuseRelay | null {
	if (!Object.keys(relayEnv.shape).some((name) => name in env)) return null;
	const parsed = relayEnv.safeParse(env);
	if (parsed.success) return { url: parsed.data.MUSE_RELAY_URL, token: parsed.data.MUSE_RELAY_TOKEN, owner: parsed.data.MUSE_RELAY_OWNER };
	console.error("muse relay is off, check", parsed.error.issues.map((issue) => String(issue.path[0])).join(", "));
	return null;
}

/** True once the relay has taken the notice. The ref is the idempotency key, so a retried dispatch knocks once. */
export async function knock(relay: MuseRelay, ref: JobRef): Promise<boolean> {
	try {
		const res = await fetch(relay.url, {
			method: "POST",
			redirect: "manual",
			signal: AbortSignal.timeout(KNOCK_TIMEOUT_MS),
			headers: {
				Authorization: `Bearer ${relay.token}`,
				"Content-Type": "application/json",
				"X-Event-Type": "line2bot-request",
				"Idempotency-Key": ref,
			},
			body: JSON.stringify({ request_id: ref }),
		});
		await res.body?.cancel();
		if (res.ok) return true;
		console.error("muse relay refused", res.status);
	} catch (err) {
		console.error("muse relay unreachable", err instanceof Error ? err.name : "unknown");
	}
	return false;
}
