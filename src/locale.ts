/**
 * The device's language and region, and the formats that follow them.
 *
 * Two things are kept apart:
 *  - REGIONAL FORMAT (numbers, money, numeric dates, 12/24 h): always the device's region. A phone in Brazil shows
 *    "05/12" and "1.234,56"; one in the US shows "12/05" and "1,234.56".
 *  - WORDS inside dates (month and weekday names): the language of the texts around them (setTextLanguage), never
 *    "dez." inside an English sentence. English by default: Obsidian stays in English, the mobile app sets the
 *    phone's language when there is a translation for it (src/i18n).
 *
 * In Obsidian the device locale is the system's (navigator.language). The mobile app sets it at startup from the
 * operating system (Capacitor Device), because the iOS WebView reports the app's language, not the phone's.
 */

const FALLBACK = "en-US";
/** The languages the texts are written in, and the locale their dates use when the region has no variant. */
const WORD_FALLBACK = { en: "en-US", pt: "pt-BR" } as const;
export type TextLanguage = keyof typeof WORD_FALLBACK;
let textLang: TextLanguage = "en";

function canonical(tag: string | null | undefined): string | null {
  if (!tag) return null;
  try {
    return Intl.getCanonicalLocales(tag)[0] ?? null;
  } catch {
    return null;
  }
}

function detect(): string {
  try {
    return canonical(typeof navigator !== "undefined" ? navigator.language : null) ?? FALLBACK;
  } catch {
    return FALLBACK;
  }
}

let device = detect();
let cache: { format: string; text: string; hourCycle: string | undefined } | null = null;

/** Sets the device's language and region (BCP 47, "pt-BR"). Invalid or empty tags are ignored. */
export function setDeviceLocale(tag: string | null | undefined): void {
  const c = canonical(tag);
  if (!c) return;
  device = c;
  cache = null;
}

/** Sets the language of the texts (src/i18n), which month and weekday names follow. */
export function setTextLanguage(lang: TextLanguage): void {
  textLang = lang in WORD_FALLBACK ? lang : "en";
  cache = null;
}

/** The language the texts are in now ("en" unless the host set another). */
export function textLanguage(): TextLanguage {
  return textLang;
}

/** The device's language and region, as set or detected ("pt-BR"). */
export function deviceLocale(): string {
  return device;
}

const regionOf = (tag: string): string | undefined => {
  try {
    return new Intl.Locale(tag).maximize().region;
  } catch {
    return undefined;
  }
};

const hasRegion = (tag: string): boolean => {
  try {
    return !!new Intl.Locale(tag).region;
  } catch {
    return false;
  }
};

function compute(): { format: string; text: string; hourCycle: string | undefined } {
  if (cache) return cache;
  // Regional formats. When Intl has no data for the exact language + region (English with region Brazil, "en-BR",
  // resolves to plain "en", which formats like the US), use the region's own language ("pt-BR"): that is how the
  // phone formats numbers and dates in its region settings.
  let format = device;
  if (hasRegion(device)) {
    const resolved = new Intl.NumberFormat(device).resolvedOptions().locale;
    if (!hasRegion(resolved)) {
      const region = regionOf(device)!;
      try {
        const lang = new Intl.Locale(`und-${region}`).maximize().language;
        format = canonical(`${lang}-${region}`) ?? device;
      } catch { /* keep the device tag */ }
    }
  }
  // Words: the text language, in the region's variant when Intl has one ("en-GB": "Monday 7 Dec", "pt-PT").
  const region = regionOf(device);
  const candidate = region ? canonical(`${textLang}-${region}`) : null;
  const text = candidate && hasRegion(new Intl.DateTimeFormat(candidate).resolvedOptions().locale) ? candidate : WORD_FALLBACK[textLang];
  const hourCycle = new Intl.DateTimeFormat(format, { hour: "numeric" }).resolvedOptions().hourCycle;
  cache = { format, text, hourCycle };
  return cache;
}

/** Locale for numbers, money and numeric dates: the device's region ("pt-BR"). */
export function formatLocale(): string {
  return compute().format;
}

/** Locale for dates written with words (month and weekday names): the texts' language ("en-US", "en-GB"). */
export function textLocale(): string {
  return compute().text;
}

const parseYmd = (date: string): Date => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};

/** A number in the region's format: 1234.5 → "1.234,5" (pt-BR), "1,234.5" (en-US). */
export function fmtNumber(n: number, opts?: Intl.NumberFormatOptions): string {
  return n.toLocaleString(formatLocale(), opts);
}

/** A number with exactly `digits` decimals, in the region's format: (2.5, 1) → "2,5" (pt-BR), "2.5" (en-US). */
export function fmtDecimal(n: number, digits: number): string {
  return fmtNumber(n, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** A number with at most `digits` decimals and no trailing zeros: (2.25, 1) → "2,3"; (2, 1) → "2". */
export function fmtUpTo(n: number, digits: number): string {
  return fmtNumber(n, { maximumFractionDigits: digits });
}

/** Money with the person's currency symbol and two decimals, in the region's format: "R$1.234,56". */
export function fmtMoney(currency: string, n: number): string {
  return `${currency}${fmtNumber(Math.round(n * 100) / 100, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A chart's axis label for one day, numeric, in the region's order: "05/12" (pt-BR), "12/05" (en-US). */
export function dayTick(date: string): string {
  return new Intl.DateTimeFormat(formatLocale(), { day: "2-digit", month: "2-digit" }).format(parseYmd(date));
}

/** A chart's axis label for one month ("2026-12" or a date in it), numeric: "12/26". */
export function monthTick(month: string): string {
  return new Intl.DateTimeFormat(formatLocale(), { month: "2-digit", year: "2-digit" }).format(parseYmd(month.slice(0, 7) + "-01"));
}

/** A date, numeric, in the region's format: "05/12/2026" (pt-BR), "12/5/2026" (en-US). */
export function numericDate(date: Date | number | string): string {
  return new Date(date).toLocaleDateString(formatLocale());
}

/** A date and time, numeric, in the region's format and clock: "05/12/2026, 21:57" (pt-BR). */
export function numericDateTime(date: Date | number | string): string {
  return new Date(date).toLocaleString(formatLocale(), { dateStyle: "short", timeStyle: "short" });
}

/** A time of day ("20:00") in the region's clock: "20:00" (pt-BR), "8:00 PM" (en-US). */
export function clockText(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return hhmm;
  return wordsDate(new Date(2000, 0, 1, Number(m[1]), Number(m[2])), { hour: "numeric", minute: "2-digit" });
}

/**
 * A date written with words, in the texts' language, with the region's clock when it shows the time:
 * { month: "long" } → "December"; with hour/minute, 24 h on a phone in Brazil ("Dec 7, 2026, 21:57").
 */
export function wordsDate(date: Date | number | string, opts: Intl.DateTimeFormatOptions): string {
  const o: Intl.DateTimeFormatOptions = { ...opts };
  if ((o.hour || o.timeStyle) && !o.hour12 && !o.hourCycle) {
    const hc = compute().hourCycle;
    if (hc === "h11" || hc === "h12" || hc === "h23" || hc === "h24") o.hourCycle = hc;
  }
  return new Date(date).toLocaleString(textLocale(), o);
}
