import type { INode } from 'n8n-workflow';
import {
	dateText,
	dateTimeText,
	dayNumber,
	fromZone,
	inZone,
	isoWithOffset,
	parseCivil,
	plusDays,
} from './time';
import { NodeOperationError, sleep } from 'n8n-workflow';
import { CONFIG_ERROR } from '../../credentials/MicronApi.credentials';

export const LOCAL_ZONE = 'Europe/Amsterdam';
export const API_TIME_ZONE = 'Asia/Shanghai';
export const FORMAT = 'yyyy-MM-dd HH:mm:ss';
export const MAX_DAYS = 62;

export interface Day {
	/** Local (Europe/Amsterdam) date yyyy-MM-dd */
	day: string;
	/** tradeStartTimeS, Asia/Shanghai */
	start: string;
	/** tradeStartTimeE, Asia/Shanghai */
	end: string;
}

/**
 * The date picker gives ISO text, sometimes with an offset (e.g. 2026-10-25T00:00:00.000+02:00 or ...Z). With an
 * offset the moment is converted to the local calendar day; without an offset the date already is the local day.
 */
function datePart(s: string): string {
	const m = /(Z|[+-]\d{2}:?\d{2})$/.exec(s.trim());
	if (!m || !/T/.test(s)) return s;
	const t = Date.parse(s);
	return Number.isNaN(t) ? s : dateText(inZone(t, LOCAL_ZONE));
}

/** All local days from `startDate` to and including `endDate`, each converted to Asia/Shanghai. */
export function makeDays(node: INode, startDate: string, endDate: string): Day[] {
	// Start and end date come from the n8n date picker: only the date counts, as a local calendar day.
	const a = parseCivil(datePart(startDate));
	const b = parseCivil(datePart(endDate));
	if (!a || !b) throw new NodeOperationError(node, 'Start Date and End Date must be valid dates.');
	const count = dayNumber(b) - dayNumber(a) + 1;
	if (count < 1) throw new NodeOperationError(node, 'End Date is before Start Date.');
	if (count > MAX_DAYS) {
		throw new NodeOperationError(node, `The period is ${count} days; the maximum is ${MAX_DAYS}.`);
	}
	const days: Day[] = [];
	for (let i = 0; i < count; i++) {
		const d = plusDays(a, i);
		const s = fromZone({ ...d, hour: 0, minute: 0, second: 0 }, LOCAL_ZONE);
		const e = fromZone({ ...d, hour: 23, minute: 59, second: 59 }, LOCAL_ZONE);
		days.push({
			day: dateText(d),
			start: dateTimeText(inZone(s, API_TIME_ZONE)),
			end: dateTimeText(inZone(e, API_TIME_ZONE)),
		});
	}
	return days;
}

export type Sender = (body: Record<string, unknown>) => Promise<unknown>;

export interface SenderOptions {
	pauseMs?: number;
	attempts?: number;
	wait?: (ms: number) => Promise<void>;
	pageSize?: number;
	maxPages?: number;
}

const RETRY = new Set([429, 500, 502, 503, 504]);

function statusOf(e: unknown): number | undefined {
	const x = e as { httpCode?: unknown; statusCode?: unknown; response?: { status?: unknown } };
	const n = Number(x?.httpCode ?? x?.statusCode ?? x?.response?.status);
	return Number.isFinite(n) ? n : undefined;
}

const num = (x: unknown): number | null =>
	x === null || x === undefined || x === '' ? null : Number.isFinite(Number(x)) ? Number(x) : null;

/** Unpack a response: text or object, envelope {code,msg,data} or bare. */
export function unpack(node: INode, response: unknown): unknown {
	let body = response;
	if (typeof body === 'string') {
		try {
			body = JSON.parse(body);
		} catch {
			throw new NodeOperationError(node, 'Micron: the response is not JSON.');
		}
	}
	if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
		const b = body as { code?: unknown; msg?: unknown; data?: unknown };
		if (b.code !== undefined && b.code !== 200 && b.code !== '200') {
			// only the number: Micron's text can echo values from our headers
			const code = Number(b.code);
			throw new NodeOperationError(node, `Micron API: code ${Number.isFinite(code) ? code : 'unknown'}`);
		}
		return b.data !== undefined ? b.data : body;
	}
	return body;
}

/** One request with a pause and retries on network errors, 429 and 5xx (3 attempts, increasing wait). */
export function makeSender(node: INode, request: Sender, o: SenderOptions = {}): Sender {
	const wait = o.wait ?? sleep;
	const attempts = Math.max(1, o.attempts ?? 3);
	const pause = o.pauseMs ?? 250;
	let previous = 0;
	return async (body) => {
		for (let attempt = 1; ; attempt++) {
			const rest = previous + pause - Date.now();
			if (rest > 0) await wait(rest);
			let r: unknown;
			try {
				r = await request(body);
				previous = Date.now();
			} catch (e) {
				previous = Date.now();
				// Configuration and allow-list errors: never retry. The text is ours and contains no values.
				const message = e instanceof Error ? e.message : '';
				if (message.startsWith(CONFIG_ERROR)) throw new NodeOperationError(node, message);
				const status = statusOf(e);
				// Only network errors, 429 and 5xx are retried; a redirect (3xx) or any other 4xx is not.
				const retryable = status === undefined || RETRY.has(status);
				if (retryable && attempt < attempts) {
					await wait(1000 * 2 ** (attempt - 1));
					continue;
				}
				// No cause and no response data: they contain the request headers (APP_ID, SIGN) and Micron's text.
				throw new NodeOperationError(
					node,
					status === undefined ? 'Micron API: unreachable' : `Micron API: HTTP ${status}`,
				);
			}
			return unpack(node, r);
		}
	};
}

export type Order = Record<string, unknown> & { detailList?: Array<Record<string, unknown>> };

/** All pages of one day. Stops on pages, total or an empty list. */
export async function fetchDay(node: INode, send: Sender, day: Day, o: SenderOptions = {}): Promise<Order[]> {
	const pageSize = o.pageSize ?? 100;
	const max = o.maxPages ?? 1000;
	const out: Order[] = [];
	for (let page = 1; ; page++) {
		if (page > max) throw new NodeOperationError(node, `Micron: more than ${max} pages for ${day.day}.`);
		const d = (await send({
			current: page,
			size: pageSize,
			payStatus: 4,
			tradeStartTimeS: day.start,
			tradeStartTimeE: day.end,
		})) as { records?: unknown; total?: unknown; pages?: unknown; size?: unknown } | undefined;
		const p = d ?? {};
		if (!Array.isArray(p.records)) throw new NodeOperationError(node, 'Micron: the response has no records.');
		out.push(...(p.records as Order[]));
		if (!p.records.length) break;
		const pages = num(p.pages);
		const total = num(p.total);
		const actual = num(p.size) ?? pageSize;
		if (pages !== null && pages >= 0) {
			if (page >= pages) break;
			continue;
		}
		if (total !== null && actual > 0) {
			if (page * actual >= total) break;
		}
	}
	return out;
}

export interface OrderLine {
	order_id: string;
	device_code: string;
	device_name: string;
	sale_date: string;
	sale_time: string;
	goods_id: string;
	goods_name: string;
	quantity: number;
	/** in euros (the API gives cents) */
	paid_amount: number;
	refunded: boolean;
}

const text = (x: unknown): string => (x === null || x === undefined ? '' : String(x));
const isOne = (x: unknown): boolean => Number(x) === 1 || x === true;

/** Time from the API (Asia/Shanghai) to local time: date and ISO time. */
function toLocal(s: unknown): { day: string; iso: string } | null {
	const b = parseCivil(text(s));
	if (!b) return null;
	const ms = fromZone(b, API_TIME_ZONE);
	return { day: dateText(inZone(ms, LOCAL_ZONE)), iso: isoWithOffset(ms, LOCAL_ZONE) };
}

export function orderToLines(order: Order): OrderLine[] {
	const time = toLocal(order.tradeStartTime);
	const lines = Array.isArray(order.detailList) ? order.detailList : [];
	return lines.map((r) => {
		const lineRefund = r.isRefund;
		const refunded =
			lineRefund !== undefined && lineRefund !== null ? isOne(lineRefund) : isOne(order.isRefund);
		const device = text(r.deviceCode ?? order.deviceCode);
		return {
			order_id: text(order.tradeNoIn),
			device_code: device,
			device_name: text(order.deviceName ?? r.deviceName ?? device),
			sale_date: time ? time.day : '',
			sale_time: time ? time.iso : '',
			goods_id: text(r.goodsId),
			goods_name: text(r.goodsName),
			quantity: Number(r.goodsAmount ?? 0),
			paid_amount: Math.round(Number(r.payAmount ?? 0)) / 100,
			refunded,
		};
	});
}
