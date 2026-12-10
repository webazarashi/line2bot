function decodeBase64(s: string): Uint8Array<ArrayBuffer> | null {
	try {
		return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
	} catch {
		return null;
	}
}

export async function verifySignature(channelSecret: string, rawBody: ArrayBuffer, signature: string | null): Promise<boolean> {
	if (!signature) return false;
	const expected = decodeBase64(signature);
	if (!expected) return false;
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(channelSecret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	return crypto.subtle.verify("HMAC", key, expected, rawBody);
}
