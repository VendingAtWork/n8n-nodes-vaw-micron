import type {
	IAuthenticate,
	ICredentialDataDecryptedObject,
	ICredentialTestRequest,
	ICredentialType,
	IHttpRequestOptions,
	INodeProperties,
} from 'n8n-workflow';
import {
	maakNonce,
	maakSign,
	paramJson,
	STANDAARD_BASIS_URL,
	TOEGESTAAN_PAD,
	type JsonWaarde,
} from './micronSigning';

/**
 * Allow-list: alleen POST naar {basis-URL}/ext/history-order-page, zonder querystring.
 * Elke andere aanvraag geeft een fout voordat er iets wordt verstuurd.
 */
export function valideerAanvraag(basisUrl: string, o: IHttpRequestOptions): void {
	const basis = basisUrl.replace(/\/+$/, '');
	let doel: URL;
	try {
		const url = o.url ?? '';
		const volledig = /^https?:\/\//i.test(url)
			? url
			: `${(o.baseURL ?? basis).replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`;
		doel = new URL(volledig);
		const toegestaan = new URL(`${basis}${TOEGESTAAN_PAD}`);
		const gelijk =
			(o.method ?? 'GET').toUpperCase() === 'POST' &&
			doel.protocol === 'https:' &&
			doel.origin === toegestaan.origin &&
			doel.pathname.replace(/\/+$/, '') === toegestaan.pathname &&
			!doel.search &&
			(!o.qs || Object.keys(o.qs).length === 0);
		if (!gelijk) throw new Error('niet toegestaan');
	} catch {
		throw new Error(
			`Micron API: deze credential staat alleen POST ${TOEGESTAAN_PAD} toe op de ingestelde basis-URL (https).`,
		);
	}
	if (o.baseURL && o.baseURL.replace(/\/+$/, '') !== basis && !/^https?:\/\//i.test(o.url ?? '')) {
		throw new Error('Micron API: de basis-URL van de aanvraag wijkt af van de credential.');
	}
}

export async function ondertekenAanvraag(
	credentials: ICredentialDataDecryptedObject,
	requestOptions: IHttpRequestOptions,
	klok: () => number = Date.now,
): Promise<IHttpRequestOptions> {
	const appId = String(credentials.appId ?? '');
	const secret = String(credentials.secretKey ?? '');
	const basis = String(credentials.baseUrl || STANDAARD_BASIS_URL);
	if (!appId || !secret) throw new Error('Micron API: App ID en Secret Key zijn verplicht.');

	valideerAanvraag(basis, requestOptions);

	const body = requestOptions.body;
	if (body === null || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) {
		throw new Error('Micron API: de body moet een gewoon object zijn.');
	}
	const pj = paramJson(body as { [k: string]: JsonWaarde });
	const timestamp = String(klok());
	const nonce = maakNonce();

	return {
		...requestOptions,
		// Precies deze tekst wordt ondertekend en verstuurd.
		body: pj,
		json: false,
		headers: {
			...(requestOptions.headers ?? {}),
			'Client-Type': 'EXTERNAL',
			APP_ID: appId,
			SIGN: maakSign({ secret, nonce, timestamp, appId, paramJson: pj }),
			TIMESTAMP: timestamp,
			NONCE: nonce,
			'Content-Type': 'application/json',
		},
	};
}

export class MicronApi implements ICredentialType {
	name = 'micronApi';

	displayName = 'Micron API';

	icon = { light: 'file:micron.svg', dark: 'file:micron.dark.svg' } as const;

	documentationUrl = 'https://github.com/VendingAtWork/n8n-nodes-vaw-micron#readme';

	properties: INodeProperties[] = [
		{ displayName: 'App ID', name: 'appId', type: 'string', default: '', required: true },
		{
			displayName: 'Secret Key',
			name: 'secretKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
		},
		{
			displayName: 'Basis-URL',
			name: 'baseUrl',
			type: 'string',
			default: STANDAARD_BASIS_URL,
			required: true,
		},
	];

	// Functie, zoals bij de AWS-credential: de handtekening hangt van de inhoud van elke aanvraag af.
	authenticate: IAuthenticate = (credentials, requestOptions) =>
		ondertekenAanvraag(credentials, requestOptions);

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: TOEGESTAAN_PAD,
			method: 'POST',
			body: {
				current: 1,
				size: 1,
				payStatus: 4,
				tradeStartTimeS: '2020-01-01 00:00:00',
				tradeStartTimeE: '2020-01-01 00:01:00',
			},
		},
	};
}
