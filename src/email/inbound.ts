import PostalMime from "postal-mime";
import { parseConfig } from "../config.ts";
import { isRelayLocal } from "../domain/ids.ts";
import { D1Store } from "../store/d1.ts";
import { dmarcPasses } from "./auth.ts";
import { museVerificationCode, saveRelayCode } from "./relay-inbox.ts";

const MAIL_MAX_BYTES = 1024 * 1024;

function relayLocalOf(to: string, mailDomain: string): string | null {
	const address = to.toLowerCase();
	const at = address.lastIndexOf("@");
	const local = address.slice(0, at);
	return address.slice(at + 1) === mailDomain && isRelayLocal(local) ? local : null;
}

export async function handleEmail(message: ForwardableEmailMessage, env: Env): Promise<void> {
	const config = parseConfig(env);
	const relayLocal = relayLocalOf(message.to, config.mailDomain);
	if (!relayLocal) return message.setReject("Unknown recipient");
	if (message.rawSize > MAIL_MAX_BYTES) return;
	const raw = await new Response(message.raw).arrayBuffer();
	const mail = await PostalMime.parse(raw).catch(() => null);
	if (!mail) return;
	const from = mail.from?.address?.toLowerCase() ?? "";
	const fromDomain = from.slice(from.lastIndexOf("@") + 1);
	const code = museVerificationCode(mail.subject ?? "", mail.text ?? "");
	const fromMuse = config.museMailDomains.some((domain) => fromDomain === domain || fromDomain.endsWith(`.${domain}`));
	const dmarc = dmarcPasses(new TextDecoder().decode(raw), from);
	const userId = code !== null && fromMuse && dmarc ? await new D1Store(env.DB, config).userByRelayLocal(relayLocal) : null;
	// Why a mail was kept or dropped, without the address, the subject or the code.
	console.log(JSON.stringify({ relayMail: userId ? "kept" : "dropped", fromDomain, fromMuse, dmarc, codeFound: code !== null, owner: userId !== null }));
	if (code !== null && userId) await saveRelayCode(env.DB, userId, { code, receivedAt: Date.now() });
}
