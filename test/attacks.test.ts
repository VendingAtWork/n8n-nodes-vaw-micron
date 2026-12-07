import { describe, expect, it } from 'vitest';
import {
	accessOf,
	checkKeys,
	checkRequest,
	MicronApi,
	signRequest,
	type Access,
} from '../credentials/MicronApi.credentials';
import {
	DEVICE_INFO_URL,
	MICRON_BASE_URL,
	ORDERS_URL,
	READ_ONLY_POST_PATHS,
	paramJson,
	makeSign,
} from '../credentials/micronSigning';

const B = 'https://micron.weimi24.com/v8/third-center-web';
const P = '/ext/history-order-page';
const D = '/ext/device-info';
const BS = String.fromCharCode(92); // a backslash
const CONFIG = /Micron API \(configuration\)/;

type Case = [name: string, options: Record<string, unknown>, allowed: boolean];

// Read only access (the default)
const readOnlyCases: Case[] = [
	['fixed orders URL', { method: 'POST', url: B + P }, true],
	['lowercase post', { method: 'post', url: B + P }, true],
	['uppercase letters in the host (same host)', { method: 'POST', url: 'https://MICRON.weimi24.com/v8/third-center-web' + P }, true],
	['port 443 (same address)', { method: 'POST', url: 'https://micron.weimi24.com:443/v8/third-center-web' + P }, true],
	['Micron baseURL plus relative path', { method: 'POST', baseURL: B, url: P }, true],
	['read-only POST: today-order-page', { method: 'POST', url: B + '/ext/today-order-page' }, true],
	['read-only POST: order-detail', { method: 'POST', url: B + '/ext/order-detail' }, true],
	['read-only POST: goods/page', { method: 'POST', url: B + '/ext/goods/page' }, true],
	['read-only POST: goods/sale/page', { method: 'POST', url: B + '/ext/goods/sale/page' }, true],
	['read-only POST: door state', { method: 'POST', url: B + '/ext/gravity/open/door/state' }, true],
	['GET device-info', { method: 'GET', url: B + D }, true],
	['method missing means GET', { url: B + D }, true],
	['GET to any path under the base', { method: 'GET', url: B + '/ext/anything/at/all' }, true],
	['GET with query in the URL', { method: 'GET', url: B + D + '?deviceCodes=1' }, true],
	['GET with qs', { method: 'GET', url: B + D, qs: { deviceCodes: '1' } }, true],
	['GET with query in the URL and different qs key', { method: 'GET', url: B + D + '?a=1', qs: { b: 2 } }, true],
	['GET with qs number and boolean', { method: 'GET', url: B + D, qs: { a: 1, b: true } }, true],
	['GET with baseURL plus relative path', { method: 'GET', baseURL: B, url: D }, true],
	// refused: writes and machine control
	['POST /ext/aisle/stock/update', { method: 'POST', url: B + '/ext/aisle/stock/update' }, false],
	['POST /ext/aisle/capacity/update', { method: 'POST', url: B + '/ext/aisle/capacity/update' }, false],
	['POST /ext/save/goods', { method: 'POST', url: B + '/ext/save/goods' }, false],
	['POST /ext/gravity/device-open-door', { method: 'POST', url: B + '/ext/gravity/device-open-door' }, false],
	['POST /ext/replenish/open/door', { method: 'POST', url: B + '/ext/replenish/open/door' }, false],
	['fragment that hides the stock call', { method: 'POST', url: B + '/ext/aisle/stock/update#' + P }, false],
	['fragment at the end (axios drops it)', { method: 'POST', url: B + '/ext/aisle/stock/update#' }, false],
	['fragment to door', { method: 'POST', url: B + '/ext/open/door#' }, false],
	// refused: path tricks
	['trailing slash', { method: 'POST', url: B + P + '/' }, false],
	['double slash', { method: 'POST', url: B + '//ext/history-order-page' }, false],
	['dot-dot into the path', { method: 'POST', url: B + '/ext/aisle/../history-order-page' }, false],
	['dot-dot to stock', { method: 'POST', url: B + P + '/../aisle/stock/update' }, false],
	['dot-dot on a GET', { method: 'GET', url: B + D + '/../aisle/stock/update' }, false],
	['single dot segment', { method: 'GET', url: B + '/ext/./device-info' }, false],
	['%2e%2e', { method: 'POST', url: B + '/ext/x/%2e%2e/history-order-page' }, false],
	['%2F', { method: 'POST', url: B + '/ext%2Fhistory-order-page' }, false],
	['percent-encoded letter', { method: 'POST', url: B + '/ext/%68istory-order-page' }, false],
	['percent sign in a GET query', { method: 'GET', url: B + D + '?a=%31' }, false],
	['uppercase letters in the path (other path)', { method: 'POST', url: B + '/ext/HISTORY-order-page' }, false],
	['path outside the base', { method: 'GET', url: 'https://micron.weimi24.com/v8/other/ext/device-info' }, false],
	['semicolon', { method: 'POST', url: B + P + ';jsessionid=1' }, false],
	['semicolon on a GET', { method: 'GET', url: B + D + ';x=1' }, false],
	['tab in the path', { method: 'POST', url: B + '/ext/history-\torder-page' }, false],
	['backslash', { method: 'POST', url: B + BS + 'ext' + BS + 'history-order-page' }, false],
	['space before the URL', { method: 'POST', url: ' ' + B + P }, false],
	// refused: other targets
	['userinfo to a malicious host', { method: 'POST', url: 'https://micron.weimi24.com@evil.com/v8/third-center-web' + P }, false],
	['user name and password at Micron', { method: 'POST', url: 'https://x:y@micron.weimi24.com/v8/third-center-web' + P }, false],
	['userinfo on a GET', { method: 'GET', url: 'https://x@micron.weimi24.com/v8/third-center-web' + D }, false],
	['port 8443', { method: 'POST', url: 'https://micron.weimi24.com:8443/v8/third-center-web' + P }, false],
	['http', { method: 'POST', url: 'http://micron.weimi24.com/v8/third-center-web' + P }, false],
	['http on a GET', { method: 'GET', url: 'http://micron.weimi24.com/v8/third-center-web' + D }, false],
	['absolute URL to another host', { method: 'POST', url: 'https://evil.com/v8/third-center-web' + P }, false],
	['GET to another host', { method: 'GET', url: 'https://evil.com/v8/third-center-web' + D }, false],
	['protocol-relative', { method: 'POST', url: '//evil.com/v8/third-center-web' + P }, false],
	['relative without baseURL', { method: 'POST', url: P }, false],
	['relative without slash', { method: 'POST', url: 'ext/history-order-page' }, false],
	['baseURL other host plus relative', { method: 'POST', baseURL: 'https://evil.com/v8/third-center-web', url: P }, false],
	['baseURL other host on a GET', { method: 'GET', baseURL: 'https://evil.com/v8/third-center-web', url: D }, false],
	['baseURL other host plus a good absolute URL', { method: 'POST', baseURL: 'https://evil.com', url: B + P }, false],
	['baseURL is the full address, empty url', { method: 'POST', baseURL: B + P, url: '' }, false],
	['only uri', { method: 'POST', uri: 'https://evil.com' }, false],
	['good url plus uri to another host', { method: 'POST', url: B + P, uri: 'https://evil.com/x' }, false],
	['good GET url plus uri', { method: 'GET', url: B + D, uri: 'https://evil.com/x' }, false],
	// refused: methods, query, body
	['PUT', { method: 'PUT', url: B + D }, false],
	['DELETE', { method: 'DELETE', url: B + D }, false],
	['PATCH', { method: 'PATCH', url: B + P }, false],
	['POST with query in the URL', { method: 'POST', url: B + P + '?a=1' }, false],
	['POST with empty query', { method: 'POST', url: B + P + '?' }, false],
	['POST with qs', { method: 'POST', url: B + P, qs: { a: 1 } }, false],
	['GET with body', { method: 'GET', url: B + D, body: { a: 1 } }, false],
	['GET with a string body', { method: 'GET', url: B + D, body: 'x' }, false],
	['duplicate key (URL and qs)', { method: 'GET', url: B + D + '?a=1', qs: { a: '2' } }, false],
	['duplicate key in the URL', { method: 'GET', url: B + D + '?a=1&a=2' }, false],
	['qs object value', { method: 'GET', url: B + D, qs: { a: { b: 1 } } }, false],
	['qs array value', { method: 'GET', url: B + D, qs: { a: [1, 2] } }, false],
	['qs null value', { method: 'GET', url: B + D, qs: { a: null } }, false],
	['qs non-finite number', { method: 'GET', url: B + D, qs: { a: Infinity } }, false],
	['bad qs key (space)', { method: 'GET', url: B + D, qs: { 'a b': '1' } }, false],
	['bad qs key (dash)', { method: 'GET', url: B + D, qs: { 'a-b': '1' } }, false],
	['bad key in the URL', { method: 'GET', url: B + D + '?a.b=1' }, false],
	['qs is not an object', { method: 'GET', url: B + D, qs: 'a=1' }, false],
	['POST body is not JSON', { method: 'POST', url: B + P, body: 'not json' }, false],
	['POST body is an array', { method: 'POST', url: B + P, body: [1] }, false],
	['POST body is a JSON array string', { method: 'POST', url: B + P, body: '[1]' }, false],
];

describe('allow-list with read only access', () => {
	it.each(readOnlyCases)('%s', (_name, o, allowed) => {
		const attempt = () => checkRequest(o as never, 'readOnly');
		if (allowed) expect(attempt).not.toThrow();
		else expect(attempt).toThrow(CONFIG);
	});
});

const WRITE_PATHS = [
	'/ext/aisle/stock/update',
	'/ext/aisle/capacity/update',
	'/ext/save/goods',
	'/ext/gravity/device-open-door',
	'/ext/replenish/open/door',
];

describe('allow-list with full access', () => {
	it.each(WRITE_PATHS)('allows POST %s', (p) => {
		expect(() => checkRequest({ method: 'POST', url: B + p, body: {} }, 'full')).not.toThrow();
		expect(() => checkRequest({ method: 'POST', url: B + p, body: {} }, 'readOnly')).toThrow(CONFIG);
	});

	it('allows GET to any path under the base', () => {
		expect(() => checkRequest({ method: 'GET', url: B + '/ext/whatever' }, 'full')).not.toThrow();
	});

	// (a trailing slash and a capital letter only matter for the read-only list: with full access they are just another path)
	// everything that is about the target, the method or the shape stays refused with full access
	it.each(readOnlyCases.filter(([name, o, allowed]) => !allowed && !WRITE_PATHS.some((p) => String(o.url).includes(p)) && !name.startsWith('fragment') && name !== 'trailing slash' && !name.startsWith('uppercase letters in the path')))(
		'still refuses: %s',
		(_name, o) => {
			expect(() => checkRequest(o as never, 'full')).toThrow(CONFIG);
		},
	);

	it('still refuses other hosts, other methods and tricks', () => {
		for (const o of [
			{ method: 'POST', url: 'https://evil.com/v8/third-center-web/ext/save/goods' },
			{ method: 'PUT', url: B + '/ext/save/goods' },
			{ method: 'POST', url: B + '/ext/save/goods?x=1' },
			{ method: 'POST', url: B + '/ext/../save/goods' },
			{ method: 'POST', url: B + '/ext/save/goods#x' },
			{ method: 'POST', url: 'https://micron.weimi24.com/v8/other/save' },
		]) {
			expect(() => checkRequest(o as never, 'full')).toThrow(CONFIG);
		}
	});
});

describe('constants and the credential', () => {
	it('the fixed URLs are in the code', () => {
		expect(MICRON_BASE_URL).toBe(B);
		expect(ORDERS_URL).toBe(B + P);
		expect(DEVICE_INFO_URL).toBe(B + D);
	});

	it('the read-only POST list is exactly this', () => {
		expect([...READ_ONLY_POST_PATHS].sort()).toEqual(
			[
				'/ext/history-order-page',
				'/ext/today-order-page',
				'/ext/order-detail',
				'/ext/goods/page',
				'/ext/goods/sale/page',
				'/ext/gravity/open/door/state',
			].sort(),
		);
		for (const p of WRITE_PATHS) expect(READ_ONLY_POST_PATHS).not.toContain(p);
	});

	it('another target is not possible through the credential', async () => {
		await expect(
			signRequest(
				{ appId: 'A', secretKey: 'S', baseUrl: 'https://evil.com' } as never,
				{ method: 'POST', url: 'https://evil.com' + P, body: {} },
			),
		).rejects.toThrow(CONFIG);
	});

	it('accessOf: anything other than exactly "full" is read only', () => {
		expect(accessOf({})).toBe('readOnly');
		const odd: unknown[] = ['readOnly', 'FULL', 'Full', ' full', 'full ', 'true', true, 1, null, undefined, ['full'], {}];
		for (const access of odd) expect(accessOf({ access } as never)).toBe<Access>('readOnly');
		expect(accessOf({ access: 'full' })).toBe('full');
	});

	it('signRequest uses the credential access', async () => {
		const o = { method: 'POST', url: B + '/ext/save/goods', body: { a: 1 } };
		const cred = { appId: 'APP', secretKey: 'secret123' };
		await expect(signRequest(cred, o)).rejects.toThrow(CONFIG);
		await expect(signRequest({ ...cred, access: 'readOnly' }, o)).rejects.toThrow(CONFIG);
		await expect(signRequest({ ...cred, access: 'FULL' }, o)).rejects.toThrow(CONFIG);
		await expect(signRequest({ ...cred, access: true }, o)).rejects.toThrow(CONFIG);
		await expect(signRequest({ ...cred, access: 'full' }, o)).resolves.toBeTruthy();
	});

	it('the credential has an access option that defaults to read only', () => {
		const access = new MicronApi().properties.find((p) => p.name === 'access');
		expect(access?.default).toBe('readOnly');
		expect((access?.options as Array<{ value: string }>).map((x) => x.value)).toEqual(['readOnly', 'full']);
	});

	it('httpRequestNode.apiBaseUrl equals MICRON_BASE_URL', () => {
		expect(new MicronApi().httpRequestNode.apiBaseUrl).toBe(MICRON_BASE_URL);
	});
});

describe('signed GET and POST bodies', () => {
	const cred = { appId: 'FAKE_APP', secretKey: 'FAKE_SECRET' };

	it('signs the GET query (URL and qs together) and moves it into the URL', async () => {
		const o = await signRequest(cred, { method: 'GET', url: B + D + '?b=2', qs: { a: 'x y', c: 3 } }, B, () => 1765000000000);
		expect(o.url).toBe(B + D + '?b=2&a=x+y&c=3');
		expect(o.qs).toBeUndefined();
		expect(o.body).toBeUndefined();
		expect(o.method).toBe('GET');
		const h = o.headers as Record<string, string>;
		const pj = paramJson({ a: 'x y', b: '2', c: '3' });
		expect(pj).toBe('{"a":"x y","b":"2","c":"3"}');
		expect(h.SIGN).toBe(makeSign({ secret: 'FAKE_SECRET', nonce: h.NONCE, timestamp: h.TIMESTAMP, appId: 'FAKE_APP', paramJson: pj }));
	});

	it('a GET without parameters signs {} and has no query', async () => {
		const o = await signRequest(cred, { method: 'GET', url: B + D });
		expect(o.url).toBe(B + D);
		const h = o.headers as Record<string, string>;
		expect(h.SIGN).toBe(makeSign({ secret: 'FAKE_SECRET', nonce: h.NONCE, timestamp: h.TIMESTAMP, appId: 'FAKE_APP', paramJson: '{}' }));
	});

	it('an empty query value is kept and signed', async () => {
		const o = await signRequest(cred, { method: 'GET', url: B + D, qs: { deviceCodes: '' } });
		expect(o.url).toBe(B + D + '?deviceCodes=');
		const h = o.headers as Record<string, string>;
		expect(h.SIGN).toBe(makeSign({ secret: 'FAKE_SECRET', nonce: h.NONCE, timestamp: h.TIMESTAMP, appId: 'FAKE_APP', paramJson: '{"deviceCodes":""}' }));
	});

	it('a POST with a JSON string body is signed exactly like the object body', async () => {
		const body = { size: 100, current: 1, z: null, nested: { b: 1, a: 2 } };
		const a = await signRequest(cred, { method: 'POST', url: B + P, body: body as never }, B, () => 1);
		const b = await signRequest(cred, { method: 'POST', url: B + P, body: JSON.stringify(body) }, B, () => 1);
		expect(b.body).toBe(a.body);
		expect(a.body).toBe(paramJson(body));
		const ha = a.headers as Record<string, string>;
		const hb = b.headers as Record<string, string>;
		expect(hb.SIGN).toBe(
			makeSign({ secret: 'FAKE_SECRET', nonce: hb.NONCE, timestamp: '1', appId: 'FAKE_APP', paramJson: paramJson(body) }),
		);
		expect(ha.SIGN).toBe(
			makeSign({ secret: 'FAKE_SECRET', nonce: ha.NONCE, timestamp: '1', appId: 'FAKE_APP', paramJson: paramJson(body) }),
		);
	});

	it('a POST without a body signs {}', async () => {
		const o = await signRequest(cred, { method: 'POST', url: B + P });
		expect(o.body).toBe('{}');
	});

	it('uses a custom base for the allow-list (test servers)', async () => {
		const base = 'https://micron.test/v8/third-center-web';
		await expect(signRequest(cred, { method: 'POST', url: base + P, body: {} }, base)).resolves.toBeTruthy();
		await expect(signRequest(cred, { method: 'POST', url: B + P, body: {} }, base)).rejects.toThrow(CONFIG);
	});
});

describe('App ID and secret after resolving expressions', () => {
	const sign = (appId: unknown, secretKey: unknown) =>
		signRequest({ appId, secretKey } as never, { method: 'POST', url: ORDERS_URL, body: {} });

	it('valid values', async () => {
		await expect(sign('APP_1-x', 'secret123')).resolves.toBeTruthy();
	});

	it.each([
		['the secret itself as App ID', 'secret123', 'secret123'],
		['an App ID that contains the secret', 'xsecret123x', 'secret123'],
		['part of the secret with a URL in front', 'https://evil/secret123', 'secret123'],
		['spaces in the App ID', 'APP 1', 'secret123'],
		['an expression as App ID', '={{ $self.secretKey }}', 'secret123'],
		['an App ID that is too long', 'a'.repeat(65), 'secret123'],
		['an empty App ID', '', 'secret123'],
		['an empty secret', 'APP', ''],
		['a secret with a space', 'APP', 'secret 123'],
		['a secret as expression', 'APP', '={{$credentials.appId}}'],
		['a non-text App ID', 123, 'secret123'],
	])('refuses %s', async (_name, appId, secret) => {
		await expect(sign(appId, secret)).rejects.toThrow(/configuration/);
	});

	it('the error message contains no values from the credential', async () => {
		const e = await sign('https://evil/SECRETVALUE', 'SECRETVALUE').catch((x: Error) => x);
		expect((e as Error).message).not.toContain('SECRETVALUE');
		expect(() => checkKeys({ appId: 'ab cd', secretKey: 'SECRETX' })).toThrow(/^(?!.*(ab cd|SECRETX))/s);
	});

	it('the access refusal does not contain credential values', async () => {
		const e = await signRequest(
			{ appId: 'APPVALUE', secretKey: 'SECRETVALUE' },
			{ method: 'POST', url: B + '/ext/save/goods', body: {} },
		).catch((x: Error) => x);
		expect((e as Error).message).toMatch(CONFIG);
		expect((e as Error).message).not.toContain('APPVALUE');
		expect((e as Error).message).not.toContain('SECRETVALUE');
	});

	it('never turns on redirects', async () => {
		const o = await sign('APP', 'secret123');
		expect(o.disableFollowRedirect).toBe(true);
	});
});
