import { applyD1Migrations, createScheduledController } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { expect, it } from "vitest";
import { parseConfig } from "../../src/config.ts";
import worker from "../../src/index.ts";
import { issueMcpToken } from "../../src/mcp/tokens.ts";
import { linkedUser, sign } from "./fakes.ts";
import { userId } from "./helpers.ts";

it("answers GET /healthz with ok", async () => {
	const res = await exports.default.fetch("https://line2bot.test/healthz");
	expect(res.status).toBe(200);
	expect(await res.text()).toBe("ok");
});

it("routes /mcp to the MCP server and /api/* to the mini app API, both behind a bearer", async () => {
	expect((await exports.default.fetch("https://line2bot.test/mcp", { method: "POST" })).status).toBe(401);
	expect((await exports.default.fetch("https://line2bot.test/api/me")).status).toBe(401);
	expect((await exports.default.fetch("https://line2bot.test/nope")).status).toBe(404);
});

it("rejects a webhook whose signature does not match the raw body", async () => {
	const res = await exports.default.fetch("https://line2bot.test/webhook", {
		method: "POST",
		headers: { "x-line-signature": "AAAA" },
		body: '{"destination":"U0","events":[]}',
	});
	expect(res.status).toBe(401);
});

it("rejects a webhook without a signature header before reading its body", async () => {
	const endless = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => {}) });
	const res = await exports.default.fetch("https://line2bot.test/webhook", { method: "POST", body: endless });
	expect(res.status).toBe(401);
});

it("answers 413 to a webhook body over 1 MiB, even when it is signed", async () => {
	const body = JSON.stringify({ destination: "Ubot", events: [], pad: "x".repeat(1024 * 1024) });
	const res = await exports.default.fetch("https://line2bot.test/webhook", { method: "POST", headers: { "x-line-signature": await sign(body) }, body });
	expect(res.status).toBe(413);
});

it("answers 413 to a mini app or MCP body over 64 KiB", async () => {
	const big = JSON.stringify({ idToken: "x".repeat(64 * 1024) });
	const session = await exports.default.fetch("https://line2bot.test/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: big });
	expect(session.status).toBe(413);
	expect(await session.json()).toEqual({ error: "payload_too_large" });

	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
	const owner = userId(0x15);
	await linkedUser(owner, "たくや");
	const token = await issueMcpToken(env.DB, owner, "grok", Date.now());
	const mcp = await exports.default.fetch("https://line2bot.test/mcp", {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { pad: "x".repeat(64 * 1024) } }),
	});
	expect(mcp.status).toBe(413);
});

it("purges expired D1 rows on the hourly cron", async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
	await env.DB.prepare("INSERT INTO job_refs (ref, chat_id, owner_id, created_at, expires_at) VALUES ('old', 'x', NULL, 0, 10), ('new', 'x', NULL, 0, ?)")
		.bind(Date.now() + 60_000)
		.run();
	await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: "0 * * * *" }), env);
	const { results } = await env.DB.prepare("SELECT ref FROM job_refs ORDER BY ref").all();
	expect(results).toEqual([{ ref: "new" }]);
});

it("applies D1 migrations that create every table the design names", async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
	const { results } = await env.DB.prepare(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'follows', 'connections', 'mcp_tokens', 'watch_keys', 'group_links', 'job_refs', 'relay_inbox', 'app_meta') ORDER BY name",
	).all<{ name: string }>();
	// relay_inbox has been unused since Muse stopped being woken by mail; no migration drops a table.
	expect(results.map((r) => r.name)).toEqual(["connections", "follows", "group_links", "job_refs", "mcp_tokens", "relay_inbox", "users", "watch_keys"]);
});

it("links LINE messages to the MINI App URL once a LIFF ID is set, and to /app/ before that", () => {
	expect(parseConfig({ ...env, MINIAPP_LIFF_ID: "" }).appUrl).toBe(`${env.PUBLIC_BASE_URL}/app/`);
	expect(parseConfig({ ...env, MINIAPP_LIFF_ID: "1234567890-abcd1234" }).appUrl).toBe("https://miniapp.line.me/1234567890-abcd1234");
	expect(() => parseConfig({ ...env, MINIAPP_LIFF_ID: "https://evil.example/" })).toThrow();
});
