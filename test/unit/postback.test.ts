import { describe, expect, it } from "vitest";
import { newJobId } from "../../src/domain/ids.ts";
import { decodePostback, encodePostback, POSTBACK_MAX, type PostbackData } from "../../src/domain/postback.ts";

describe("postback data", () => {
	const job = newJobId(Date.UTC(2026, 11, 9));

	it.each<PostbackData>([
		{ k: "pk", job },
		{ k: "sel", job, idx: 11 },
		{ k: "btn", job, idx: 3 },
	])("round-trips %o within the 40-char budget", (data) => {
		const raw = encodePostback(data);
		expect(raw.length).toBeLessThanOrEqual(POSTBACK_MAX);
		expect(decodePostback(raw)).toEqual(data);
	});

	it.each(["2|pk|" + job, "1|zz|" + job, "1|pk|not-a-job", "1|sel|" + job, "1|sel|" + job + "|x", "1|sel|" + job + "|01", "1|pk|" + job + "|1", ""])(
		"rejects %s",
		(raw) => {
			expect(decodePostback(raw)).toBeNull();
		},
	);
});
