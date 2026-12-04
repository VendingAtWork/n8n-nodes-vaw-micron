import type { INode } from 'n8n-workflow';
import nock from 'nock';
import { ondertekenAanvraag } from '../credentials/MicronApi.credentials';

export const BASIS = 'https://micron.test/v8/third-center-web';
export const NEP_CREDENTIALS = { appId: 'FAKE_APP', secretKey: 'FAKE_SECRET', baseUrl: BASIS };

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

/** Stuurt via de echte authenticate-functie en echte fetch naar nock; legt de ruwe aanvraag vast. */
export function nepAanvraag() {
	return async (body: Record<string, unknown>): Promise<unknown> => {
		const o = await ondertekenAanvraag(NEP_CREDENTIALS, {
			method: 'POST',
			url: `${BASIS}/ext/history-order-page`,
			body: body as never,
		});
		const r = await fetch(o.url, {
			method: 'POST',
			headers: o.headers as Record<string, string>,
			body: o.body as string,
		});
		if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { httpCode: String(r.status) });
		return await r.text();
	};
}

export function vangAf(ontvangen: Ontvangen[]) {
	const scope = nock('https://micron.test');
	scope.on('request', (req: { headers: unknown }, _i: unknown, body: string) => {
		const headers: Record<string, string> = {};
		const h = req.headers as { forEach?: (f: (v: unknown, k: string) => void) => void };
		if (typeof h.forEach === 'function') h.forEach((v, k) => (headers[k.toLowerCase()] = String(v)));
		else for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = String(v);
		ontvangen.push({ headers, body });
	});
	return scope;
}
