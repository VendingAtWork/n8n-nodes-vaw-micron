// Tijdzone-rekenwerk met alleen Intl (geen runtime-afhankelijkheden: die staan community-pakketten niet toe).

export interface Burgerlijk {
	jaar: number;
	maand: number;
	dag: number;
	uur: number;
	minuut: number;
	seconde: number;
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

/** Wandklok-tijd in `zone` op het moment `ms` (UTC-milliseconden). */
export function inZone(ms: number, zone: string): Burgerlijk {
	const p: Record<string, number> = {};
	for (const d of formatter(zone).formatToParts(new Date(ms))) {
		if (d.type !== 'literal') p[d.type] = Number(d.value);
	}
	return {
		jaar: p.year,
		maand: p.month,
		dag: p.day,
		uur: p.hour,
		minuut: p.minute,
		seconde: p.second,
	};
}

const alsUtc = (b: Burgerlijk): number =>
	Date.UTC(b.jaar, b.maand - 1, b.dag, b.uur, b.minuut, b.seconde);

/** Het UTC-moment waarop de wandklok in `zone` `b` aangeeft. */
export function vanZone(b: Burgerlijk, zone: string): number {
	const gok = alsUtc(b);
	let ms = gok - (alsUtc(inZone(gok, zone)) - gok);
	// tweede ronde voor tijden vlak bij een zomer/wintertijd-wissel
	ms = gok - (alsUtc(inZone(ms, zone)) - ms);
	return ms;
}

const twee = (n: number): string => String(n).padStart(2, '0');

export const datumTekst = (b: Burgerlijk): string => `${b.jaar}-${twee(b.maand)}-${twee(b.dag)}`;

export const datumTijdTekst = (b: Burgerlijk): string =>
	`${datumTekst(b)} ${twee(b.uur)}:${twee(b.minuut)}:${twee(b.seconde)}`;

/** ISO 8601 met offset, bijvoorbeeld 2026-10-25T02:30:00+01:00. */
export function isoMetOffset(ms: number, zone: string): string {
	const b = inZone(ms, zone);
	const min = Math.round((alsUtc(b) - ms) / 60000);
	const teken = min < 0 ? '-' : '+';
	const a = Math.abs(min);
	return `${datumTekst(b)}T${twee(b.uur)}:${twee(b.minuut)}:${twee(b.seconde)}${teken}${twee(Math.floor(a / 60))}:${twee(a % 60)}`;
}

/** Leest 'yyyy-MM-dd HH:mm:ss' of ISO-tekst; geeft de wandklok-delen (zonder tijdzone-omrekening). */
export function leesBurgerlijk(s: string): Burgerlijk | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s.trim());
	if (!m) return null;
	const b = {
		jaar: Number(m[1]),
		maand: Number(m[2]),
		dag: Number(m[3]),
		uur: Number(m[4] ?? 0),
		minuut: Number(m[5] ?? 0),
		seconde: Number(m[6] ?? 0),
	};
	const t = new Date(alsUtc(b));
	if (t.getUTCFullYear() !== b.jaar || t.getUTCMonth() !== b.maand - 1 || t.getUTCDate() !== b.dag) {
		return null;
	}
	return b;
}

export const dagNummer = (b: Burgerlijk): number => Math.floor(Date.UTC(b.jaar, b.maand - 1, b.dag) / 86400000);

export function plusDagen(b: Burgerlijk, n: number): Burgerlijk {
	const t = new Date(Date.UTC(b.jaar, b.maand - 1, b.dag + n));
	return { jaar: t.getUTCFullYear(), maand: t.getUTCMonth() + 1, dag: t.getUTCDate(), uur: 0, minuut: 0, seconde: 0 };
}
