import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>;
export type Listening = { url: string; close: () => Promise<void> };

export async function listen(handler: Handler, port = 0): Promise<Listening> {
	const server = createServer(async (req, res) => {
		try {
			await handler(req, res, await readBody(req));
		} catch (error) {
			if (!res.headersSent) sendJson(res, 500, { message: String(error) });
			else res.end();
		}
	});
	await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
	const { port: bound } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${bound}`,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

export async function freePort(): Promise<number> {
	const probe = await listen(() => {});
	const port = Number(new URL(probe.url).port);
	await probe.close();
	return port;
}

async function readBody(req: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString("utf8");
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(body));
}

export function bearer(req: IncomingMessage): string | null {
	const match = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
	return match?.[1] ?? null;
}

export async function waitFor<T>(
	label: string,
	probe: () => T | null | undefined | false | Promise<T | null | undefined | false>,
	timeoutMs = 10_000,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = await probe();
		if (value) return value;
		if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for: ${label}`);
		await sleep(50);
	}
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
