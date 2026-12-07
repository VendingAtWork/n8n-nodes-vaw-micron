import type {
	IAuthenticate,
	ICredentialDataDecryptedObject,
	ICredentialType,
	IHttpRequestOptions,
	INodeProperties,
} from 'n8n-workflow';
import {
	makeNonce,
	makeSign,
	MICRON_BASE_URL,
	paramJson,
	READ_ONLY_POST_PATHS,
	type JsonValue,
} from './micronSigning';

/** Prefix of our configuration errors (never retried, never containing values from the credential). */
export const CONFIG_ERROR = 'Micron API (configuration)';

const fail = (text: string): Error => new Error(`${CONFIG_ERROR}: ${text}`);

/** Read only (default): every GET and the read-only POSTs. Full access: every GET and POST under the base URL. */
export type Access = 'readOnly' | 'full';

/** Anything other than exactly "full" means read only. */
export const accessOf = (credentials: ICredentialDataDecryptedObject): Access =>
	credentials.access === 'full' ? 'full' : 'readOnly';

// Like axios: an absolute URL (also //host) stays as it is, otherwise baseURL + '/' + url.
const ABSOLUTE = /^([a-z][a-z\d+\-.]*:)?\/\//i;
const join = (base: string, url: string): string =>
	ABSOLUTE.test(url) ? url : `${base.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`;

/** Spaces, line breaks, control characters and backslashes are silently removed or rewritten by URL parsers. */
function hasUnsafeCharacter(s: string): boolean {
	return [...s].some((c) => c.charCodeAt(0) <= 0x20 || c.charCodeAt(0) === 0x7f || c.charCodeAt(0) === 0x5c);
}

const PATH = /^[A-Za-z0-9/_-]+$/;
const QUERY_KEY = /^[A-Za-z0-9_]{1,64}$/;

export interface CheckedRequest {
	method: 'GET' | 'POST';
	/** Origin and path, without query. */
	href: string;
	/** Path after the base URL, e.g. /ext/device-info. */
	path: string;
	/** GET only: the query parameters as text, as they are signed and sent. */
	query: Record<string, string>;
	/** POST only: the body as an object. */
	body: { [k: string]: JsonValue };
}

function queryOf(method: 'GET' | 'POST', url: URL, raw: string, qs: IHttpRequestOptions['qs']): Record<string, string> {
	const fromQs = qs === undefined || qs === null ? {} : (qs as Record<string, unknown>);
	if (typeof fromQs !== 'object' || Array.isArray(fromQs)) throw fail('qs must be an object.');
	if (method === 'POST') {
		if (raw.includes('?') || Object.keys(fromQs).length > 0) throw fail('a POST has no query parameters.');
		return {};
	}
	const query: Record<string, string> = {};
	for (const [k, v] of url.searchParams) {
		if (k in query) throw fail('a query parameter appears twice.');
		query[k] = v;
	}
	for (const [k, v] of Object.entries(fromQs)) {
		if (k in query) throw fail('a query parameter appears twice.');
		if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') {
			throw fail('query parameter values must be text, a number or true/false.');
		}
		if (typeof v === 'number' && !Number.isFinite(v)) throw fail('a query parameter is not a finite number.');
		query[k] = String(v);
	}
	for (const k of Object.keys(query)) {
		if (!QUERY_KEY.test(k)) throw fail('a query parameter name may only contain letters, digits and _.');
	}
	return query;
}

function bodyOf(method: 'GET' | 'POST', body: unknown): { [k: string]: JsonValue } {
	const empty =
		body === undefined ||
		body === null ||
		body === '' ||
		(typeof body === 'object' && !Array.isArray(body) && !Buffer.isBuffer(body) && Object.keys(body).length === 0);
	if (method === 'GET') {
		if (!empty) throw fail('a GET has no body.');
		return {};
	}
	if (body === undefined || body === null || body === '') return {};
	let value: unknown = body;
	if (typeof body === 'string') {
		try {
			value = JSON.parse(body);
		} catch {
			throw fail('the body is not valid JSON.');
		}
	}
	if (value === null || typeof value !== 'object' || Array.isArray(value) || Buffer.isBuffer(value)) {
		throw fail('the body must be a JSON object.');
	}
	return value as { [k: string]: JsonValue };
}

/**
 * The allow-list. Only https to the Micron origin, under the base path, without user name, fragment, percent
 * encoding, dot segments or the `uri` option. Only GET and POST. With access "Read only", a POST must be one of the
 * read-only calls. Every other request fails before anything is sent.
 */
export function checkRequest(o: IHttpRequestOptions, access: Access, base: string = MICRON_BASE_URL): CheckedRequest {
	const raw = o as IHttpRequestOptions & { uri?: unknown };
	const method = (o.method ?? 'GET').toString().toUpperCase();
	if (method !== 'GET' && method !== 'POST') throw fail(`method ${method.slice(0, 10)} is not allowed (only GET and POST).`);
	if (raw.uri !== undefined) throw fail('the uri option is not allowed.');
	if (typeof o.url !== 'string' || o.url === '') throw fail('the request has no url.');

	const allowed = new URL(base);
	let combined: string;
	if (o.baseURL !== undefined && o.baseURL !== '') {
		if (typeof o.baseURL !== 'string' || !ABSOLUTE.test(o.baseURL)) throw fail('invalid baseURL.');
		let b: URL;
		try {
			b = new URL(o.baseURL);
		} catch {
			throw fail('invalid baseURL.');
		}
		if (b.origin !== allowed.origin) throw fail('the baseURL is not Micron.');
		combined = join(o.baseURL, o.url);
	} else {
		if (!ABSOLUTE.test(o.url)) throw fail('the url must be absolute (or use the base URL).');
		combined = o.url;
	}
	if (
		hasUnsafeCharacter(combined) ||
		combined.includes('%') ||
		combined.includes('#') ||
		combined.includes(';') ||
		combined.split('?')[0].split('/').some((d) => d === '.' || d === '..')
	) {
		throw fail('the url contains characters that are not allowed.');
	}
	let url: URL;
	try {
		url = new URL(combined);
	} catch {
		throw fail('invalid url.');
	}
	if (url.protocol !== allowed.protocol || url.origin !== allowed.origin) throw fail('the url is not Micron.');
	if (url.username !== '' || url.password !== '') throw fail('a user name in the url is not allowed.');
	const prefix = allowed.pathname.replace(/\/+$/, '');
	if (!url.pathname.startsWith(prefix + '/')) throw fail(`the path must start with ${prefix}/.`);
	const path = url.pathname.slice(prefix.length);
	if (!PATH.test(path) || path.includes('//')) throw fail('the path contains characters that are not allowed.');

	const m = method as 'GET' | 'POST';
	if (m === 'POST' && access !== 'full' && !READ_ONLY_POST_PATHS.includes(path)) {
		throw fail(`POST ${path.slice(0, 80)} changes data or controls a machine; the credential is read only.`);
	}
	return {
		method: m,
		href: url.origin + url.pathname,
		path,
		query: queryOf(m, url, combined, o.qs),
		body: bodyOf(m, o.body),
	};
}

/** App ID and secret as they are after resolving any expressions. */
export function checkKeys(credentials: ICredentialDataDecryptedObject): { appId: string; secret: string } {
	const appId = credentials.appId;
	const secret = credentials.secretKey;
	if (typeof appId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(appId)) {
		throw fail('the App ID is invalid (only letters, digits, _ and -, at most 64 characters).');
	}
	if (typeof secret !== 'string' || secret === '' || /\s/.test(secret) || secret.startsWith('=')) {
		throw fail('the Secret Key is invalid (empty, with spaces or an expression).');
	}
	if (appId.includes(secret)) throw fail('the App ID must not contain the Secret Key.');
	return { appId, secret };
}

/**
 * Signs one request. GET: the query parameters are signed and put in the url itself (no qs left, so nothing can
 * change them afterwards). POST: the body is signed and sent as exactly that text.
 */
export async function signRequest(
	credentials: ICredentialDataDecryptedObject,
	requestOptions: IHttpRequestOptions,
	base: string = MICRON_BASE_URL,
	clock: () => number = Date.now,
): Promise<IHttpRequestOptions> {
	const { appId, secret } = checkKeys(credentials);
	const r = checkRequest(requestOptions, accessOf(credentials), base);

	let pj: string;
	let url = r.href;
	if (r.method === 'POST') {
		pj = paramJson(r.body);
	} else {
		pj = paramJson(r.query);
		const search = new URLSearchParams(r.query).toString();
		if (Object.keys(r.query).length) url = `${r.href}?${search}`;
	}
	const timestamp = String(clock());
	const nonce = makeNonce();

	return {
		...requestOptions,
		method: r.method,
		url,
		baseURL: undefined,
		qs: undefined,
		body: r.method === 'POST' ? pj : undefined,
		json: false,
		// A redirect would carry the signature to another address.
		disableFollowRedirect: true,
		headers: {
			...(requestOptions.headers ?? {}),
			'Client-Type': 'EXTERNAL',
			APP_ID: appId,
			SIGN: makeSign({ secret, nonce, timestamp, appId, paramJson: pj }),
			TIMESTAMP: timestamp,
			NONCE: nonce,
			'Content-Type': 'application/json',
		},
	};
}

// The test lives on the node (testedBy: micronApiTest) and only returns a short result, never response text from Micron.
export class MicronApi implements ICredentialType {
	name = 'micronApi';

	displayName = 'Micron API';

	icon = { light: 'file:micron.svg', dark: 'file:micron.dark.svg' } as const;

	documentationUrl = 'https://www.npmjs.com/package/n8n-nodes-vaw-micron';

	// Also usable in the HTTP Request node ("Predefined Credential Type" → Micron API).
	httpRequestNode = {
		name: 'Micron',
		docsUrl: 'https://www.npmjs.com/package/n8n-nodes-vaw-micron',
		apiBaseUrl: MICRON_BASE_URL,
	};

	properties: INodeProperties[] = [
		{ displayName: 'App ID', name: 'appId', type: 'string', default: '', required: true },
		{
			displayName: 'Secret Key',
			name: 'secretKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
		},
		{
			displayName: 'Access',
			name: 'access',
			type: 'options',
			options: [
				{
					name: 'Read Only',
					value: 'readOnly',
					description: 'Every GET, and the POSTs that only read (orders, order detail, goods, sales)',
				},
				{
					name: 'Full Access',
					value: 'full',
					description: 'Every GET and POST, including stock, capacity, goods, doors and dispensing',
				},
			],
			default: 'readOnly',
			description:
				'Which Micron calls this credential may sign. Anyone who can use the credential in a workflow can make these calls.',
		},
	];

	// A function, like the AWS credential: the signature depends on the content of each request.
	authenticate: IAuthenticate = (credentials, requestOptions) => signRequest(credentials, requestOptions);
}
