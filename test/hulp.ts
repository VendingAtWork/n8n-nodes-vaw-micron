import type { INode } from 'n8n-workflow';
import nock from 'nock';
import { ondertekenAanvraag } from '../credentials/MicronApi.credentials';

export const TEST_URL = 'https://micron.test/v8/third-center-web/ext/history-order-page';
export const NEP_CREDENTIALS = { appId: 'FAKE_APP', secretKey: 'FAKE_SECRET' };

export const nepNode: INode = {
	id: 'x',
	name: 'Micron',
	type: 'n8n-nodes-vaw-micron.micron',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

export interface Ontvangen {
	headers: Record<string, string>;
	body: string;
}

/** Stuurt via de echte authenticate-functie (met nep-doel) en echte fetch naar nock. */
export function nepAanvraag() {
	return async (body: Record<string, unknown>): Promise<unknown> => {
		const o = await ondertekenAanvraag(
			NEP_CREDENTIALS,
			{ method: 'POST', url: TEST_URL, body: body as never },
			TEST_URL,
		);
		const r = await fetch(o.url, {
			method: 'POST',
			headers: o.headers as Record<string, string>,
			body: o.body as string,
			redirect: 'manual',
		});
		if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { httpCode: String(r.status) });
		return await r.text();
	};
}

export function vangAf(ontvangen: Ontvangen[], host = 'https://micron.test') {
	const scope = nock(host);
	scope.on('request', (req: { headers: unknown }, _i: unknown, body: string) => {
		const headers: Record<string, string> = {};
		const h = req.headers as { forEach?: (f: (v: unknown, k: string) => void) => void };
		if (typeof h.forEach === 'function') h.forEach((v, k) => (headers[k.toLowerCase()] = String(v)));
		else for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = String(v);
		ontvangen.push({ headers, body });
	});
	return scope;
}
