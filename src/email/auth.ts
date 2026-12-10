const CLOUDFLARE_AUTHSERV_ID = "mx.cloudflare.net";

function headerBlock(raw: string): string[] {
	const end = raw.search(/\r?\n\r?\n/);
	return (end === -1 ? raw : raw.slice(0, end)).split(/\r?\n/);
}

const FIELD = /^([^\s:]+)[ \t]*:(.*)$/;

function firstField(lines: string[], name: string): string | null {
	const start = lines.findIndex((line) => FIELD.exec(line)?.[1]?.toLowerCase() === name);
	if (start === -1) return null;
	let value = FIELD.exec(lines[start] ?? "")?.[2] ?? "";
	for (const line of lines.slice(start + 1)) {
		if (!/^[ \t]/.test(line)) break;
		value += ` ${line.trim()}`;
	}
	return value;
}

function withoutComments(value: string): string {
	let depth = 0;
	let out = "";
	for (const ch of value) {
		if (ch === "(") depth += 1;
		else if (ch === ")" && depth > 0) depth -= 1;
		else if (depth === 0) out += ch;
	}
	return out;
}

export function dmarcPasses(raw: string, fromAddress: string): boolean {
	const field = firstField(headerBlock(raw), "authentication-results");
	if (field === null) return false;
	const [authserv = "", ...results] = withoutComments(field)
		.split(";")
		.map((part) => part.trim());
	if (authserv.split(/\s+/)[0]?.toLowerCase() !== CLOUDFLARE_AUTHSERV_ID) return false;
	const dmarc = results.find((result) => /^dmarc\s*=/i.test(result));
	if (!dmarc || !/^dmarc\s*=\s*pass\b/i.test(dmarc)) return false;
	const headerFrom = /\bheader\.from\s*=\s*"?([^\s";]+)/i.exec(dmarc)?.[1]?.toLowerCase();
	const fromDomain = fromAddress.slice(fromAddress.lastIndexOf("@") + 1).toLowerCase();
	return fromDomain.length > 0 && headerFrom === fromDomain;
}
