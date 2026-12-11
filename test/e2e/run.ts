import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeAgent } from "./fake-agent.ts";
import { FakeLine, lineUserId, sign } from "./fake-line.ts";
import { AppClient, checkInvariants, mark, type Ctx } from "./harness.ts";
import { freePort, sleep, waitFor } from "./http.ts";

const REPLY_WINDOW_MS = 3000;
const BOOT_TIMEOUT_MS = 90_000;
const SCENARIO_TIMEOUT_MS = 120_000;
const root = join(import.meta.dirname, "..", "..");
const logPath = join(tmpdir(), `line2bot-e2e-${Date.now()}.log`);

const line = new FakeLine({
	channelSecret: randomBytes(16).toString("hex"),
	accessToken: randomBytes(32).toString("base64url"),
	loginChannelId: "2000000000",
	botUserId: lineUserId(),
	tokenTtlMs: Number(process.env.FAKE_TOKEN_TTL_MS ?? 60_000),
});
const agent = new FakeAgent();
let devServer: ChildProcess | null = null;

async function main(): Promise<number> {
	migrate();
	await line.start();
	await agent.start();
	const port = await freePort();
	const worker = `http://localhost:${port}`;
	devServer = startDevServer(port);
	await waitUntilServing(worker, devServer);
	await requireApp(worker);
	line.target = worker;
	agent.mcpUrl = `${worker}/mcp`;
	const only = process.argv.slice(2);
	const scenarios = (await readdir(import.meta.dirname)).filter((file) => /^scenario-.+\.ts$/.test(file) && (only.length === 0 || only.some((name) => file.includes(name))));
	if (scenarios.length === 0) throw new Error(`no scenario file matches "${only.join(" ")}"`);
	const ctx: Ctx = { line, agent, worker, workerName: await workerName(worker), replyWindowMs: REPLY_WINDOW_MS, app: new AppClient(worker) };

	let failed = 0;
	for (const file of scenarios) {
		const started = Date.now();
		const since = mark(ctx);
		try {
			const scenario: (ctx: Ctx) => Promise<void> = (await import(join(import.meta.dirname, file))).default;
			await withTimeout(scenario(ctx), SCENARIO_TIMEOUT_MS, file);
			await agent.settled();
			checkInvariants(ctx, since);
			console.log(`ok   ${file} (${Date.now() - started} ms)`);
		} catch (error) {
			failed += 1;
			console.log(`FAIL ${file} (${Date.now() - started} ms)\n${indent(error instanceof Error ? error.message : String(error))}`);
		}
	}
	console.log(`\n${scenarios.length - failed}/${scenarios.length} scenarios passed. cf dev log: ${logPath}`);
	return failed === 0 ? 0 : 1;
}

function migrate(): void {
	const result = spawnSync("pnpm", ["run", "--silent", "db:migrate:local"], { cwd: root, encoding: "utf8", env: { ...process.env, CI: "1" } });
	if (result.status !== 0) throw new Error(`pnpm run db:migrate:local failed:\n${result.stdout}${result.stderr}`);
}

function startDevServer(port: number): ChildProcess {
	const log = createWriteStream(logPath);
	const child = spawn("cf", ["dev", "--", "--port", String(port), "--strictPort"], {
		cwd: root,
		detached: true,
		stdio: ["ignore", "pipe", "pipe"],
		env: {
			...process.env,
			LINE_API_BASE: line.url,
			LINE_LOGIN_BASE: line.url,
			LINE_CHANNEL_SECRET: line.options.channelSecret,
			LINE_CHANNEL_TOKEN: line.options.accessToken,
			MINIAPP_CHANNEL_ID: line.options.loginChannelId,
			REPLY_WINDOW_MS: String(REPLY_WINDOW_MS),
			RETENTION_MODE: "strict",
			GROK_WEBHOOK_HOSTS: agent.host,
			CONNECTION_KEK: randomBytes(32).toString("base64"),
			SESSION_KEY: randomBytes(32).toString("base64"),
		},
	});
	child.stdout?.pipe(log);
	child.stderr?.pipe(log);
	child.on("error", (error) => log.write(`spawn failed: ${error.message} (run through "pnpm run e2e" so node_modules/.bin is on PATH)\n`));
	return child;
}

async function waitUntilServing(worker: string, child: ChildProcess): Promise<void> {
	await waitFor(
		"cf dev to answer GET /healthz",
		async () => {
			if (child.exitCode !== null || child.signalCode !== null) throw new Error(`cf dev exited early:\n${logTail()}`);
			const res = await fetch(`${worker}/healthz`).catch(() => null);
			return res?.ok ?? false;
		},
		BOOT_TIMEOUT_MS,
	);
}

async function requireApp(worker: string): Promise<void> {
	const body = JSON.stringify({ destination: line.options.botUserId, events: [] });
	const res = await fetch(`${worker}/webhook`, {
		method: "POST",
		headers: { "content-type": "application/json", "x-line-signature": sign(body, line.options.channelSecret) },
		body,
	});
	if (res.status !== 200) {
		throw new Error(`app not ready: a signed empty POST /webhook answered ${res.status}, want 200. The Phase 1 Worker is not merged yet, or it does not read LINE_CHANNEL_SECRET.`);
	}
}

async function workerName(worker: string): Promise<string> {
	const res = await fetch(`${worker}/cdn-cgi/local/explorer/api/local/workers`);
	const workers = (await res.json()) as { result?: { name?: string }[] };
	const name = workers.result?.[0]?.name;
	if (!name) throw new Error(`Local Explorer listed no Worker: ${JSON.stringify(workers)}`);
	return name;
}

async function stop(): Promise<void> {
	const child = devServer;
	devServer = null;
	if (child?.pid && child.exitCode === null) {
		const exited = new Promise((resolve) => child.once("exit", resolve));
		killGroup(child.pid, "SIGTERM");
		await Promise.race([exited, sleep(5000)]);
		killGroup(child.pid, "SIGKILL");
	}
	await Promise.allSettled([line.close(), agent.close()]);
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
	try {
		process.kill(-pid, signal);
	} catch {}
}

function logTail(): string {
	try {
		return indent(readFileSync(logPath, "utf8").split("\n").slice(-40).join("\n"));
	} catch {
		return "  (no cf dev output)";
	}
}

function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`${label} did not finish within ${ms} ms`)), ms);
	});
	return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function indent(text: string): string {
	return text.replace(/^/gm, "  ");
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.once(signal, () => void stop().finally(() => process.exit(130)));
}

let code = 1;
try {
	code = await main();
} catch (error) {
	console.error(`e2e aborted: ${error instanceof Error ? error.message : String(error)}`);
} finally {
	await stop();
}
process.exit(code);
