import { describe, expect, it } from "vitest";
import { museAdapter, parseMuseConnection } from "../../src/agents/muse.ts";
import { newJobRef } from "../../src/domain/ids.ts";
import { JOB_TTL_MS } from "../../src/domain/job.ts";

describe("muse connection", () => {
	it("is the kind and nothing else", () => {
		expect(parseMuseConnection({ kind: "muse" })).toEqual({ ok: true, value: { kind: "muse" } });
	});

	// The one Muse link saved while Muse was woken by mail still holds both addresses.
	it("reads a connection saved in the mail days, dropping the addresses it no longer needs", () => {
		const legacy = { kind: "muse", museAddress: "taro@muse.ai", relayLocal: "m-abcdefghijklmnop", wake: "poll" };
		expect(parseMuseConnection(legacy)).toEqual({ ok: true, value: { kind: "muse" } });
	});

	it("rejects any other kind", () => {
		expect(parseMuseConnection({ kind: "grok" })).toMatchObject({ ok: false, error: { field: "kind" } });
	});
});

describe("muse wake", () => {
	// Muse's own hook comes to the watch URL, so there is nothing to send and nothing to fail.
	it("hands the job over at once, without a run to track", async () => {
		expect(await museAdapter.wake({ kind: "muse" }, { ref: newJobRef(), prompt: "記録" })).toEqual({ ok: true, runRef: null });
	});

	it("waits for an answer as long as the job lives", () => {
		expect(museAdapter.answerTimeoutMs).toBe(JOB_TTL_MS);
	});
});
