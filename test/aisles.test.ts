import nock from 'nock';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { signRequest } from '../credentials/MicronApi.credentials';
import { DEVICE_INFO_URL, makeSign } from '../credentials/micronSigning';
import { Micron } from '../nodes/Micron/Micron.node';
import { devicesToAisles, parseDeviceCodes } from '../nodes/Micron/aisles';
import { FAKE_CREDENTIALS, fakeNode, capture, type Received } from './helpers';

const PROD = 'https://micron.weimi24.com'; // only as a nock target: nothing goes to the network

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());

const devices = [
	{
		deviceCode: '8626040501',
		deviceName: 'Head Office Canteen',
		cabinets: [
			{
				layers: [
					{
						aisles: [
							{ code: '0-A02', showName: 'A2', goodsId: 'g2', goodsName: 'Stew', goodsCustomCode: '16150', maxStock: 6, currStock: 2, measurement: 0 },
							{ code: '0-A01', showName: 'A1', goodsId: 'g1', goodsName: 'Meal', goodsCustomCode: '16151', maxStock: '8', currStock: 0 },
						],
					},
					{ aisles: [{ code: '0-B01', showName: 'B1', goodsId: null, maxStock: 5, currStock: null }] },
				],
			},
		],
	},
	{ deviceCode: '82160084', cabinets: [{ layers: [{ aisles: [{ code: '0-A01', goodsId: 'w', goodsName: 'Meat', maxStock: 'x', measurement: 1 }] }] }] },
	null,
];

describe('aisles from device-info', () => {
	it('one row per aisle, sorted, with capacity and stock as numbers', () => {
		const v = devicesToAisles(fakeNode, devices);
		expect(v.map((x) => `${x.device_code} ${x.aisle_code}`)).toEqual(['82160084 0-A01', '8626040501 0-A01', '8626040501 0-A02', '8626040501 0-B01']);
		expect(v[1]).toEqual({
			device_code: '8626040501',
			device_name: 'Head Office Canteen',
			cabinet: 1,
			aisle_code: '0-A01',
			aisle_name: 'A1',
			goods_id: 'g1',
			goods_custom_code: '16151',
			goods_name: 'Meal',
			capacity: 8,
			stock: 0,
			unit: 'piece',
			empty: false,
		});
		expect(v[3]).toMatchObject({ empty: true, capacity: 5, stock: null, goods_id: '' });
		// without a name: the code; not a number: null; measurement 1 = gram
		expect(v[0]).toMatchObject({ device_name: '82160084', capacity: null, unit: 'gram', aisle_name: '0-A01' });
	});

	it('not a list: error', () => {
		expect(() => devicesToAisles(fakeNode, { records: [] })).toThrow(/did not return a list/);
	});

	it('device codes field: empty, numbers with spaces, duplicates and errors', () => {
		expect(parseDeviceCodes(fakeNode, '')).toBe('');
		expect(parseDeviceCodes(fakeNode, undefined)).toBe('');
		expect(parseDeviceCodes(fakeNode, ' 82160030 , 8626040501,82160030 ')).toBe('82160030,8626040501');
		expect(parseDeviceCodes(fakeNode, 82160030)).toBe('82160030');
		expect(() => parseDeviceCodes(fakeNode, '8216;0030')).toThrow(/Device Codes/);
		expect(() => parseDeviceCodes(fakeNode, ',')).toThrow(/Device Codes/);
		expect(() => parseDeviceCodes(fakeNode, Array.from({ length: 201 }, (_, i) => i + 1).join(','))).toThrow(/at most 200/);
	});
});

describe('signing the device-info GET', () => {
	it('signs {"deviceCodes":""}, puts the parameter in the URL and sends no body or qs', async () => {
		const o = await signRequest(FAKE_CREDENTIALS, { method: 'GET', url: DEVICE_INFO_URL, qs: { deviceCodes: '' } }, undefined, () => 1765000000000);
		expect(o.url).toBe(DEVICE_INFO_URL + '?deviceCodes=');
		expect(o.qs).toBeUndefined();
		expect(o.body).toBeUndefined();
		const h = o.headers as Record<string, string>;
		expect(h.TIMESTAMP).toBe('1765000000000');
		expect(h.SIGN).toBe(
			makeSign({ secret: 'FAKE_SECRET', nonce: h.NONCE, timestamp: h.TIMESTAMP, appId: 'FAKE_APP', paramJson: '{"deviceCodes":""}' }),
		);
	});

	it('with device codes: the same text in signature and URL', async () => {
		const o = await signRequest(FAKE_CREDENTIALS, { method: 'GET', url: DEVICE_INFO_URL, qs: { deviceCodes: '1,2' } });
		expect(o.url).toBe(DEVICE_INFO_URL + '?deviceCodes=1%2C2');
		const h = o.headers as Record<string, string>;
		expect(h.SIGN).toBe(
			makeSign({ secret: 'FAKE_SECRET', nonce: h.NONCE, timestamp: h.TIMESTAMP, appId: 'FAKE_APP', paramJson: '{"deviceCodes":"1,2"}' }),
		);
	});
});

it('Micron.execute "Get Aisles": one GET with a signed query, aisles as items', async () => {
	const received: Received[] = [];
	const scope = capture(received, PROD);
	// nock only answers on exactly this path with exactly this query
	scope.get('/v8/third-center-web/ext/device-info').query({ deviceCodes: '8626040501' }).reply(200, { code: 200, data: devices.slice(0, 1) });
	const params: Record<string, unknown> = { operation: 'aisles', deviceCodes: '8626040501' };
	const context = {
		getInputData: () => [{ json: {} }],
		getNode: () => fakeNode,
		getNodeParameter: (name: string) => params[name],
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: async (_name: string, o: never) => {
				const s = await signRequest(FAKE_CREDENTIALS, o);
				const r = await fetch(s.url, { method: s.method, headers: s.headers as never, body: s.body as string });
				return await r.text();
			},
		},
	};
	const out = await new Micron().execute.call(context as never);
	expect(out[0]).toHaveLength(3);
	expect(out[0][0].json).toMatchObject({ device_code: '8626040501', aisle_code: '0-A01', capacity: 8 });
	expect(scope.isDone()).toBe(true);
	expect(received).toHaveLength(1);
	expect(received[0].body).toBe('');
	expect(received[0].headers.sign).toBe(
		makeSign({
			secret: 'FAKE_SECRET',
			nonce: received[0].headers.nonce,
			timestamp: received[0].headers.timestamp,
			appId: 'FAKE_APP',
			paramJson: '{"deviceCodes":"8626040501"}',
		}),
	);
});
