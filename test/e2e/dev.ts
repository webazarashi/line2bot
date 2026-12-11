import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { FakeAgent } from "./fake-agent.ts";
import { BOT_MENTION, FakeLine, lineGroupId, lineUserId } from "./fake-line.ts";
import { listen, sendJson, sleep, waitFor } from "./http.ts";

const root = join(import.meta.dirname, "..", "..");
const port = Number(process.env.PORT ?? 8787);
const worker = `http://localhost:${port}`;

const migrated = spawnSync("pnpm", ["run", "--silent", "db:migrate:local"], { cwd: root, encoding: "utf8", env: { ...process.env, CI: "1" } });
if (migrated.status !== 0) throw new Error(`pnpm run db:migrate:local failed:\n${migrated.stdout}${migrated.stderr}`);

const line = await new FakeLine({
	channelSecret: randomBytes(16).toString("hex"),
	accessToken: randomBytes(32).toString("base64url"),
	loginChannelId: "2000000000",
	botUserId: lineUserId(),
	tokenTtlMs: 60_000,
}).start();
const agent = await new FakeAgent().start();
line.target = worker;
agent.mcpUrl = `${worker}/mcp`;
const routine = agent.addRoutine("dev");

const control = await listen(async (req, res, body) => {
	if (req.method !== "POST" || req.url !== "/group") return sendJson(res, 404, { message: "POST /group {userId, name?}" });
	const input: { userId?: unknown; name?: unknown } = JSON.parse(body || "{}");
	if (typeof input.userId !== "string") return sendJson(res, 400, { message: "userId is required" });
	const groupId = lineGroupId();
	line.setGroup(groupId, typeof input.name === "string" ? input.name : "開発用グループ", [input.userId]);
	await line.send([line.join(groupId)]);
	await line.send([line.text({ type: "group", groupId, userId: input.userId }, `${BOT_MENTION} こんにちは`)]);
	sendJson(res, 200, { groupId });
});

const devServer = spawn("cf", ["dev", "--", "--port", String(port), "--strictPort"], {
	cwd: root,
	detached: true,
	stdio: ["ignore", "inherit", "inherit"],
	env: {
		...process.env,
		LINE_API_BASE: line.url,
		LINE_LOGIN_BASE: line.url,
		LINE_CHANNEL_SECRET: line.options.channelSecret,
		LINE_CHANNEL_TOKEN: line.options.accessToken,
		MINIAPP_CHANNEL_ID: line.options.loginChannelId,
		RETENTION_MODE: "strict",
		GROK_WEBHOOK_HOSTS: agent.host,
		CONNECTION_KEK: randomBytes(32).toString("base64"),
		SESSION_KEY: randomBytes(32).toString("base64"),
	},
});

async function stop(): Promise<never> {
	if (devServer.pid && devServer.exitCode === null) {
		try {
			process.kill(-devServer.pid, "SIGTERM");
		} catch {}
		await sleep(1000);
	}
	await Promise.allSettled([line.close(), agent.close(), control.close()]);
	process.exit(0);
}
const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM"];
for (const signal of signals) process.once(signal, () => void stop());

await waitFor("cf dev to answer GET /healthz", async () => (await fetch(`${worker}/healthz`).catch(() => null))?.ok, 90_000);
console.log(`
line2bot dev with fake LINE and fake Grok

  mini app        ${worker}/app/
  Grok POST URL   ${routine.url}
  Grok key        ${routine.key}
  add a group     curl -X POST ${control.url}/group -d '{"userId":"U…"}'
`);
