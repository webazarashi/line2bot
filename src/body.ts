export const WEBHOOK_BODY_MAX = 1024 * 1024;
export const JSON_BODY_MAX = 64 * 1024;

export async function readBody(request: Request, limit: number): Promise<ArrayBuffer | null> {
	if (Number(request.headers.get("content-length") ?? 0) > limit) return null;
	const stream: ReadableStream<Uint8Array> | null = request.body;
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of stream ?? []) {
		size += chunk.byteLength;
		if (size > limit) return null;
		chunks.push(chunk);
	}
	const body = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return body.buffer;
}
