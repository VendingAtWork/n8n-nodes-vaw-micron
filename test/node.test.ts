import nock from 'nock';
import { afterEach, beforeAll, expect, it } from 'vitest';
import { signRequest } from '../credentials/MicronApi.credentials';
import { Micron } from '../nodes/Micron/Micron.node';
import { FAKE_CREDENTIALS, fakeNode, capture } from './helpers';

const PROD = 'https://micron.weimi24.com'; // only as a nock target: nothing goes to the network

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());

function fakeContext(params: Record<string, unknown>) {
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => fakeNode,
		getNodeParameter: (name: string, _i?: number, fallback?: unknown) => params[name] ?? fallback,
		continueOnFail: () => false,
		helpers: {
			// like n8n: first authenticate of the credential, then send
			httpRequestWithAuthentication: async (_name: string, o: never) => {
				const s = await signRequest(FAKE_CREDENTIALS, o);
				const r = await fetch(s.url, { method: s.method, headers: s.headers as never, body: s.body as string });
				return await r.text();
			},
		},
	};
}

const order = {
	tradeNoIn: 'B1',
	deviceCode: 'M1',
	isRefund: 0,
	tradeStartTime: '2026-07-01 18:19:17',
	detailList: [
		{ goodsId: 'G1', goodsName: 'Cola', goodsAmount: 1, payAmount: 150 },
		{ goodsId: 'G2', goodsName: 'Chips', goodsAmount: 2, payAmount: 400, isRefund: 1 },
	],
};

it('Micron.execute: per order line and raw per order, one request per day', async () => {
	const received: Parameters<typeof capture>[0] = [];
	capture(received, PROD)
		.post('/v8/third-center-web/ext/history-order-page')
		.times(2)
		.reply(200, { code: 200, data: { records: [order], total: 1, pages: 1 } });
	const lines = await new Micron().execute.call(
		fakeContext({ operation: 'orders', startDate: '2026-07-01', endDate: '2026-07-02', output: 'lines' }) as never,
	);
	expect(lines[0]).toHaveLength(4);
	expect(lines[0][0].json).toMatchObject({ order_id: 'B1', goods_id: 'G1', refunded: false });
	expect(lines[0][1].json).toMatchObject({ goods_id: 'G2', refunded: true });
	expect(received).toHaveLength(2);

	capture([], PROD).post('/v8/third-center-web/ext/history-order-page').reply(200, { code: 200, data: { records: [order], pages: 1 } });
	const raw = await new Micron().execute.call(
		fakeContext({ operation: 'orders', startDate: '2026-07-01', endDate: '2026-07-01', output: 'orders' }) as never,
	);
	expect(raw[0]).toHaveLength(1);
	expect(raw[0][0].json.tradeNoIn).toBe('B1');
});

it('Micron.execute: the default operation is orders', async () => {
	capture([], PROD).post('/v8/third-center-web/ext/history-order-page').reply(200, { code: 200, data: { records: [], pages: 1 } });
	const r = await new Micron().execute.call(
		fakeContext({ startDate: '2026-07-01', endDate: '2026-07-01', output: 'lines' }) as never,
	);
	expect(r[0]).toHaveLength(0);
});

it('Micron.execute: an invalid period becomes an error', async () => {
	await expect(
		new Micron().execute.call(
			fakeContext({ operation: 'orders', startDate: '2026-07-02', endDate: '2026-07-01', output: 'lines' }) as never,
		),
	).rejects.toThrow(/End Date is before Start Date/);
});

it('describes the operations and parameters in English', () => {
	const d = new Micron().description;
	const op = d.properties.find((p) => p.name === 'operation');
	expect(op?.default).toBe('orders');
	expect((op?.options as Array<{ name: string; value: string; action: string; description: string }>)).toEqual([
		{ name: 'Get Orders', value: 'orders', action: 'Get orders', description: 'Get paid orders for a period' },
		{
			name: 'Get Aisles',
			value: 'aisles',
			action: 'Get aisles',
			description: 'Get product, capacity and current stock per aisle (read only)',
		},
	]);
	expect(d.properties.map((p) => p.name)).toEqual(['operation', 'deviceCodes', 'startDate', 'endDate', 'output']);
	const out = d.properties.find((p) => p.name === 'output');
	expect(out?.default).toBe('lines');
	expect((out?.options as Array<{ name: string; value: string }>)).toEqual([
		{ name: 'One Item per Order Line', value: 'lines' },
		{ name: 'One Item per Order (Raw)', value: 'orders' },
	]);
	expect(d.properties.find((p) => p.name === 'deviceCodes')?.description).toBe(
		'Device codes separated by commas. Empty = all devices.',
	);
	expect(d.subtitle).toContain('aisles');
});

it('links the credential test to the node (testedBy) and the method exists', () => {
	const node = new Micron();
	const cred = node.description.credentials?.[0];
	expect(cred?.name).toBe('micronApi');
	expect(cred?.testedBy).toBe('micronApiTest');
	expect(node.description.name).toBe('micron');
	expect(node.description.version).toEqual([1]);
	expect(typeof node.methods?.credentialTest?.micronApiTest).toBe('function');
});
