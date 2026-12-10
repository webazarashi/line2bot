import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRequest } from "../../src/agents/adapter.ts";
import { grokAdapter, parseGrokConnection } from "../../src/agents/grok.ts";
import { newJobRef } from "../../src/domain/ids.ts";
import { shortTimeouts, untilAborted } from "../timeouts.ts";

const CURSOR = ["api2.cursor.sh"];
const KEY = "crsr_key";
const grok = (webhookUrl: string) => ({ kind: "grok", webhookUrl, webhookKey: KEY });
const request = (): AgentRequest => ({ ref: newJobRef(), prompt: "p", origin: "dm", thread: null });

afterEach(() => {
	vi.restoreAllMocks();
});

describe("grok connection", () => {
	it("accepts only a webhook under /automations/webhook/ on a listed host", () => {
		expect(parseGrokConnection(grok("https://api2.cursor.sh/automations/webhook/r1"), CURSOR)).toMatchObject({ ok: true });
		for (const url of [
			"https://evil.example/automations/webhook/r1",
			"https://api2.cursor.sh.evil.example/automations/webhook/r1",
			"https://api2.cursor.sh/other/r1",
			"https://api2.cursor.sh:8443/automations/webhook/r1",
			"http://api2.cursor.sh/automations/webhook/r1",
			"http://127.0.0.1:8789/automations/webhook/r1",
		]) {
			expect(parseGrokConnection(grok(url), CURSOR), url).toMatchObject({ ok: false, error: { field: "webhookUrl" } });
		}
	});

	it("accepts loopback http only when the list names it", () => {
		const local = ["127.0.0.1:8789"];
		expect(parseGrokConnection(grok("http://127.0.0.1:8789/automations/webhook/r1"), local)).toMatchObject({ ok: true });
		expect(parseGrokConnection(grok("http://127.0.0.1:9999/automations/webhook/r1"), local)).toMatchObject({ ok: false });
		expect(parseGrokConnection(grok("https://api2.cursor.sh/automations/webhook/r1"), local)).toMatchObject({ ok: false });
	});
});

describe("grok wake", () => {
	it("waits 35 minutes for an answer, past the 30-minute approval card", () => {
		expect(grokAdapter(CURSOR).answerTimeoutMs).toBe(35 * 60_000);
	});

	it("does not send to a stored URL whose host is no longer listed", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		const result = await grokAdapter(CURSOR).wake({ kind: "grok", webhookUrl: "https://old.example/automations/webhook/r1", webhookKey: KEY }, request());
		expect(result).toEqual({ ok: false, retry: false, reason: "wake_rejected" });
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("gives up on a wake that never answers after at most 10 s and retries later", async () => {
		const limits = shortTimeouts();
		vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => untilAborted(init?.signal));
		const result = await grokAdapter(CURSOR).wake({ kind: "grok", webhookUrl: "https://api2.cursor.sh/automations/webhook/r1", webhookKey: KEY }, request());
		expect(result).toEqual({ ok: false, retry: true });
		expect(limits).toHaveLength(1);
		expect(limits[0]).toBeLessThanOrEqual(10_000);
	});

	it("does not retry a bad key, a paused routine or a rate limit, and retries server errors, deciding by status before the body", async () => {
		const cases: [number, string, object][] = [
			[200, JSON.stringify({ success: true, runUuid: "run-7" }), { ok: true, runRef: "run-7", thread: null }],
			[401, JSON.stringify({ error: "Unauthorized" }), { ok: false, retry: false, reason: "agent_key_invalid" }],
			[400, JSON.stringify({ error: "Automation is disabled" }), { ok: false, retry: false, reason: "agent_paused" }],
			[429, "", { ok: false, retry: false, reason: "agent_busy" }],
			[400, JSON.stringify({ error: "Automation run rate limit exceeded" }), { ok: false, retry: false, reason: "agent_busy" }],
			[503, "unavailable", { ok: false, retry: true }],
			[503, JSON.stringify({ error: "upstream rate limit service unavailable" }), { ok: false, retry: true }],
			[401, JSON.stringify({ error: "Unauthorized; rate limit applies" }), { ok: false, retry: false, reason: "agent_key_invalid" }],
			[403, JSON.stringify({ error: "rate limit" }), { ok: false, retry: false, reason: "wake_rejected" }],
			[403, "forbidden", { ok: false, retry: false, reason: "wake_rejected" }],
			[200, JSON.stringify({ success: false }), { ok: false, retry: false, reason: "wake_rejected" }],
		];
		for (const [status, body, expected] of cases) {
			vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(body, { status }));
			const result = await grokAdapter(CURSOR).wake({ kind: "grok", webhookUrl: "https://api2.cursor.sh/automations/webhook/r1", webhookKey: KEY }, request());
			expect(result, `${status} ${body}`).toEqual(expected);
		}
	});

	it("rejects a redirect instead of following it", async () => {
		const hits: string[] = [];
		const server = createServer((req, res) => {
			hits.push(req.url ?? "");
			if (req.url === "/automations/webhook/r1") {
				res.writeHead(307, { location: "/automations/webhook/elsewhere" }).end();
				return;
			}
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ success: true, runUuid: "run-1" }));
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const address = server.address();
		const host = `127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
		try {
			const result = await grokAdapter([host]).wake({ kind: "grok", webhookUrl: `http://${host}/automations/webhook/r1`, webhookKey: KEY }, request());
			expect(result).toEqual({ ok: false, retry: false, reason: "wake_rejected" });
			expect(hits).toEqual(["/automations/webhook/r1"]);
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	});
});
