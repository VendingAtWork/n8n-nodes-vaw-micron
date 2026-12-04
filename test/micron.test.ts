import { createHash } from 'node:crypto';
import nock from 'nock';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MicronApi, ondertekenAanvraag } from '../credentials/MicronApi.credentials';
import { maakSign, paramJson } from '../credentials/micronSigning';
import { bonNaarRegels, haalDag, maakDagen, maakVerzender } from '../nodes/Micron/ophalen';
import { BASIS, nepAanvraag, nepNode, NEP_CREDENTIALS, vangAf, type Ontvangen } from './hulp';

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());

const GEEN_WACHT = { pauzeMs: 0, wacht: async () => {} };
const pad = '/v8/third-center-web/ext/history-order-page';
const dag = { dag: '2026-10-25', van: '2026-10-25 06:00:00', tot: '2026-10-26 06:59:59' };

describe('handtekening', () => {
	// Vector berekend met Python (hashlib.sha1 en json.dumps(sort_keys, separators, ensure_ascii=False)),
	// dezelfde formule als verssysteem/server/src/vers/ophalen/micronapi.ts. In de repo staan geen testvectoren.
	const invoer = {
		size: 100,
		current: 1,
		payStatus: 4,
		x: { b: 1, a: [{ z: 2, y: null }] },
		gone: null,
		tradeStartTimeS: '2026-10-25 06:00:00',
	};
	const pj = '{"current":1,"payStatus":4,"size":100,"tradeStartTimeS":"2026-10-25 06:00:00","x":{"a":[{"z":2}],"b":1}}';

	it('paramJson: compact, gesorteerd (ook genest), null weg', () => {
		expect(paramJson(invoer)).toBe(pj);
		expect(paramJson({ a: undefined, b: 'é' })).toBe('{"b":"é"}');
	});

	it('SIGN is gelijk aan de vaste Python-waarde', () => {
		const sign = maakSign({
			secret: 'FAKE_SECRET',
			nonce: 'abcdefghijklmnop',
			timestamp: '1700000000000',
			appId: 'FAKE_APP',
			paramJson: pj,
		});
		expect(sign).toBe('a218cc867fcf06109b99313b678e26b2c2ef6952');
	});

	it('authenticate zet de juiste headers', async () => {
		const o = await ondertekenAanvraag(
			NEP_CREDENTIALS,
			{ method: 'POST', url: `${BASIS}/ext/history-order-page`, body: invoer as never },
			() => 1700000000000,
		);
		const h = o.headers as Record<string, string>;
		expect(h['Client-Type']).toBe('EXTERNAL');
		expect(h.APP_ID).toBe('FAKE_APP');
		expect(h.TIMESTAMP).toBe('1700000000000');
		expect(h.NONCE).toMatch(/^[0-9a-f]{13,32}$/);
		expect(h['Content-Type']).toBe('application/json');
		expect(o.body).toBe(pj);
		expect(h.SIGN).toBe(maakSign({ secret: 'FAKE_SECRET', nonce: h.NONCE, timestamp: h.TIMESTAMP, appId: 'FAKE_APP', paramJson: pj }));
	});

	it('de secret staat in een wachtwoordveld', () => {
		const veld = new MicronApi().properties.find((p) => p.name === 'secretKey');
		expect(veld?.typeOptions?.password).toBe(true);
	});
});

describe('allow-list', () => {
	const probeer = (o: Record<string, unknown>) =>
		ondertekenAanvraag(NEP_CREDENTIALS, { method: 'POST', url: `${BASIS}/ext/history-order-page`, body: {}, ...o } as never);

	it('laat het toegestane pad toe', async () => {
		await expect(probeer({})).resolves.toBeTruthy();
		await expect(probeer({ url: '/ext/history-order-page', baseURL: BASIS })).resolves.toBeTruthy();
	});

	it.each([
		['ander pad', { url: `${BASIS}/ext/aisle/stock/update` }],
		['pad met omweg', { url: `${BASIS}/ext/history-order-page/../aisle/stock/update` }],
		['andere host', { url: 'https://evil.example/v8/third-center-web/ext/history-order-page' }],
		['andere methode', { method: 'GET' }],
		['http', { url: 'http://micron.test/v8/third-center-web/ext/history-order-page' }],
		['querystring', { qs: { a: 1 } }],
		['query in url', { url: `${BASIS}/ext/history-order-page?x=1` }],
		['geen object als body', { body: 'tekst' }],
	])('weigert: %s', async (_naam, o) => {
		await expect(probeer(o)).rejects.toThrow();
	});
});

describe('echte body', () => {
	it('verstuurde body is byte voor byte de ondertekende paramJson', async () => {
		const ontvangen: Ontvangen[] = [];
		vangAf(ontvangen)
			.post(pad)
			.reply(200, { code: 200, data: { records: [], total: 0 } });
		const body = { size: 100, current: 1, zzz: null, payStatus: 4, geneste: { b: 1, a: 2 } };
		await nepAanvraag()(body);
		expect(ontvangen).toHaveLength(1);
		const { headers, body: raw } = ontvangen[0];
		expect(raw).toBe(paramJson(body));
		const hash = createHash('sha1')
			.update(`secretKey=FAKE_SECRET,nonce=${headers.nonce},timestamp=${headers.timestamp},appId=FAKE_APP,paramJson=${raw}`)
			.digest('hex');
		expect(headers.sign).toBe(hash);
		expect(headers['client-type']).toBe('EXTERNAL');
		expect(headers['content-type']).toBe('application/json');
	});
});

describe('paginering en herhalen', () => {
	const rec = (n: number) => Array.from({ length: n }, (_, i) => ({ tradeNoIn: `T${i}`, detailList: [] }));
	const antwoord = (data: unknown) => ({ code: 200, msg: 'ok', data });

	it('stopt bij pages', async () => {
		const ontvangen: Ontvangen[] = [];
		vangAf(ontvangen)
			.post(pad).reply(200, antwoord({ records: rec(2), pages: 2, total: 99 }))
			.post(pad).reply(200, antwoord({ records: rec(1), pages: 2, total: 99 }));
		const v = maakVerzender(nepNode, nepAanvraag(), GEEN_WACHT);
		expect(await haalDag(nepNode, v, dag)).toHaveLength(3);
		expect(ontvangen.map((o) => JSON.parse(o.body).current)).toEqual([1, 2]);
		const eerste = JSON.parse(ontvangen[0].body);
		expect(eerste).toMatchObject({ size: 100, payStatus: 4, tradeStartTimeS: dag.van, tradeStartTimeE: dag.tot });
	});

	it('stopt bij total (met size uit het antwoord)', async () => {
		const ontvangen: Ontvangen[] = [];
		vangAf(ontvangen)
			.post(pad).reply(200, antwoord({ records: rec(2), total: 3, size: 2 }))
			.post(pad).reply(200, antwoord({ records: rec(1), total: 3, size: 2 }));
		const v = maakVerzender(nepNode, nepAanvraag(), GEEN_WACHT);
		expect(await haalDag(nepNode, v, dag)).toHaveLength(3);
		expect(ontvangen).toHaveLength(2);
	});

	it('stopt bij een lege lijst (zonder pages en total)', async () => {
		const ontvangen: Ontvangen[] = [];
		vangAf(ontvangen)
			.post(pad).reply(200, antwoord({ records: rec(2) }))
			.post(pad).reply(200, antwoord({ records: [] }));
		const v = maakVerzender(nepNode, nepAanvraag(), GEEN_WACHT);
		expect(await haalDag(nepNode, v, dag)).toHaveLength(2);
		expect(ontvangen).toHaveLength(2);
	});

	it('probeert opnieuw bij 429 en 503, met een nieuwe handtekening', async () => {
		const ontvangen: Ontvangen[] = [];
		vangAf(ontvangen)
			.post(pad).reply(429, 'te snel')
			.post(pad).reply(503, 'weg')
			.post(pad).reply(200, antwoord({ records: [], total: 0 }));
		const wachttijden: number[] = [];
		const v = maakVerzender(nepNode, nepAanvraag(), { pauzeMs: 0, wacht: async (ms) => void wachttijden.push(ms) });
		expect(await haalDag(nepNode, v, dag)).toEqual([]);
		expect(ontvangen).toHaveLength(3);
		expect(new Set(ontvangen.map((o) => o.headers.nonce)).size).toBe(3);
		expect(wachttijden).toEqual([1000, 2000]);
	});

	it('geeft op na 3 pogingen', async () => {
		vangAf([]).post(pad).times(3).reply(500, 'stuk');
		const v = maakVerzender(nepNode, nepAanvraag(), GEEN_WACHT);
		await expect(haalDag(nepNode, v, dag)).rejects.toThrow();
	});

	it('probeert niet opnieuw bij een 4xx (behalve 429)', async () => {
		const ontvangen: Ontvangen[] = [];
		vangAf(ontvangen).post(pad).reply(403, 'nee');
		const v = maakVerzender(nepNode, nepAanvraag(), GEEN_WACHT);
		await expect(haalDag(nepNode, v, dag)).rejects.toThrow();
		expect(ontvangen).toHaveLength(1);
	});

	it('een code ongelijk aan 200 in het antwoord is een fout', async () => {
		vangAf([]).post(pad).reply(200, { code: 500, msg: 'sign error' });
		const v = maakVerzender(nepNode, nepAanvraag(), GEEN_WACHT);
		await expect(haalDag(nepNode, v, dag)).rejects.toThrow(/code 500/);
	});
});

describe('dagen en tijdzones', () => {
	it('gewone dag (zomertijd): 00:00 NL is 06:00 in Shanghai', () => {
		expect(maakDagen(nepNode, '2026-07-01', '2026-07-01')).toEqual([
			{ dag: '2026-07-01', van: '2026-07-01 06:00:00', tot: '2026-07-02 05:59:59' },
		]);
	});

	it('wisseldag 25-10-2026 (zomer naar wintertijd) is 25 uur', () => {
		const [a, b, c] = maakDagen(nepNode, '2026-10-24', '2026-10-26');
		expect(a).toEqual({ dag: '2026-10-24', van: '2026-10-24 06:00:00', tot: '2026-10-25 05:59:59' });
		expect(b).toEqual({ dag: '2026-10-25', van: '2026-10-25 06:00:00', tot: '2026-10-26 06:59:59' });
		expect(c).toEqual({ dag: '2026-10-26', van: '2026-10-26 07:00:00', tot: '2026-10-27 06:59:59' });
	});

	it('wisseldag voorjaar 29-03-2026 (23 uur)', () => {
		const [d] = maakDagen(nepNode, '2026-03-29', '2026-03-29');
		expect(d).toEqual({ dag: '2026-03-29', van: '2026-03-29 07:00:00', tot: '2026-03-30 05:59:59' });
	});

	it('Tot is inbegrepen en de periode is maximaal 62 dagen', () => {
		expect(maakDagen(nepNode, '2026-01-01', '2026-01-03')).toHaveLength(3);
		expect(maakDagen(nepNode, '2026-01-01', '2026-03-03')).toHaveLength(62);
		expect(() => maakDagen(nepNode, '2026-01-01', '2026-03-04')).toThrow(/62/);
		expect(() => maakDagen(nepNode, '2026-01-02', '2026-01-01')).toThrow();
	});

	it('datumkiezer met offset wordt een NL-kalenderdag', () => {
		expect(maakDagen(nepNode, '2026-10-24T22:00:00.000Z', '2026-10-24T22:00:00.000Z')[0].dag).toBe('2026-10-25');
	});

	it('verkoopdag en verkooptijd komen in NL-tijd', () => {
		const [r] = bonNaarRegels({
			tradeNoIn: 'B1',
			deviceCode: 'M1',
			tradeStartTime: '2026-10-26 06:30:00', // Shanghai = 23:30 CET op 25-10
			detailList: [{ goodsId: 'G', goodsName: 'Cola', goodsAmount: 1, payAmount: 250 }],
		});
		expect(r.verkoopdag).toBe('2026-10-25');
		expect(r.verkooptijd).toBe('2026-10-25T23:30:00+01:00');
	});
});

describe('uitvoer per bonregel', () => {
	const bon = (bonRefund: unknown, regelRefund?: unknown) => ({
		tradeNoIn: 'B1',
		deviceCode: 'M1',
		deviceName: 'Kantine',
		isRefund: bonRefund,
		tradeStartTime: '2026-07-01 18:19:17',
		detailList: [
			{ deviceCode: 'M1', goodsId: 'G1', goodsName: 'Cola', goodsAmount: 2, payAmount: 300, ...(regelRefund === undefined ? {} : { isRefund: regelRefund }) },
		],
	});

	it('veldnamen', () => {
		expect(bonNaarRegels(bon(0))).toEqual([
			{
				bon_id: 'B1',
				machine_id: 'M1',
				machine_naam: 'Kantine',
				verkoopdag: '2026-07-01',
				verkooptijd: '2026-07-01T12:19:17+02:00',
				product_code: 'G1',
				productnaam: 'Cola',
				aantal: 2,
				betaald_bedrag: 300,
				terugbetaald: false,
			},
		]);
	});

	it('de regel gaat vóór de bon', () => {
		expect(bonNaarRegels(bon(1, 0))[0].terugbetaald).toBe(false);
		expect(bonNaarRegels(bon(0, 1))[0].terugbetaald).toBe(true);
	});

	it('zonder regelwaarde geldt die van de bon', () => {
		expect(bonNaarRegels(bon(1))[0].terugbetaald).toBe(true);
		expect(bonNaarRegels(bon(0))[0].terugbetaald).toBe(false);
	});
});
