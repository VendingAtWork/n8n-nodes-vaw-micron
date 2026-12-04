import type {
	IAuthenticate,
	ICredentialDataDecryptedObject,
	ICredentialType,
	IHttpRequestOptions,
	INodeProperties,
} from 'n8n-workflow';
import { maakNonce, maakSign, MICRON_URL, paramJson, type JsonWaarde } from './micronSigning';

/** Voorvoegsel van onze configuratiefouten (niet herhalen, nooit met waarden uit de credential). */
export const CONFIG_FOUT = 'Micron API (configuratie)';

const fout = (tekst: string): Error => new Error(`${CONFIG_FOUT}: ${tekst}`);

// Zoals axios: een absolute URL (ook //host) blijft zoals hij is, anders baseURL + '/' + url.
const ABSOLUUT = /^([a-z][a-z\d+\-.]*:)?\/\//i;
const combineer = (basis: string, url: string): string =>
	ABSOLUUT.test(url) ? url : `${basis.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`;

/** Spaties, regeleinden, controletekens en backslashes worden door URL-parsers stilzwijgend weggehaald of omgezet. */
function heeftOnveiligTeken(s: string): boolean {
	return [...s].some((c) => c.charCodeAt(0) <= 0x20 || c.charCodeAt(0) === 0x7f || c.charCodeAt(0) === 0x5c);
}

/**
 * Allow-list: alleen POST naar precies `doel` (standaard MICRON_URL), zonder gebruikersnaam, hash, query, qs of uri.
 * Elke andere aanvraag geeft een fout voordat er iets wordt verstuurd.
 */
export function valideerAanvraag(o: IHttpRequestOptions, doel: string = MICRON_URL): void {
	const ruw = o as IHttpRequestOptions & { uri?: unknown };
	if ((o.method ?? '').toString().toUpperCase() !== 'POST') throw fout('alleen POST is toegestaan.');
	if (ruw.uri !== undefined) throw fout('de optie uri is niet toegestaan.');
	if (o.qs !== undefined && Object.keys(o.qs).length > 0) throw fout('queryparameters zijn niet toegestaan.');
	if (typeof o.url !== 'string' || o.url === '') throw fout('de aanvraag heeft geen url.');
	const toegestaan = new URL(doel);
	let samen: string;
	if (o.baseURL !== undefined) {
		if (typeof o.baseURL !== 'string' || !ABSOLUUT.test(o.baseURL)) throw fout('ongeldige baseURL.');
		let b: URL;
		try {
			b = new URL(o.baseURL);
		} catch {
			throw fout('ongeldige baseURL.');
		}
		if (b.origin !== toegestaan.origin) throw fout('baseURL hoort niet bij Micron.');
		samen = combineer(o.baseURL, o.url);
	} else {
		if (!ABSOLUUT.test(o.url)) throw fout('de url moet volledig zijn.');
		samen = o.url;
	}
	// spaties, tabs, regeleinden en backslashes worden door URL-parsers stilzwijgend weggehaald of omgezet
	if (heeftOnveiligTeken(samen) || samen.includes('%') || samen.split('/').some((d) => d === '.' || d === '..')) {
		throw fout('de url bevat ongeldige tekens.');
	}
	let href: string;
	try {
		href = new URL(samen).href;
	} catch {
		throw fout('ongeldige url.');
	}
	if (href !== doel) throw fout('alleen POST naar het vaste Micron-adres history-order-page is toegestaan.');
}

/** App ID en secret zoals ze na het oplossen van eventuele expressies zijn. */
export function valideerSleutels(credentials: ICredentialDataDecryptedObject): { appId: string; secret: string } {
	const appId = credentials.appId;
	const secret = credentials.secretKey;
	if (typeof appId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(appId)) {
		throw fout('het App ID is ongeldig (alleen letters, cijfers, _ en -, hoogstens 64 tekens).');
	}
	if (typeof secret !== 'string' || secret === '' || /\s/.test(secret) || secret.startsWith('=')) {
		throw fout('de Secret Key is ongeldig (leeg, met spaties of een expressie).');
	}
	if (appId.includes(secret)) throw fout('het App ID mag de Secret Key niet bevatten.');
	return { appId, secret };
}

export async function ondertekenAanvraag(
	credentials: ICredentialDataDecryptedObject,
	requestOptions: IHttpRequestOptions,
	doel: string = MICRON_URL,
	klok: () => number = Date.now,
): Promise<IHttpRequestOptions> {
	const { appId, secret } = valideerSleutels(credentials);
	valideerAanvraag(requestOptions, doel);

	const body = requestOptions.body;
	if (body === null || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) {
		throw fout('de body moet een gewoon object zijn.');
	}
	const pj = paramJson(body as { [k: string]: JsonWaarde });
	const timestamp = String(klok());
	const nonce = maakNonce();

	return {
		...requestOptions,
		// Precies deze tekst wordt ondertekend en verstuurd.
		body: pj,
		json: false,
		// Een omleiding zou de handtekening naar een ander adres meesturen.
		disableFollowRedirect: true,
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

// De linter leest bij testedBy alleen het gecompileerde dist-bestand van de node en ziet het daardoor niet. De test staat
// op de node (testedBy: micronApiTest) en geeft alleen een korte uitkomst, nooit antwoordtekst van Micron.
// eslint-disable-next-line @n8n/community-nodes/credential-test-required
export class MicronApi implements ICredentialType {
	name = 'micronApi';

	displayName = 'Micron API';

	icon = { light: 'file:micron.svg', dark: 'file:micron.dark.svg' } as const;

	documentationUrl = 'https://www.npmjs.com/package/n8n-nodes-vaw-micron';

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
	];

	// Functie, zoals bij de AWS-credential: de handtekening hangt van de inhoud van elke aanvraag af.
	// De credential testen doet de node (testedBy), zodat er nooit antwoordtekst van Micron op het scherm komt.
	authenticate: IAuthenticate = (credentials, requestOptions) =>
		ondertekenAanvraag(credentials, requestOptions);
}
