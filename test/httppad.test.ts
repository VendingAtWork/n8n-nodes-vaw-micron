import nock from 'nock';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ondertekenAanvraag } from '../credentials/MicronApi.credentials';
import { maakSign, paramJson } from '../credentials/micronSigning';
import { NEP_CREDENTIALS, TEST_URL, vangAf, type Ontvangen } from './hulp';

// httpRequest wordt niet vanuit de index van het pakket geëxporteerd; we laden het bestand zelf.
const pad_naar_request = '../node_modules/@n8n/backend-network/dist/http/axios/request.js';
const { httpRequest } = (await import(/* @vite-ignore */ pad_naar_request)) as {
	httpRequest: (o: unknown) => Promise<unknown>;
};

// Dit gaat langs het echte http-pad van n8n (httpRequest uit @n8n/backend-network, axios eronder),
// niet langs fetch: zo zien we wat n8n met onze body en headers doet. Het doel is een nep-server (nock).
beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());

const body = { size: 100, current: 1, zzz: null, payStatus: 4, geneste: { b: 1, a: 2 } };
const pad = '/v8/third-center-web/ext/history-order-page';

describe('n8n http-pad (httpRequest)', () => {
	it('verstuurt de ondertekende body byte voor byte, met de juiste headers', async () => {
		const ontvangen: Ontvangen[] = [];
		vangAf(ontvangen).post(pad).reply(200, { code: 200, data: { records: [] } });
		const o = await ondertekenAanvraag(NEP_CREDENTIALS, { method: 'POST', url: TEST_URL, body: body as never }, TEST_URL);
		await httpRequest(o);
		expect(ontvangen).toHaveLength(1);
		const { headers, body: raw } = ontvangen[0];
		expect(raw).toBe(paramJson(body));
		expect(headers['client-type']).toBe('EXTERNAL');
		expect(headers.app_id).toBe('FAKE_APP');
		expect(headers['content-type']).toContain('application/json');
		expect(headers.nonce).toMatch(/^[0-9a-f]{13,32}$/);
		expect(headers.timestamp).toMatch(/^\d{13}$/);
		expect(headers.sign).toBe(
			maakSign({ secret: 'FAKE_SECRET', nonce: headers.nonce, timestamp: headers.timestamp, appId: 'FAKE_APP', paramJson: raw }),
		);
	});

	it('volgt een omleiding niet', async () => {
		const ontvangen: Ontvangen[] = [];
		const scope = vangAf(ontvangen);
		scope.post(pad).reply(302, '', { Location: 'https://evil.test/ontvanger' });
		const evil = nock('https://evil.test').post('/ontvanger').reply(200, {});
		const o = await ondertekenAanvraag(NEP_CREDENTIALS, { method: 'POST', url: TEST_URL, body: body as never }, TEST_URL);
		const fout = await httpRequest(o).then(
			() => undefined,
			(e: unknown) => e as { httpCode?: string; message?: string },
		);
		expect(fout).toBeDefined();
		expect(ontvangen).toHaveLength(1);
		expect(evil.isDone()).toBe(false); // de tweede aanroep is nooit gedaan
	});
});
