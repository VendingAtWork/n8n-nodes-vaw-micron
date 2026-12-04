import { createHash, randomBytes } from 'node:crypto';

/** De enige URL die de credential ondertekent. Niet instelbaar: een veld in de credential kan een expressie zijn. */
export const MICRON_URL = 'https://micron.weimi24.com/v8/third-center-web/ext/history-order-page';

export type JsonWaarde =
	| string
	| number
	| boolean
	| null
	| undefined
	| JsonWaarde[]
	| { [k: string]: JsonWaarde };

/**
 * Compacte JSON, sleutels alfabetisch (ook genest), velden met null of undefined vallen weg.
 * Gelijk aan Python json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False).
 * Let op: sleutels op code-eenheid sorteren en getallen met JSON.stringify opmaken wijkt alleen af van de referentie bij
 * integer-achtige sleutels (JS zet die eerst) en bij floats; onze body heeft alleen tekst-sleutels en gehele getallen.
 */
export function paramJson(x: JsonWaarde): string {
	const schoon = (v: JsonWaarde): JsonWaarde => {
		if (Array.isArray(v)) return v.map((e) => (e === undefined ? null : schoon(e)));
		if (v !== null && typeof v === 'object') {
			const uit: Record<string, JsonWaarde> = {};
			for (const k of Object.keys(v).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
				const w = v[k];
				if (w === null || w === undefined) continue;
				uit[k] = schoon(w);
			}
			return uit;
		}
		if (typeof v === 'number' && !Number.isFinite(v)) {
			throw new Error('Micron: een parameter is geen eindig getal');
		}
		return v;
	};
	return JSON.stringify(schoon(x) ?? null);
}

/** SIGN = sha1_hex("secretKey=..,nonce=..,timestamp=..,appId=..,paramJson=.."). */
export function maakSign(o: {
	secret: string;
	nonce: string;
	timestamp: string;
	appId: string;
	paramJson: string;
}): string {
	return createHash('sha1')
		.update(
			`secretKey=${o.secret},nonce=${o.nonce},timestamp=${o.timestamp},appId=${o.appId},paramJson=${o.paramJson}`,
			'utf8',
		)
		.digest('hex');
}

/** 24 hex-tekens (binnen de 13 tot 32 die Micron vraagt). */
export const maakNonce = (): string => randomBytes(12).toString('hex');
