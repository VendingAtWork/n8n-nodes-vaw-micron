import { createHash, randomBytes } from 'node:crypto';

/**
 * The Micron API (Weimi). Origin and path prefix are constants on purpose: a credential field can hold an expression,
 * so nothing that decides where a signature may go is configurable.
 */
export const MICRON_BASE_URL = 'https://micron.weimi24.com/v8/third-center-web';
export const ORDERS_URL = `${MICRON_BASE_URL}/ext/history-order-page`;
export const DEVICE_INFO_URL = `${MICRON_BASE_URL}/ext/device-info`;

/**
 * POST calls that only read. With access "Read only" these, and every GET under the base URL, are signed; every
 * other POST (stock, capacity, goods, doors, dispensing, commands) is refused before anything is sent.
 */
export const READ_ONLY_POST_PATHS: readonly string[] = [
	'/ext/history-order-page',
	'/ext/today-order-page',
	'/ext/order-detail',
	'/ext/goods/page',
	'/ext/goods/sale/page',
	'/ext/gravity/open/door/state',
];

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| JsonValue[]
	| { [k: string]: JsonValue };

/**
 * Compact JSON, keys sorted (also nested), fields that are null or undefined left out.
 * Equal to Python json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False).
 * Note: sorting keys by code unit and formatting numbers with JSON.stringify only differ from the reference for
 * integer-like keys (JS puts those first) and for floats.
 */
export function paramJson(x: JsonValue): string {
	const clean = (v: JsonValue): JsonValue => {
		if (Array.isArray(v)) return v.map((e) => (e === undefined ? null : clean(e)));
		if (v !== null && typeof v === 'object') {
			const out: Record<string, JsonValue> = {};
			for (const k of Object.keys(v).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
				const w = v[k];
				if (w === null || w === undefined) continue;
				out[k] = clean(w);
			}
			return out;
		}
		if (typeof v === 'number' && !Number.isFinite(v)) {
			throw new Error('Micron: a parameter is not a finite number');
		}
		return v;
	};
	return JSON.stringify(clean(x) ?? null);
}

/** SIGN = sha1_hex("secretKey=..,nonce=..,timestamp=..,appId=..,paramJson=.."). */
export function makeSign(o: {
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

/** 24 hex characters (within the 13 to 32 Micron asks for). */
export const makeNonce = (): string => randomBytes(12).toString('hex');
