import { describe, expect, it } from 'vitest';
import { ondertekenAanvraag, valideerAanvraag, valideerSleutels } from '../credentials/MicronApi.credentials';
import { MICRON_URL } from '../credentials/micronSigning';

const B = 'https://micron.weimi24.com/v8/third-center-web';
const P = '/ext/history-order-page';
const BS = String.fromCharCode(92); // een backslash

// [naam, opties, toegestaan?]
const gevallen: Array<[string, Record<string, unknown>, boolean]> = [
	['het vaste adres', { method: 'POST', url: B + P }, true],
	['post in kleine letters', { method: 'post', url: B + P }, true],
	['hoofdletters in de host (zelfde host)', { method: 'POST', url: 'https://MICRON.weimi24.com/v8/third-center-web' + P }, true],
	['poort 443 (zelfde adres)', { method: 'POST', url: 'https://micron.weimi24.com:443/v8/third-center-web' + P }, true],
	['baseURL van Micron plus relatief pad', { method: 'POST', baseURL: B, url: P }, true],
	['slash aan het eind', { method: 'POST', url: B + P + '/' }, false],
	['dubbele slash', { method: 'POST', url: B + '//ext/history-order-page' }, false],
	['dotdot naar het pad', { method: 'POST', url: B + '/ext/aisle/../history-order-page' }, false],
	['dotdot naar stock', { method: 'POST', url: B + P + '/../aisle/stock/update' }, false],
	['%2e%2e', { method: 'POST', url: B + '/ext/x/%2e%2e/history-order-page' }, false],
	['%2F', { method: 'POST', url: B + '/ext%2Fhistory-order-page' }, false],
	['percent-gecodeerde letter', { method: 'POST', url: B + '/ext/%68istory-order-page' }, false],
	['query', { method: 'POST', url: B + P + '?a=1' }, false],
	['lege query', { method: 'POST', url: B + P + '?' }, false],
	['fragment', { method: 'POST', url: B + P + '#x' }, false],
	['fragment dat de stock-aanroep verbergt', { method: 'POST', url: B + '/ext/aisle/stock/update#' + P }, false],
	['fragment op het eind (axios laat dat weg)', { method: 'POST', url: B + '/ext/aisle/stock/update#' }, false],
	['fragment naar deur', { method: 'POST', url: B + '/ext/open/door#' }, false],
	['hoofdletters in het pad', { method: 'POST', url: B + '/ext/HISTORY-order-page' }, false],
	['userinfo naar kwaadwillende host', { method: 'POST', url: 'https://micron.weimi24.com@evil.com/v8/third-center-web' + P }, false],
	['gebruikersnaam en wachtwoord bij Micron', { method: 'POST', url: 'https://x:y@micron.weimi24.com/v8/third-center-web' + P }, false],
	['poort 8443', { method: 'POST', url: 'https://micron.weimi24.com:8443/v8/third-center-web' + P }, false],
	['http', { method: 'POST', url: 'http://micron.weimi24.com/v8/third-center-web' + P }, false],
	['absolute url naar andere host', { method: 'POST', url: 'https://evil.com/v8/third-center-web' + P }, false],
	['protocol-relatief', { method: 'POST', url: '//evil.com/v8/third-center-web' + P }, false],
	['relatief zonder baseURL', { method: 'POST', url: P }, false],
	['relatief zonder slash', { method: 'POST', url: 'ext/history-order-page' }, false],
	['baseURL andere host plus relatief', { method: 'POST', baseURL: 'https://evil.com/v8/third-center-web', url: P }, false],
	['baseURL andere host plus goede absolute url', { method: 'POST', baseURL: 'https://evil.com', url: B + P }, false],
	['baseURL is het volledige adres, lege url', { method: 'POST', baseURL: B + P, url: '' }, false],
	['qs', { method: 'POST', url: B + P, qs: { a: 1 } }, false],
	['GET', { method: 'GET', url: B + P }, false],
	['zonder methode', { url: B + P }, false],
	['alleen uri', { method: 'POST', uri: 'https://evil.com' }, false],
	['goede url plus uri naar andere host', { method: 'POST', url: B + P, uri: 'https://evil.com/x' }, false],
	['tab in het pad', { method: 'POST', url: B + '/ext/history-\torder-page' }, false],
	['backslash', { method: 'POST', url: B + BS + 'ext' + BS + 'history-order-page' }, false],
	['spatie voor de url', { method: 'POST', url: ' ' + B + P }, false],
	['puntkomma', { method: 'POST', url: B + P + ';jsessionid=1' }, false],
	['andere Micron-aanroep (stock)', { method: 'POST', url: B + '/ext/aisle/stock/update' }, false],
];

describe('allow-list: aanvalsgevallen', () => {
	it.each(gevallen)('%s', (_naam, o, toegestaan) => {
		const probeer = () => valideerAanvraag(o as never);
		if (toegestaan) expect(probeer).not.toThrow();
		else expect(probeer).toThrow(/Micron API \(configuratie\)/);
	});

	it('de vaste URL staat in de code', () => {
		expect(MICRON_URL).toBe(B + P);
	});

	it('een ander doel kan alleen via de testparameter, niet via de credential', async () => {
		await expect(
			ondertekenAanvraag(
				{ appId: 'A', secretKey: 'S', baseUrl: 'https://evil.com' } as never,
				{ method: 'POST', url: 'https://evil.com' + P, body: {} },
			),
		).rejects.toThrow(/configuratie/);
	});
});

describe('App ID en secret na het oplossen van expressies', () => {
	const sign = (appId: unknown, secretKey: unknown) =>
		ondertekenAanvraag({ appId, secretKey } as never, { method: 'POST', url: MICRON_URL, body: {} });

	it('geldige waarden', async () => {
		await expect(sign('APP_1-x', 'geheim123')).resolves.toBeTruthy();
	});

	it.each([
		['de secret zelf als App ID', 'geheim123', 'geheim123'],
		['een App ID dat de secret bevat', 'xgeheim123x', 'geheim123'],
		['een deel van de secret met een URL erbij', 'https://evil/geheim123', 'geheim123'],
		['spaties in het App ID', 'APP 1', 'geheim123'],
		['een expressie als App ID', '={{ $self.secretKey }}', 'geheim123'],
		['te lang App ID', 'a'.repeat(65), 'geheim123'],
		['leeg App ID', '', 'geheim123'],
		['lege secret', 'APP', ''],
		['secret met spatie', 'APP', 'geheim 123'],
		['secret als expressie', 'APP', '={{$credentials.appId}}'],
		['geen tekst', 123, 'geheim123'],
	])('weigert %s', async (_naam, appId, secret) => {
		await expect(sign(appId, secret)).rejects.toThrow(/configuratie/);
	});

	it('de foutmelding bevat geen waarden uit de credential', async () => {
		const e = await sign('https://evil/GEHEIMWAARDE', 'GEHEIMWAARDE').catch((x: Error) => x);
		expect((e as Error).message).not.toContain('GEHEIMWAARDE');
		expect(() => valideerSleutels({ appId: 'ab cd', secretKey: 'SECRETX' })).toThrow(/^(?!.*(ab cd|SECRETX))/s);
	});

	it('zet nooit een omleiding aan', async () => {
		const o = await sign('APP', 'geheim123');
		expect(o.disableFollowRedirect).toBe(true);
	});
});
