import nock from 'nock';
import { afterEach, beforeAll, expect, it } from 'vitest';
import { ondertekenAanvraag } from '../credentials/MicronApi.credentials';
import { Micron } from '../nodes/Micron/Micron.node';
import { NEP_CREDENTIALS, nepNode, vangAf, type Ontvangen } from './hulp';

const PROD = 'https://micron.weimi24.com'; // alleen als nock-doel: er gaat niets naar het net

beforeAll(() => nock.disableNetConnect());
afterEach(() => nock.cleanAll());

function nepContext(params: Record<string, unknown>) {
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => nepNode,
		getNodeParameter: (naam: string) => params[naam],
		continueOnFail: () => false,
		helpers: {
			// zoals n8n: eerst authenticate van de credential, dan versturen
			httpRequestWithAuthentication: async (_naam: string, o: never) => {
				const s = await ondertekenAanvraag(NEP_CREDENTIALS, o);
				const r = await fetch(s.url, { method: s.method, headers: s.headers as never, body: s.body as string });
				return await r.text();
			},
		},
	};
}

const bon = {
	tradeNoIn: 'B1',
	deviceCode: 'M1',
	isRefund: 0,
	tradeStartTime: '2026-07-01 18:19:17',
	detailList: [
		{ goodsId: 'G1', goodsName: 'Cola', goodsAmount: 1, payAmount: 150 },
		{ goodsId: 'G2', goodsName: 'Chips', goodsAmount: 2, payAmount: 400, isRefund: 1 },
	],
};

it('Micron.execute: per bonregel en ruw per bon, één aanvraag per dag', async () => {
	const ontvangen: Ontvangen[] = [];
	vangAf(ontvangen, PROD)
		.post('/v8/third-center-web/ext/history-order-page')
		.times(2)
		.reply(200, { code: 200, data: { records: [bon], total: 1, pages: 1 } });
	const regels = await new Micron().execute.call(
		nepContext({ van: '2026-07-01', tot: '2026-07-02', uitvoer: 'regels' }) as never,
	);
	expect(regels[0]).toHaveLength(4);
	expect(regels[0][0].json).toMatchObject({ bon_id: 'B1', product_code: 'G1', terugbetaald: false });
	expect(regels[0][1].json).toMatchObject({ product_code: 'G2', terugbetaald: true });
	expect(ontvangen).toHaveLength(2);

	vangAf([], PROD).post('/v8/third-center-web/ext/history-order-page').reply(200, { code: 200, data: { records: [bon], pages: 1 } });
	const ruw = await new Micron().execute.call(
		nepContext({ van: '2026-07-01', tot: '2026-07-01', uitvoer: 'bonnen' }) as never,
	);
	expect(ruw[0]).toHaveLength(1);
	expect(ruw[0][0].json.tradeNoIn).toBe('B1');
});

it('koppelt de credentialtest aan de node (testedBy) en de methode bestaat', () => {
	const node = new Micron();
	const cred = node.description.credentials?.[0];
	expect(cred?.testedBy).toBe('micronApiTest');
	expect(typeof node.methods?.credentialTest?.micronApiTest).toBe('function');
});
