import type { INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

/** One aisle from GET /ext/device-info (cabinets → layers → aisles). */
export interface ApiAisle {
	code?: unknown;
	showName?: unknown;
	goodsId?: unknown;
	goodsName?: unknown;
	goodsCustomCode?: unknown;
	maxStock?: unknown;
	currStock?: unknown;
	measurement?: unknown;
}

export interface ApiDevice {
	deviceCode?: unknown;
	deviceName?: unknown;
	cabinets?: Array<{ layers?: Array<{ aisles?: ApiAisle[] }> }>;
}

/** Output per aisle. Capacity and stock are the state at the moment of the request (Micron keeps no history). */
export interface Aisle {
	device_code: string;
	device_name: string;
	cabinet: number;
	aisle_code: string;
	aisle_name: string;
	goods_id: string;
	goods_custom_code: string;
	goods_name: string;
	capacity: number | null;
	stock: number | null;
	unit: string;
	empty: boolean;
}

const text = (x: unknown): string => (x === null || x === undefined ? '' : String(x).trim());
const num = (x: unknown): number | null =>
	x === null || x === undefined || x === '' ? null : Number.isFinite(Number(x)) ? Number(x) : null;

/** measurement: 1 = by weight (gram), anything else = per piece. */
const unitOf = (x: unknown): string => (Number(x) === 1 ? 'gram' : 'piece');

/** Device codes from the field: empty = all, otherwise numbers separated by commas (spaces allowed). */
export function parseDeviceCodes(node: INode, input: unknown): string {
	const t = text(input);
	if (t === '') return '';
	const parts = t.split(',').map((d) => d.trim()).filter((d) => d !== '');
	if (!parts.length || parts.some((d) => !/^[0-9]{1,20}$/.test(d))) {
		throw new NodeOperationError(node, 'Device Codes: only device codes separated by commas (or empty for all).');
	}
	if (parts.length > 200) throw new NodeOperationError(node, 'Device Codes: at most 200 codes.');
	return [...new Set(parts)].join(',');
}

/** The device-info response (after unpacking) as one row per aisle, sorted by device, cabinet and aisle. */
export function devicesToAisles(node: INode, data: unknown): Aisle[] {
	if (!Array.isArray(data)) throw new NodeOperationError(node, 'Micron: device-info did not return a list of devices.');
	const out: Aisle[] = [];
	for (const a of data as ApiDevice[]) {
		if (a === null || typeof a !== 'object') continue;
		const device = text(a.deviceCode);
		const cabinets = Array.isArray(a.cabinets) ? a.cabinets : [];
		cabinets.forEach((k, ki) => {
			const layers = k && Array.isArray(k.layers) ? k.layers : [];
			for (const l of layers) {
				const aisles = l && Array.isArray(l.aisles) ? l.aisles : [];
				for (const v of aisles) {
					if (v === null || typeof v !== 'object') continue;
					const goods = text(v.goodsId);
					out.push({
						device_code: device,
						device_name: text(a.deviceName) || device,
						cabinet: ki + 1,
						aisle_code: text(v.code),
						aisle_name: text(v.showName) || text(v.code),
						goods_id: goods,
						goods_custom_code: text(v.goodsCustomCode),
						goods_name: text(v.goodsName),
						capacity: num(v.maxStock),
						stock: num(v.currStock),
						unit: unitOf(v.measurement),
						empty: goods === '',
					});
				}
			}
		});
	}
	return out.sort((x, y) =>
		x.device_code !== y.device_code
			? x.device_code.localeCompare(y.device_code)
			: x.cabinet !== y.cabinet
				? x.cabinet - y.cabinet
				: x.aisle_code.localeCompare(y.aisle_code),
	);
}
