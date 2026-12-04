import nock from 'nock';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Micron } from '../nodes/Micron/Micron.node';
import { haalDag, maakVerzender } from '../nodes/Micron/ophalen';
import { nepNode, nepAanvraag, vangAf } from './hulp';

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());

const GEEN_WACHT = { pauzeMs: 0, wacht: async () => {} };
const dag = { dag: '2026-10-25', van: '2026-10-25 06:00:00', tot: '2026-10-26 06:59:59' };

/** Zo'n fout geeft n8n terug: met de headers van de aanvraag en de tekst van Micron erin. */
const lekkendeFout = (status: string) =>
	Object.assign(new Error('Request failed APP_ID FAKE_APP SIGN deadbeef msg: FAKE_SECRET'), {
		httpCode: status,
		description: 'Micron zegt: appId FAKE_APP onbekend',
		cause: { config: { headers: { APP_ID: 'FAKE_APP', SIGN: 'deadbeef' } } },
		context: { data: 'FAKE_SECRET' },
	});

describe('foutafhandeling zonder lekken', () => {
	it('een http-fout wordt een korte eigen melding, zonder cause of antwoordtekst', async () => {
		let n = 0;
		const v = maakVerzender(nepNode, async () => {
			n++;
			throw lekkendeFout('401');
		}, GEEN_WACHT);
		const e = (await haalDag(nepNode, v, dag).catch((x: unknown) => x)) as Error & { cause?: unknown };
		expect(e.message).toBe('Micron-API: HTTP 401');
		// n8n maakt zelf een interne cause met dezelfde tekst; de axios-fout (headers, antwoord) zit er niet in
		expect((e.cause as Error | undefined)?.message ?? e.message).toBe('Micron-API: HTTP 401');
		const alles = JSON.stringify(e, Object.getOwnPropertyNames(e));
		for (const geheim of ['FAKE_APP', 'FAKE_SECRET', 'deadbeef', 'Micron zegt']) expect(alles).not.toContain(geheim);
		expect(n).toBe(1); // 401 wordt niet herhaald
	});

	it('een omleiding (3xx) wordt een fout en niet herhaald', async () => {
		let n = 0;
		const v = maakVerzender(nepNode, async () => {
			n++;
			throw lekkendeFout('302');
		}, GEEN_WACHT);
		await expect(haalDag(nepNode, v, dag)).rejects.toThrow('Micron-API: HTTP 302');
		expect(n).toBe(1);
	});

	it('configuratiefouten worden niet herhaald', async () => {
		let n = 0;
		const v = maakVerzender(nepNode, async () => {
			n++;
			throw new Error('Micron API (configuratie): alleen POST is toegestaan.');
		}, GEEN_WACHT);
		await expect(haalDag(nepNode, v, dag)).rejects.toThrow('Micron API (configuratie)');
		expect(n).toBe(1);
	});

	it('netwerkfouten en 5xx worden wel 3 keer geprobeerd', async () => {
		let n = 0;
		const v = maakVerzender(nepNode, async () => {
			n++;
			throw Object.assign(new Error('ECONNRESET FAKE_APP'), { code: 'ECONNRESET' });
		}, GEEN_WACHT);
		const e = (await haalDag(nepNode, v, dag).catch((x: unknown) => x)) as Error;
		expect(n).toBe(3);
		expect(e.message).toBe('Micron-API: niet bereikbaar');
	});

	it('een 302 van de nep-server komt als fout aan (geen omleiding gevolgd)', async () => {
		const ontvangen: never[] = [];
		vangAf(ontvangen).post('/v8/third-center-web/ext/history-order-page').reply(302, '', { Location: 'https://evil.test/x' });
		const v = maakVerzender(nepNode, nepAanvraag(), GEEN_WACHT);
		await expect(haalDag(nepNode, v, dag)).rejects.toThrow('Micron-API: HTTP 302');
	});
});

describe('credential-test van de node', () => {
	const test = new Micron().methods.credentialTest.micronApiTest;
	const metHttp = (antwoord: () => unknown) =>
		({ helpers: { request: async () => antwoord() } }) as never;
	const data = { appId: 'FAKE_APP', secretKey: 'FAKE_SECRET' };

	it('OK bij HTTP 200 en code 200', async () => {
		const r = await test.call(metHttp(() => ({ statusCode: 200, body: '{"code":200,"data":{"records":[]}}' })), { data } as never);
		expect(r).toEqual({ status: 'OK', message: 'OK' });
	});

	it('toont alleen HTTP-status en code, nooit antwoordtekst', async () => {
		const r = await test.call(
			metHttp(() => ({ statusCode: 200, body: '{"code":401,"msg":"appId FAKE_APP bestaat niet; sign FAKE_SECRET"}' })),
			{ data } as never,
		);
		expect(r).toEqual({ status: 'Error', message: 'Mislukt (HTTP 200 / code 401)' });
		const r2 = await test.call(metHttp(() => ({ statusCode: 500, body: 'FAKE_SECRET stuk' })), { data } as never);
		expect(r2).toEqual({ status: 'Error', message: 'Mislukt (HTTP 500)' });
	});

	it('een fout van het netwerk toont geen details', async () => {
		const r = await test.call(
			metHttp(() => {
				throw new Error('connect ECONNREFUSED FAKE_SECRET');
			}),
			{ data } as never,
		);
		expect(r).toEqual({ status: 'Error', message: 'Mislukt (niet bereikbaar)' });
	});

	it('een ongeldig App ID geeft onze configuratiemelding zonder de waarde', async () => {
		const r = await test.call(metHttp(() => ({})), { data: { appId: 'a b', secretKey: 'FAKE_SECRET' } } as never);
		expect(r.status).toBe('Error');
		expect(r.message).not.toContain('a b');
		expect(r.message).not.toContain('FAKE_SECRET');
	});
});
