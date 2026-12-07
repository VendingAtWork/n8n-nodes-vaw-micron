import { createHash } from 'node:crypto';
import nock from 'nock';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MicronApi, signRequest } from '../credentials/MicronApi.credentials';
import { makeSign, paramJson } from '../credentials/micronSigning';
import { fetchDay, makeDays, makeSender, orderToLines } from '../nodes/Micron/orders';
import { fakeRequest, fakeNode, FAKE_CREDENTIALS, TEST_BASE, TEST_URL, capture, type Received } from './helpers';

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());

const NO_WAIT = { pauseMs: 0, wait: async () => {} };
const path = '/v8/third-center-web/ext/history-order-page';
const day = { day: '2026-10-25', start: '2026-10-25 06:00:00', end: '2026-10-26 06:59:59' };

describe('signature', () => {
	// Vector computed with Python (hashlib.sha1 and json.dumps(sort_keys, separators, ensure_ascii=False)).
	const input = {
		size: 100,
		current: 1,
		payStatus: 4,
		x: { b: 1, a: [{ z: 2, y: null }] },
		gone: null,
		tradeStartTimeS: '2026-10-25 06:00:00',
	};
	const pj = '{"current":1,"payStatus":4,"size":100,"tradeStartTimeS":"2026-10-25 06:00:00","x":{"a":[{"z":2}],"b":1}}';

	it('paramJson: compact, sorted (also nested), null removed', () => {
		expect(paramJson(input)).toBe(pj);
		expect(paramJson({ a: undefined, b: 'é' })).toBe('{"b":"é"}');
	});

	it('SIGN equals the fixed Python value', () => {
		const sign = makeSign({
			secret: 'FAKE_SECRET',
			nonce: 'abcdefghijklmnop',
			timestamp: '1700000000000',
			appId: 'FAKE_APP',
			paramJson: pj,
		});
		expect(sign).toBe('a218cc867fcf06109b99313b678e26b2c2ef6952');
	});

	it('authenticate sets the right headers', async () => {
		const o = await signRequest(
			FAKE_CREDENTIALS,
			{ method: 'POST', url: TEST_URL, body: input as never },
			TEST_BASE,
			() => 1700000000000,
		);
		const h = o.headers as Record<string, string>;
		expect(h['Client-Type']).toBe('EXTERNAL');
		expect(h.APP_ID).toBe('FAKE_APP');
		expect(h.TIMESTAMP).toBe('1700000000000');
		expect(h.NONCE).toMatch(/^[0-9a-f]{13,32}$/);
		expect(h['Content-Type']).toBe('application/json');
		expect(o.body).toBe(pj);
		expect(h.SIGN).toBe(makeSign({ secret: 'FAKE_SECRET', nonce: h.NONCE, timestamp: h.TIMESTAMP, appId: 'FAKE_APP', paramJson: pj }));
	});

	it('the secret is in a password field and there is no base URL field', () => {
		const props = new MicronApi().properties;
		expect(props.find((p) => p.name === 'secretKey')?.typeOptions?.password).toBe(true);
		expect(props.map((p) => p.name).sort()).toEqual(['access', 'appId', 'secretKey']);
	});
});

describe('real body', () => {
	it('the sent body is byte for byte the signed paramJson', async () => {
		const received: Received[] = [];
		capture(received)
			.post(path)
			.reply(200, { code: 200, data: { records: [], total: 0 } });
		const body = { size: 100, current: 1, zzz: null, payStatus: 4, nested: { b: 1, a: 2 } };
		await fakeRequest()(body);
		expect(received).toHaveLength(1);
		const { headers, body: raw } = received[0];
		expect(raw).toBe(paramJson(body));
		const hash = createHash('sha1')
			.update(`secretKey=FAKE_SECRET,nonce=${headers.nonce},timestamp=${headers.timestamp},appId=FAKE_APP,paramJson=${raw}`)
			.digest('hex');
		expect(headers.sign).toBe(hash);
		expect(headers['client-type']).toBe('EXTERNAL');
		expect(headers['content-type']).toBe('application/json');
	});
});

describe('paging and retrying', () => {
	const rec = (n: number) => Array.from({ length: n }, (_, i) => ({ tradeNoIn: `T${i}`, detailList: [] }));
	const response = (data: unknown) => ({ code: 200, msg: 'ok', data });

	it('stops at pages', async () => {
		const received: Received[] = [];
		capture(received)
			.post(path).reply(200, response({ records: rec(2), pages: 2, total: 99 }))
			.post(path).reply(200, response({ records: rec(1), pages: 2, total: 99 }));
		const send = makeSender(fakeNode, fakeRequest(), NO_WAIT);
		expect(await fetchDay(fakeNode, send, day)).toHaveLength(3);
		expect(received.map((o) => JSON.parse(o.body).current)).toEqual([1, 2]);
		const first = JSON.parse(received[0].body);
		expect(first).toMatchObject({ size: 100, payStatus: 4, tradeStartTimeS: day.start, tradeStartTimeE: day.end });
	});

	it('stops at total (with size from the response)', async () => {
		const received: Received[] = [];
		capture(received)
			.post(path).reply(200, response({ records: rec(2), total: 3, size: 2 }))
			.post(path).reply(200, response({ records: rec(1), total: 3, size: 2 }));
		const send = makeSender(fakeNode, fakeRequest(), NO_WAIT);
		expect(await fetchDay(fakeNode, send, day)).toHaveLength(3);
		expect(received).toHaveLength(2);
	});

	it('stops at an empty list (without pages and total)', async () => {
		const received: Received[] = [];
		capture(received)
			.post(path).reply(200, response({ records: rec(2) }))
			.post(path).reply(200, response({ records: [] }));
		const send = makeSender(fakeNode, fakeRequest(), NO_WAIT);
		expect(await fetchDay(fakeNode, send, day)).toHaveLength(2);
		expect(received).toHaveLength(2);
	});

	it('gives up when there are too many pages', async () => {
		capture([]).post(path).times(3).reply(200, response({ records: rec(1), pages: 99 }));
		const send = makeSender(fakeNode, fakeRequest(), NO_WAIT);
		await expect(fetchDay(fakeNode, send, day, { maxPages: 2 })).rejects.toThrow('more than 2 pages');
	});

	it('retries on 429 and 503, with a new signature', async () => {
		const received: Received[] = [];
		capture(received)
			.post(path).reply(429, 'too fast')
			.post(path).reply(503, 'gone')
			.post(path).reply(200, response({ records: [], total: 0 }));
		const waits: number[] = [];
		const send = makeSender(fakeNode, fakeRequest(), { pauseMs: 0, wait: async (ms) => void waits.push(ms) });
		expect(await fetchDay(fakeNode, send, day)).toEqual([]);
		expect(received).toHaveLength(3);
		expect(new Set(received.map((o) => o.headers.nonce)).size).toBe(3);
		expect(waits).toEqual([1000, 2000]);
	});

	it('gives up after 3 attempts', async () => {
		capture([]).post(path).times(3).reply(500, 'broken');
		const send = makeSender(fakeNode, fakeRequest(), NO_WAIT);
		await expect(fetchDay(fakeNode, send, day)).rejects.toThrow('Micron API: HTTP 500');
	});

	it('does not retry on a 4xx (except 429)', async () => {
		const received: Received[] = [];
		capture(received).post(path).reply(403, 'no');
		const send = makeSender(fakeNode, fakeRequest(), NO_WAIT);
		await expect(fetchDay(fakeNode, send, day)).rejects.toThrow();
		expect(received).toHaveLength(1);
	});

	it('a code other than 200 in the response is an error', async () => {
		capture([]).post(path).reply(200, { code: 500, msg: 'sign error' });
		const send = makeSender(fakeNode, fakeRequest(), NO_WAIT);
		const e = await fetchDay(fakeNode, send, day).catch((x: Error) => x);
		expect((e as Error).message).toBe('Micron API: code 500');
		expect((e as Error).message).not.toContain('sign error');
	});

	it('a response that is not JSON is an error without its text', async () => {
		capture([]).post(path).reply(200, 'FAKE_SECRET <html>');
		const send = makeSender(fakeNode, fakeRequest(), NO_WAIT);
		const e = await fetchDay(fakeNode, send, day).catch((x: Error) => x);
		expect((e as Error).message).toBe('Micron: the response is not JSON.');
	});

	it('a response without records is an error', async () => {
		capture([]).post(path).reply(200, response({ total: 0 }));
		const send = makeSender(fakeNode, fakeRequest(), NO_WAIT);
		await expect(fetchDay(fakeNode, send, day)).rejects.toThrow('the response has no records');
	});
});

describe('days and time zones', () => {
	it('normal day (summer time): 00:00 local is 06:00 in Shanghai', () => {
		expect(makeDays(fakeNode, '2026-07-01', '2026-07-01')).toEqual([
			{ day: '2026-07-01', start: '2026-07-01 06:00:00', end: '2026-07-02 05:59:59' },
		]);
	});

	it('change day 25-10-2026 (summer to winter time) is 25 hours', () => {
		const [a, b, c] = makeDays(fakeNode, '2026-10-24', '2026-10-26');
		expect(a).toEqual({ day: '2026-10-24', start: '2026-10-24 06:00:00', end: '2026-10-25 05:59:59' });
		expect(b).toEqual({ day: '2026-10-25', start: '2026-10-25 06:00:00', end: '2026-10-26 06:59:59' });
		expect(c).toEqual({ day: '2026-10-26', start: '2026-10-26 07:00:00', end: '2026-10-27 06:59:59' });
	});

	it('change day in spring 29-03-2026 (23 hours)', () => {
		const [d] = makeDays(fakeNode, '2026-03-29', '2026-03-29');
		expect(d).toEqual({ day: '2026-03-29', start: '2026-03-29 07:00:00', end: '2026-03-30 05:59:59' });
	});

	it('the end date is included and the period is at most 62 days', () => {
		expect(makeDays(fakeNode, '2026-01-01', '2026-01-03')).toHaveLength(3);
		expect(makeDays(fakeNode, '2026-01-01', '2026-03-03')).toHaveLength(62);
		expect(() => makeDays(fakeNode, '2026-01-01', '2026-03-04')).toThrow(/62/);
		expect(() => makeDays(fakeNode, '2026-01-02', '2026-01-01')).toThrow();
		expect(() => makeDays(fakeNode, 'nonsense', '2026-01-01')).toThrow(/valid dates/);
	});

	it('a date picker value with an offset becomes a local calendar day', () => {
		expect(makeDays(fakeNode, '2026-10-24T22:00:00.000Z', '2026-10-24T22:00:00.000Z')[0].day).toBe('2026-10-25');
	});

	it('sale_date and sale_time are in local time', () => {
		const [r] = orderToLines({
			tradeNoIn: 'B1',
			deviceCode: 'M1',
			tradeStartTime: '2026-10-26 06:30:00', // Shanghai = 23:30 CET on 25-10
			detailList: [{ goodsId: 'G', goodsName: 'Cola', goodsAmount: 1, payAmount: 250 }],
		});
		expect(r.sale_date).toBe('2026-10-25');
		expect(r.sale_time).toBe('2026-10-25T23:30:00+01:00');
	});
});

describe('output per order line', () => {
	const order = (orderRefund: unknown, lineRefund?: unknown) => ({
		tradeNoIn: 'B1',
		deviceCode: 'M1',
		deviceName: 'Canteen',
		isRefund: orderRefund,
		tradeStartTime: '2026-07-01 18:19:17',
		detailList: [
			{ deviceCode: 'M1', goodsId: 'G1', goodsName: 'Cola', goodsAmount: 2, payAmount: 300, ...(lineRefund === undefined ? {} : { isRefund: lineRefund }) },
		],
	});

	it('field names', () => {
		expect(orderToLines(order(0))).toEqual([
			{
				order_id: 'B1',
				device_code: 'M1',
				device_name: 'Canteen',
				sale_date: '2026-07-01',
				sale_time: '2026-07-01T12:19:17+02:00',
				goods_id: 'G1',
				goods_name: 'Cola',
				quantity: 2,
				paid_amount: 3,
				refunded: false,
			},
		]);
	});

	it('the line goes before the order', () => {
		expect(orderToLines(order(1, 0))[0].refunded).toBe(false);
		expect(orderToLines(order(0, 1))[0].refunded).toBe(true);
	});

	it('without a line value the order value applies', () => {
		expect(orderToLines(order(1))[0].refunded).toBe(true);
		expect(orderToLines(order(0))[0].refunded).toBe(false);
	});

	it('an order without lines gives no rows', () => {
		expect(orderToLines({ tradeNoIn: 'B1' })).toEqual([]);
	});
});
