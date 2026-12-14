import { randomBytes, randomUUID } from "node:crypto";
import { bearer, listen, sendJson, sleep, type Listening } from "./http.ts";

export type Button = { label: string; value: string };
/** `tool` forces a send tool; left out, the fake reads the one the prompt names,
 *  which is how a real agent is told which of the two a request needs. */
export type Script = { delayMs: number; text: string; buttons?: Button[]; card?: Record<string, unknown>; tool?: string };
export type McpOutcome = { status: string | null; result: unknown; error: string | null };
export type AgentRun = {
	at: number;
	routine: string;
	botName: string;
	body: string;
	requestId: string | null;
	prompt: string | null;
	script: Script | null;
	mcp: McpOutcome | null;
};

type Routine = { botName: string; key: string; mcpBearer: string | null; scripts: Script[] };

const MCP_PROTOCOL_VERSION = "2025-06-18";
const SEND_TOOL_IN_PROMPT = /reply_to_line/;

export class FakeAgent {
	readonly runs: AgentRun[] = [];
	mcpUrl: string | null = null;
	private server: Listening | null = null;
	private readonly routines = new Map<string, Routine>();
	private readonly pending = new Set<Promise<void>>();

	async start(): Promise<this> {
		this.server = await listen((req, res, body) => {
			const id = /^\/automations\/webhook\/([^/]+)$/.exec(new URL(req.url ?? "/", "http://fake").pathname)?.[1];
			const routine = id ? this.routines.get(id) : undefined;
			if (req.method !== "POST" || !id || !routine) return sendJson(res, 404, { code: "not_found" });
			if (bearer(req) !== routine.key) return sendJson(res, 401, { code: "error", message: "Invalid API key" });
			const parsed = parseObject(body);
			const run: AgentRun = {
				at: Date.now(),
				routine: id,
				botName: routine.botName,
				body,
				requestId: typeof parsed?.request_id === "string" ? parsed.request_id : null,
				prompt: typeof parsed?.prompt === "string" ? parsed.prompt : null,
				script: routine.scripts.shift() ?? null,
				mcp: null,
			};
			this.runs.push(run);
			sendJson(res, 200, { success: true, runUuid: randomUUID() });
			if (run.script) this.track(this.answer(routine, run, run.script));
		});
		return this;
	}

	async close(): Promise<void> {
		await this.server?.close();
		this.server = null;
	}

	get host(): string {
		if (!this.server) throw new Error("fake agent is not started");
		return new URL(this.server.url).host;
	}

	addRoutine(botName: string): { id: string; url: string; key: string } {
		if (!this.server) throw new Error("fake agent is not started");
		const id = randomBytes(8).toString("hex");
		const key = `crsr_${randomBytes(24).toString("hex")}`;
		this.routines.set(id, { botName, key, mcpBearer: null, scripts: [] });
		return { id, url: `${this.server.url}/automations/webhook/${id}`, key };
	}

	setMcpBearer(routine: string, token: string): void {
		this.mustGet(routine).mcpBearer = token;
	}

	script(routine: string, script: Script): void {
		this.mustGet(routine).scripts.push(script);
	}

	runsOf(routine: string): AgentRun[] {
		return this.runs.filter((run) => run.routine === routine);
	}

	async settled(): Promise<void> {
		while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
	}

	private async answer(routine: Routine, run: AgentRun, script: Script): Promise<void> {
		await sleep(script.delayMs);
		if (!this.mcpUrl || !routine.mcpBearer || !run.requestId) {
			run.mcp = { status: null, result: null, error: "no MCP url, bearer or request_id" };
			return;
		}
		const tool = script.tool ?? SEND_TOOL_IN_PROMPT.exec(run.prompt ?? "")?.[0];
		if (!tool) {
			run.mcp = { status: null, result: null, error: "the prompt names no line2bot send tool" };
			return;
		}
		run.mcp = await callTool(this.mcpUrl, routine.mcpBearer, tool, {
			request_id: run.requestId,
			text: script.text,
			...(script.buttons && { buttons: script.buttons }),
			...(script.card && { card: script.card }),
		});
	}

	private track(work: Promise<void>): void {
		const tracked = work.finally(() => this.pending.delete(tracked));
		this.pending.add(tracked);
	}

	private mustGet(routine: string): Routine {
		const found = this.routines.get(routine);
		if (!found) throw new Error(`unknown routine ${routine}`);
		return found;
	}
}

export async function callTool(mcpUrl: string, token: string, name: string, args: Record<string, unknown>): Promise<McpOutcome> {
	const headers: Record<string, string> = {
		authorization: `Bearer ${token}`,
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
	};
	try {
		const init = await rpc(mcpUrl, headers, {
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "line2bot-e2e-fake-agent", version: "0.0.0" } },
		});
		if (init.message?.error) return { status: null, result: init.message, error: `initialize failed: ${JSON.stringify(init.message.error)}` };
		headers["mcp-protocol-version"] = init.message?.result?.protocolVersion ?? MCP_PROTOCOL_VERSION;
		if (init.sessionId) headers["mcp-session-id"] = init.sessionId;
		await rpc(mcpUrl, headers, { jsonrpc: "2.0", method: "notifications/initialized" });
		const call = await rpc(mcpUrl, headers, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });
		const result = call.message?.result;
		if (!result) return { status: null, result: call.message, error: `tools/call failed: ${JSON.stringify(call.message)}` };
		return { status: toolStatus(result), result, error: result.isError ? JSON.stringify(result.content) : null };
	} catch (error) {
		return { status: null, result: null, error: String(error) };
	}
}

async function rpc(url: string, headers: Record<string, string>, message: Record<string, unknown>): Promise<{ sessionId: string | null; message: any }> {
	const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(message) });
	const sessionId = res.headers.get("mcp-session-id");
	const text = await res.text();
	if (!("id" in message)) return { sessionId, message: null };
	if (!res.ok) throw new Error(`MCP ${message.method} answered HTTP ${res.status}: ${text.slice(0, 200)}`);
	if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
		const events = text.split(/\r?\n\r?\n/).map((block) =>
			block
				.split(/\r?\n/)
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice(5).trimStart())
				.join("\n"),
		);
		const match = events.map(parseObject).find((parsed) => parsed?.id === message.id);
		return { sessionId, message: match ?? null };
	}
	return { sessionId, message: parseObject(text) };
}

function toolStatus(result: any): string | null {
	if (typeof result.structuredContent?.status === "string") return result.structuredContent.status;
	for (const part of result.content ?? []) {
		const parsed = part?.type === "text" ? parseObject(part.text) : null;
		if (typeof parsed?.status === "string") return parsed.status;
	}
	return null;
}

function parseObject(text: string): Record<string, any> | null {
	try {
		const value = JSON.parse(text);
		return value && typeof value === "object" ? value : null;
	} catch {
		return null;
	}
}
