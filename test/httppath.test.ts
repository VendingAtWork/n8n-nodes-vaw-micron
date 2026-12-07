import nock from 'nock';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { signRequest } from '../credentials/MicronApi.credentials';
import { makeSign, paramJson } from '../credentials/micronSigning';
import { FAKE_CREDENTIALS, TEST_BASE, TEST_URL, capture, type Received } from './helpers';

// httpRequest is not exported from the package index; we load the file itself.
const requestPath = '../node_modules/@n8n/backend-network/dist/http/axios/request.js';
const { httpRequest } = (await import(/* @vite-ignore */ requestPath)) as {
	httpRequest: (o: unknown) => Promise<unknown>;
};

// This goes through the real n8n http path (httpRequest from @n8n/backend-network, axios underneath), not fetch:
// that shows what n8n does with our body, URL and headers. The target is a fake server (nock).
beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());

const body = { size: 100, current: 1, zzz: null, payStatus: 4, nested: { b: 1, a: 2 } };
const path = '/v8/third-center-web/ext/history-order-page';
const devicePath = '/v8/third-center-web/ext/device-info';

describe('n8n http path (httpRequest)', () => {
	it('POST: sends the signed body byte for byte, with the right headers', async () => {
		const received: Received[] = [];
		capture(received).post(path).reply(200, { code: 200, data: { records: [] } });
		const o = await signRequest(FAKE_CREDENTIALS, { method: 'POST', url: TEST_URL, body: body as never }, TEST_BASE);
		await httpRequest(o);
		expect(received).toHaveLength(1);
		const { headers, body: raw } = received[0];
		expect(raw).toBe(paramJson(body));
		expect(headers['client-type']).toBe('EXTERNAL');
		expect(headers.app_id).toBe('FAKE_APP');
		expect(headers['content-type']).toContain('application/json');
		expect(headers.nonce).toMatch(/^[0-9a-f]{13,32}$/);
		expect(headers.timestamp).toMatch(/^\d{13}$/);
		expect(headers.sign).toBe(
			makeSign({ secret: 'FAKE_SECRET', nonce: headers.nonce, timestamp: headers.timestamp, appId: 'FAKE_APP', paramJson: raw }),
		);
	});

	it('GET: sends the signed query in the URL, no body, and SIGN over the paramJson of the query', async () => {
		const received: Received[] = [];
		const scope = capture(received);
		scope.get(devicePath).query({ deviceCodes: '1,2', x: 'a b' }).reply(200, { code: 200, data: [] });
		const o = await signRequest(
			FAKE_CREDENTIALS,
			{ method: 'GET', url: `${TEST_BASE}/ext/device-info?x=a+b`, qs: { deviceCodes: '1,2' } },
			TEST_BASE,
		);
		await httpRequest(o);
		expect(scope.isDone()).toBe(true);
		expect(received).toHaveLength(1);
		const { headers, body: raw } = received[0];
		expect(raw).toBe('');
		expect(headers.app_id).toBe('FAKE_APP');
		expect(headers.sign).toBe(
			makeSign({
				secret: 'FAKE_SECRET',
				nonce: headers.nonce,
				timestamp: headers.timestamp,
				appId: 'FAKE_APP',
				paramJson: paramJson({ deviceCodes: '1,2', x: 'a b' }),
			}),
		);
	});

	it('does not follow a redirect (POST)', async () => {
		const received: Received[] = [];
		capture(received).post(path).reply(302, '', { Location: 'https://evil.test/receiver' });
		const evil = nock('https://evil.test').post('/receiver').reply(200, {});
		const o = await signRequest(FAKE_CREDENTIALS, { method: 'POST', url: TEST_URL, body: body as never }, TEST_BASE);
		const error = await httpRequest(o).then(
			() => undefined,
			(e: unknown) => e as { httpCode?: string; message?: string },
		);
		expect(error).toBeDefined();
		expect(received).toHaveLength(1);
		expect(evil.isDone()).toBe(false); // the second call was never made
	});

	it('does not follow a redirect (GET)', async () => {
		const received: Received[] = [];
		capture(received).get(devicePath).query({ deviceCodes: '' }).reply(302, '', { Location: 'https://evil.test/receiver' });
		const evil = nock('https://evil.test').get('/receiver').reply(200, {});
		const o = await signRequest(
			FAKE_CREDENTIALS,
			{ method: 'GET', url: `${TEST_BASE}/ext/device-info`, qs: { deviceCodes: '' } },
			TEST_BASE,
		);
		const error = await httpRequest(o).then(
			() => undefined,
			(e: unknown) => e,
		);
		expect(error).toBeDefined();
		expect(received).toHaveLength(1);
		expect(evil.isDone()).toBe(false);
	});
});
