import { type JobId, parseJobId } from "./ids.ts";

export type PostbackData =
	| { k: "pk"; job: JobId }
	| { k: "sel"; job: JobId; idx: number }
	| { k: "btn"; job: JobId; idx: number };

export const POSTBACK_MAX = 40;

export function encodePostback(data: PostbackData): string {
	return data.k === "pk" ? `1|pk|${data.job}` : `1|${data.k}|${data.job}|${data.idx}`;
}

export function decodePostback(raw: string): PostbackData | null {
	if (raw.length > POSTBACK_MAX) return null;
	const [version, kind, jobRaw, idxRaw, ...rest] = raw.split("|");
	if (version !== "1" || jobRaw === undefined || rest.length > 0) return null;
	const job = parseJobId(jobRaw);
	if (!job) return null;
	if (kind === "pk") return idxRaw === undefined ? { k: "pk", job } : null;
	if (kind !== "sel" && kind !== "btn") return null;
	if (idxRaw === undefined || !/^(0|[1-9][0-9]?)$/.test(idxRaw)) return null;
	return { k: kind, job, idx: Number(idxRaw) };
}
