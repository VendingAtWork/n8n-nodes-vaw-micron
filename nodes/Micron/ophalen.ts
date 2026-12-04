import type { INode, JsonObject } from 'n8n-workflow';
import {
	dagNummer,
	datumTekst,
	datumTijdTekst,
	inZone,
	isoMetOffset,
	leesBurgerlijk,
	plusDagen,
	vanZone,
} from './tijd';
import { NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';

export const NL = 'Europe/Amsterdam';
export const API_TIJDZONE = 'Asia/Shanghai';
export const FORMAAT = 'yyyy-MM-dd HH:mm:ss';
export const MAX_DAGEN = 62;
export const PAD = '/ext/history-order-page';

export interface Dag {
	/** NL-datum yyyy-MM-dd */
	dag: string;
	/** tradeStartTimeS, Asia/Shanghai */
	van: string;
	/** tradeStartTimeE, Asia/Shanghai */
	tot: string;
}

/**
 * De datumkiezer geeft ISO-tekst, soms met offset (bijv. 2026-10-25T00:00:00.000+02:00 of ...Z). Bij een offset
 * rekenen we het moment om naar de NL-kalenderdag; zonder offset is de datum al de NL-dag.
 */
function datumDeel(s: string): string {
	const m = /(Z|[+-]\d{2}:?\d{2})$/.exec(s.trim());
	if (!m || !/T/.test(s)) return s;
	const t = Date.parse(s);
	return Number.isNaN(t) ? s : datumTekst(inZone(t, NL));
}

/** Alle NL-dagen van `van` tot en met `tot`, elk omgerekend naar Asia/Shanghai. */
export function maakDagen(node: INode, van: string, tot: string): Dag[] {
	// Van/Tot komen van de n8n-datumkiezer: alleen de datum telt, als NL-kalenderdag.
	const a = leesBurgerlijk(datumDeel(van));
	const b = leesBurgerlijk(datumDeel(tot));
	if (!a || !b) throw new NodeOperationError(node, 'Van en Tot moeten geldige datums zijn.');
	const aantal = dagNummer(b) - dagNummer(a) + 1;
	if (aantal < 1) throw new NodeOperationError(node, 'Tot ligt vóór Van.');
	if (aantal > MAX_DAGEN) {
		throw new NodeOperationError(node, `De periode is ${aantal} dagen; het maximum is ${MAX_DAGEN}.`);
	}
	const dagen: Dag[] = [];
	for (let i = 0; i < aantal; i++) {
		const d = plusDagen(a, i);
		const s = vanZone({ ...d, uur: 0, minuut: 0, seconde: 0 }, NL);
		const e = vanZone({ ...d, uur: 23, minuut: 59, seconde: 59 }, NL);
		dagen.push({
			dag: datumTekst(d),
			van: datumTijdTekst(inZone(s, API_TIJDZONE)),
			tot: datumTijdTekst(inZone(e, API_TIJDZONE)),
		});
	}
	return dagen;
}

export type Aanvraag = (body: Record<string, unknown>) => Promise<unknown>;

export interface Opties {
	pauzeMs?: number;
	pogingen?: number;
	wacht?: (ms: number) => Promise<void>;
	grootte?: number;
	maxBladzijden?: number;
}

const OPNIEUW = new Set([429, 500, 502, 503, 504]);

function statusVan(e: unknown): number | undefined {
	const x = e as { httpCode?: unknown; statusCode?: unknown; response?: { status?: unknown } };
	const n = Number(x?.httpCode ?? x?.statusCode ?? x?.response?.status);
	return Number.isFinite(n) ? n : undefined;
}

const getal = (x: unknown): number | null =>
	x === null || x === undefined || x === '' ? null : Number.isFinite(Number(x)) ? Number(x) : null;

/** Antwoord uitpakken: tekst of object, envelope {code,msg,data} of kaal. */
export function uitpakken(node: INode, antwoord: unknown): unknown {
	let body = antwoord;
	if (typeof body === 'string') {
		try {
			body = JSON.parse(body);
		} catch {
			throw new NodeOperationError(node, 'Micron: het antwoord is geen JSON.');
		}
	}
	if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
		const b = body as { code?: unknown; msg?: unknown; data?: unknown };
		if (b.code !== undefined && b.code !== 200 && b.code !== '200') {
			throw new NodeOperationError(
				node,
				`Micron: code ${String(b.code).slice(0, 50)}${typeof b.msg === 'string' && b.msg ? ` (${b.msg.slice(0, 200)})` : ''}`,
			);
		}
		return b.data !== undefined ? b.data : body;
	}
	return body;
}

/** Eén aanvraag met pauze en herhalen bij netwerkfout, 429 en 5xx (3 pogingen, oplopende wachttijd). */
export function maakVerzender(node: INode, aanvraag: Aanvraag, o: Opties = {}): Aanvraag {
	const wacht = o.wacht ?? sleep;
	const pogingen = Math.max(1, o.pogingen ?? 3);
	const pauze = o.pauzeMs ?? 250;
	let vorige = 0;
	return async (body) => {
		for (let poging = 1; ; poging++) {
			const rust = vorige + pauze - Date.now();
			if (rust > 0) await wacht(rust);
			try {
				const r = await aanvraag(body);
				vorige = Date.now();
				return uitpakken(node, r);
			} catch (e) {
				vorige = Date.now();
				const status = statusVan(e);
				const eigen = e instanceof NodeOperationError;
				const herhaalbaar = !eigen && (status === undefined || OPNIEUW.has(status));
				if (herhaalbaar && poging < pogingen) {
					await wacht(1000 * 2 ** (poging - 1));
					continue;
				}
				if (eigen) throw new NodeOperationError(node, e as Error);
				throw new NodeApiError(node, e as JsonObject, {
					message: `Micron-API: ${status ? `HTTP ${status}` : 'niet bereikbaar'}`,
				});
			}
		}
	};
}

export type Bon = Record<string, unknown> & { detailList?: Array<Record<string, unknown>> };

/** Alle bladzijden van één dag. Stopt op pages, total of een lege lijst. */
export async function haalDag(node: INode, verzend: Aanvraag, dag: Dag, o: Opties = {}): Promise<Bon[]> {
	const grootte = o.grootte ?? 100;
	const max = o.maxBladzijden ?? 1000;
	const uit: Bon[] = [];
	for (let blad = 1; ; blad++) {
		if (blad > max) throw new NodeOperationError(node, `Micron: meer dan ${max} bladzijden voor ${dag.dag}.`);
		const d = (await verzend({
			current: blad,
			size: grootte,
			payStatus: 4,
			tradeStartTimeS: dag.van,
			tradeStartTimeE: dag.tot,
		})) as { records?: unknown; total?: unknown; pages?: unknown; size?: unknown } | undefined;
		const p = d ?? {};
		if (!Array.isArray(p.records)) throw new NodeOperationError(node, 'Micron: het antwoord heeft geen records.');
		uit.push(...(p.records as Bon[]));
		if (!p.records.length) break;
		const paginas = getal(p.pages);
		const totaal = getal(p.total);
		const echt = getal(p.size) ?? grootte;
		if (paginas !== null && paginas >= 0) {
			if (blad >= paginas) break;
			continue;
		}
		if (totaal !== null && echt > 0) {
			if (blad * echt >= totaal) break;
		}
	}
	return uit;
}

export interface Bonregel {
	bon_id: string;
	machine_id: string;
	machine_naam: string;
	verkoopdag: string;
	verkooptijd: string;
	product_code: string;
	productnaam: string;
	aantal: number;
	/** in euro (de API geeft centen) */
	betaald_bedrag: number;
	terugbetaald: boolean;
}

const tekst = (x: unknown): string => (x === null || x === undefined ? '' : String(x));
const isEen = (x: unknown): boolean => Number(x) === 1 || x === true;

/** Tijd uit de API (Asia/Shanghai) naar NL: dag en ISO-tijd. */
function naarNl(s: unknown): { dag: string; iso: string } | null {
	const b = leesBurgerlijk(tekst(s));
	if (!b) return null;
	const ms = vanZone(b, API_TIJDZONE);
	return { dag: datumTekst(inZone(ms, NL)), iso: isoMetOffset(ms, NL) };
}

export function bonNaarRegels(bon: Bon): Bonregel[] {
	const tijd = naarNl(bon.tradeStartTime);
	const regels = Array.isArray(bon.detailList) ? bon.detailList : [];
	return regels.map((r) => {
		const regelRefund = r.isRefund;
		const terug =
			regelRefund !== undefined && regelRefund !== null ? isEen(regelRefund) : isEen(bon.isRefund);
		const machine = tekst(r.deviceCode ?? bon.deviceCode);
		return {
			bon_id: tekst(bon.tradeNoIn),
			machine_id: machine,
			machine_naam: tekst(bon.deviceName ?? r.deviceName ?? machine),
			verkoopdag: tijd ? tijd.dag : '',
			verkooptijd: tijd ? tijd.iso : '',
			product_code: tekst(r.goodsId),
			productnaam: tekst(r.goodsName),
			aantal: Number(r.goodsAmount ?? 0),
			betaald_bedrag: Math.round(Number(r.payAmount ?? 0)) / 100,
			terugbetaald: terug,
		};
	});
}
