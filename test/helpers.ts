import type { INode } from 'n8n-workflow';
import nock from 'nock';
import { signRequest } from '../credentials/MicronApi.credentials';

export const TEST_BASE = 'https://micron.test/v8/third-center-web';
export const TEST_URL = `${TEST_BASE}/ext/history-order-page`;
export const FAKE_CREDENTIALS = { appId: 'FAKE_APP', secretKey: 'FAKE_SECRET' };

export const fakeNode: INode = {
	id: 'x',
	name: 'Micron',
	type: 'n8n-nodes-vaw-micron.micron',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

export interface Received {
	headers: Record<string, string>;
	body: string;
}

/** Sends through the real signing function (with a fake target) and real fetch to nock. */
export function fakeRequest() {
	return async (body: Record<string, unknown>): Promise<unknown> => {
		const o = await signRequest(
			FAKE_CREDENTIALS,
			{ method: 'POST', url: TEST_URL, body: body as never },
			TEST_BASE,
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

export function capture(received: Received[], host = 'https://micron.test') {
	const scope = nock(host);
	scope.on('request', (req: { headers: unknown }, _i: unknown, body: string) => {
		const headers: Record<string, string> = {};
		const h = req.headers as { forEach?: (f: (v: unknown, k: string) => void) => void };
		if (typeof h.forEach === 'function') h.forEach((v, k) => (headers[k.toLowerCase()] = String(v)));
		else for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = String(v);
		received.push({ headers, body });
	});
	return scope;
}
