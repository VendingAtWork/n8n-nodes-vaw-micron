import nock from 'nock';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Micron } from '../nodes/Micron/Micron.node';
import { fetchDay, makeSender } from '../nodes/Micron/orders';
import { fakeNode, fakeRequest, capture } from './helpers';

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());

const NO_WAIT = { pauseMs: 0, wait: async () => {} };
const day = { day: '2026-10-25', start: '2026-10-25 06:00:00', end: '2026-10-26 06:59:59' };

/** The kind of error n8n returns: with the request headers and Micron's text in it. */
const leakingError = (status: string) =>
	Object.assign(new Error('Request failed APP_ID FAKE_APP SIGN deadbeef msg: FAKE_SECRET'), {
		httpCode: status,
		description: 'Micron says: appId FAKE_APP unknown',
		cause: { config: { headers: { APP_ID: 'FAKE_APP', SIGN: 'deadbeef' } } },
		context: { data: 'FAKE_SECRET' },
	});

describe('error handling without leaking', () => {
	it('an HTTP error becomes a short own message, without cause or response text', async () => {
		let n = 0;
		const send = makeSender(fakeNode, async () => {
			n++;
			throw leakingError('401');
		}, NO_WAIT);
		const e = (await fetchDay(fakeNode, send, day).catch((x: unknown) => x)) as Error & { cause?: unknown };
		expect(e.message).toBe('Micron API: HTTP 401');
		// n8n makes an internal cause with the same text itself; the axios error (headers, response) is not in it
		expect((e.cause as Error | undefined)?.message ?? e.message).toBe('Micron API: HTTP 401');
		const all = JSON.stringify(e, Object.getOwnPropertyNames(e));
		for (const secret of ['FAKE_APP', 'FAKE_SECRET', 'deadbeef', 'Micron says']) expect(all).not.toContain(secret);
		expect(n).toBe(1); // 401 is not retried
	});

	it('a redirect (3xx) becomes an error and is not retried', async () => {
		let n = 0;
		const send = makeSender(fakeNode, async () => {
			n++;
			throw leakingError('302');
		}, NO_WAIT);
		await expect(fetchDay(fakeNode, send, day)).rejects.toThrow('Micron API: HTTP 302');
		expect(n).toBe(1);
	});

	it('configuration errors are not retried', async () => {
		let n = 0;
		const send = makeSender(fakeNode, async () => {
			n++;
			throw new Error('Micron API (configuration): the method is not allowed.');
		}, NO_WAIT);
		await expect(fetchDay(fakeNode, send, day)).rejects.toThrow('Micron API (configuration)');
		expect(n).toBe(1);
	});

	it('network errors and 5xx are tried 3 times', async () => {
		let n = 0;
		const send = makeSender(fakeNode, async () => {
			n++;
			throw Object.assign(new Error('ECONNRESET FAKE_APP'), { code: 'ECONNRESET' });
		}, NO_WAIT);
		const e = (await fetchDay(fakeNode, send, day).catch((x: unknown) => x)) as Error;
		expect(n).toBe(3);
		expect(e.message).toBe('Micron API: unreachable');
		expect(e.message).not.toContain('FAKE_APP');
	});

	it('a 302 from the fake server arrives as an error (no redirect followed)', async () => {
		const received: never[] = [];
		capture(received).post('/v8/third-center-web/ext/history-order-page').reply(302, '', { Location: 'https://evil.test/x' });
		const send = makeSender(fakeNode, fakeRequest(), NO_WAIT);
		await expect(fetchDay(fakeNode, send, day)).rejects.toThrow('Micron API: HTTP 302');
	});
});

describe('credential test of the node', () => {
	const test = new Micron().methods.credentialTest.micronApiTest;
	const withHttp = (response: () => unknown) =>
		({ helpers: { request: async () => response() } }) as never;
	const data = { appId: 'FAKE_APP', secretKey: 'FAKE_SECRET' };

	it('OK on HTTP 200 and code 200', async () => {
		const r = await test.call(withHttp(() => ({ statusCode: 200, body: '{"code":200,"data":{"records":[]}}' })), { data } as never);
		expect(r).toEqual({ status: 'OK', message: 'OK' });
	});

	it('shows only the HTTP status and code, never response text', async () => {
		const r = await test.call(
			withHttp(() => ({ statusCode: 200, body: '{"code":401,"msg":"appId FAKE_APP does not exist; sign FAKE_SECRET"}' })),
			{ data } as never,
		);
		expect(r).toEqual({ status: 'Error', message: 'Failed (HTTP 200 / code 401)' });
		const r2 = await test.call(withHttp(() => ({ statusCode: 500, body: 'FAKE_SECRET broken' })), { data } as never);
		expect(r2).toEqual({ status: 'Error', message: 'Failed (HTTP 500)' });
	});

	it('a network error shows no details', async () => {
		const r = await test.call(
			withHttp(() => {
				throw new Error('connect ECONNREFUSED FAKE_SECRET');
			}),
			{ data } as never,
		);
		expect(r).toEqual({ status: 'Error', message: 'Failed (unreachable)' });
	});

	it('an invalid App ID gives our configuration message without the value', async () => {
		const r = await test.call(withHttp(() => ({})), { data: { appId: 'a b', secretKey: 'FAKE_SECRET' } } as never);
		expect(r.status).toBe('Error');
		expect(r.message).not.toContain('a b');
		expect(r.message).not.toContain('FAKE_SECRET');
	});

	it('the test works with read only access (the orders POST is a read-only call)', async () => {
		const r = await test.call(
			withHttp(() => ({ statusCode: 200, body: '{"code":200}' })),
			{ data: { ...data, access: 'readOnly' } } as never,
		);
		expect(r.status).toBe('OK');
	});
});
