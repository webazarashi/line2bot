import { describe, expect, it } from "vitest";
import { dmarcPasses } from "../../src/email/auth.ts";
import { museVerificationCode } from "../../src/email/relay-inbox.ts";

const CF_PASS = "Authentication-Results: mx.cloudflare.net;\r\n\tdkim=pass header.d=muse.ai header.s=s1 header.b=abc;\r\n\tdmarc=pass header.from=muse.ai policy.dmarc=reject;\r\n\tspf=pass (mx.cloudflare.net: domain of taro@muse.ai designates 192.0.2.1 as permitted sender) smtp.mailfrom=taro@muse.ai";

function mail(...headers: string[]): string {
	return [...headers, "From: Taro <taro@muse.ai>", "Subject: Re: [line2bot] x", "", "本文", "Authentication-Results: mx.cloudflare.net; dmarc=pass"].join("\r\n");
}

describe("dmarcPasses", () => {
	it("passes when the first field is Cloudflare's and DMARC passed for the From domain", () => {
		expect(dmarcPasses(mail(CF_PASS), "taro@muse.ai")).toBe(true);
	});

	it("fails when the DMARC result does not name the From domain as header.from", () => {
		expect(dmarcPasses(mail("Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass"), "taro@muse.ai")).toBe(false);
		expect(dmarcPasses(mail("Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=evil.example"), "taro@muse.ai")).toBe(false);
	});

	it("reads only the first field, so a forged pass further down does not count", () => {
		const cfFail = "Authentication-Results: mx.cloudflare.net; dkim=none; dmarc=fail header.from=muse.ai; spf=softfail";
		expect(dmarcPasses(mail(cfFail, CF_PASS), "taro@muse.ai")).toBe(false);
		expect(dmarcPasses(mail("Authentication-Results: evil.example; dmarc=pass header.from=muse.ai", CF_PASS), "taro@muse.ai")).toBe(false);
		expect(dmarcPasses(mail("Subject: hi\r\n\tAuthentication-Results: mx.cloudflare.net; dmarc=pass"), "taro@muse.ai")).toBe(false);
	});

	it("fails without the field, for another From domain, and for a pass hidden in a comment", () => {
		expect(dmarcPasses(mail(), "taro@muse.ai")).toBe(false);
		expect(dmarcPasses(mail(CF_PASS), "taro@evil.example")).toBe(false);
		expect(dmarcPasses(mail("Authentication-Results: mx.cloudflare.net; spf=pass (dmarc=pass); dmarc=none"), "taro@muse.ai")).toBe(false);
	});
});

describe("museVerificationCode", () => {
	it("reads the code from the subject when Muse puts it there", () => {
		expect(museVerificationCode("Museメール認証コードは482913です", "認証コード\n\n  482913\n\n15分間有効です")).toBe("482913");
	});

	it("reads the code from the body when the subject masks it", () => {
		expect(museVerificationCode("Museメール認証コードは******です", "認証コード\n\n  482913\n\n15分間有効です")).toBe("482913");
		expect(museVerificationCode("Museメール認証コードは******です（再送）", "コード: 482913")).toBe("482913");
		expect(museVerificationCode("Your Muse verification code", "Code: 482913")).toBe("482913");
	});

	it("ignores other subjects, replies and forwards, and digits that are not exactly six", () => {
		for (const subject of ["Re: [line2bot:abcd2345] 明日の予定", "明日の予定 482913", "Re: Museメール認証コードは482913です", "Fwd: Museメール認証コードは******です", "FW: Muse verification code"]) {
			expect(museVerificationCode(subject, "認証コード 482913"), subject).toBeNull();
		}
		expect(museVerificationCode("Museメール認証コードは******です", "コード 1234567")).toBeNull();
	});
});
