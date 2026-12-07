// Time zone arithmetic with Intl only (no runtime dependencies: community packages may not have them).

export interface Civil {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
}

const cache = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
	let f = cache.get(zone);
	if (!f) {
		f = new Intl.DateTimeFormat('en-GB', {
			timeZone: zone,
			hourCycle: 'h23',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
		});
		cache.set(zone, f);
	}
	return f;
}

/** Wall-clock time in `zone` at moment `ms` (UTC milliseconds). */
export function inZone(ms: number, zone: string): Civil {
	const p: Record<string, number> = {};
	for (const d of formatter(zone).formatToParts(new Date(ms))) {
		if (d.type !== 'literal') p[d.type] = Number(d.value);
	}
	return {
		year: p.year,
		month: p.month,
		day: p.day,
		hour: p.hour,
		minute: p.minute,
		second: p.second,
	};
}

const asUtc = (b: Civil): number =>
	Date.UTC(b.year, b.month - 1, b.day, b.hour, b.minute, b.second);

/** The UTC moment at which the wall clock in `zone` shows `b`. */
export function fromZone(b: Civil, zone: string): number {
	const guess = asUtc(b);
	let ms = guess - (asUtc(inZone(guess, zone)) - guess);
	// second round for times close to a daylight saving change
	ms = guess - (asUtc(inZone(ms, zone)) - ms);
	return ms;
}

const two = (n: number): string => String(n).padStart(2, '0');

export const dateText = (b: Civil): string => `${b.year}-${two(b.month)}-${two(b.day)}`;

export const dateTimeText = (b: Civil): string =>
	`${dateText(b)} ${two(b.hour)}:${two(b.minute)}:${two(b.second)}`;

/** ISO 8601 with offset, for example 2026-10-25T02:30:00+01:00. */
export function isoWithOffset(ms: number, zone: string): string {
	const b = inZone(ms, zone);
	const min = Math.round((asUtc(b) - ms) / 60000);
	const sign = min < 0 ? '-' : '+';
	const a = Math.abs(min);
	return `${dateText(b)}T${two(b.hour)}:${two(b.minute)}:${two(b.second)}${sign}${two(Math.floor(a / 60))}:${two(a % 60)}`;
}

/** Reads "yyyy-MM-dd HH:mm:ss" or ISO text; returns the wall-clock parts (no time zone conversion). */
export function parseCivil(s: string): Civil | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s.trim());
	if (!m) return null;
	const b = {
		year: Number(m[1]),
		month: Number(m[2]),
		day: Number(m[3]),
		hour: Number(m[4] ?? 0),
		minute: Number(m[5] ?? 0),
		second: Number(m[6] ?? 0),
	};
	const t = new Date(asUtc(b));
	if (t.getUTCFullYear() !== b.year || t.getUTCMonth() !== b.month - 1 || t.getUTCDate() !== b.day) {
		return null;
	}
	return b;
}

export const dayNumber = (b: Civil): number => Math.floor(Date.UTC(b.year, b.month - 1, b.day) / 86400000);

export function plusDays(b: Civil, n: number): Civil {
	const t = new Date(Date.UTC(b.year, b.month - 1, b.day + n));
	return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate(), hour: 0, minute: 0, second: 0 };
}
