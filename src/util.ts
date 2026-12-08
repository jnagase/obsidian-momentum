/** Local-timezone date helpers (match the web app's todayLocal/_htFmt). */

export function ymd(d: Date): string {
  return (
    d.getFullYear() +
    "-" +
    String(d.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getDate()).padStart(2, "0")
  );
}

/**
 * Locale for dates shown in the UI. The UI is English-only, so its dates are too: the device's locale would put
 * "dezembro" or "seg., 7 de dez." inside English text on a phone set to Portuguese. If the UI is ever translated,
 * switch this together with the text.
 */
export const UI_LOCALE = "en-US";

/** A chart's axis label for one day: "2026-12-05" → "05/12" (dd/mm). Every chart by day uses it. */
export const dayTick = (date: string): string => `${date.slice(8, 10)}/${date.slice(5, 7)}`;

/** A chart's axis label for one month: "2026-12" (or a date in it) → "12/26" (mm/yy). Every chart by month uses it. */
export const monthTick = (month: string): string => `${month.slice(5, 7)}/${month.slice(2, 4)}`;

export function todayLocal(): string {
  return ymd(new Date());
}

/** Days between two YYYY-MM-DD strings (b - a), floored at 0. */
export function daysBetween(aStr: string, bStr: string): number {
  const a = new Date(aStr + "T00:00:00");
  const b = new Date(bStr + "T00:00:00");
  const diff = Math.round((b.getTime() - a.getTime()) / 86400000);
  return diff >= 0 ? diff : 0;
}
