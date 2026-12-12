/** An endpoint is one string: `ws://100.x.y.z:7421/v1#<token>`. The scheme picks the adapter. */
export interface ParsedEndpoint {
	scheme: string;
	/** URL without the fragment. */
	url: string;
	token: string;
}

export function parseEndpoint(endpoint: string): ParsedEndpoint {
	const hash = endpoint.indexOf('#');
	if (hash < 0) throw new Error('endpoint has no token (#...)');
	const url = endpoint.slice(0, hash);
	const token = decodeURIComponent(endpoint.slice(hash + 1));
	const m = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url);
	if (!m || !token) throw new Error(`bad endpoint ${url}`);
	return { scheme: m[1]!.toLowerCase(), url, token };
}

export function formatEndpoint(url: string, token: string): string {
	return `${url}#${encodeURIComponent(token)}`;
}

/** First frame on a fresh connection, before any protocol message. */
export interface AuthFrame {
	auth: string;
	device?: { kind?: string; name?: string };
}
export type AuthReply = { ok: true; deviceId: string } | { ok: false; error: string };
