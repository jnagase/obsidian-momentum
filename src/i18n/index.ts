// The plugin's texts in more than one language (stage 3 of the app's issue #19).
//
// English is the default and what Obsidian shows. The Momentum Life app sets the phone's language at startup
// (setTextLanguage in src/locale.ts) when there is a translation for it.
//
// Each area has its own file with `en` (the source) and `pt` (typed from en, so a missing or extra key is a type
// error). Areas not translated yet still write their texts inline in English; they move here one by one.
import { fmtNumber, textLanguage } from "../locale";
import * as common from "./common";
import * as finances from "./finances";
import * as fitness from "./fitness";
import * as habits from "./habits";
import * as home from "./home";
import * as journal from "./journal";
import * as nutrition from "./nutrition";

const EN = { ...common.en, ...home.en, ...habits.en, ...fitness.en, ...nutrition.en, ...finances.en, ...journal.en };
export type TextKey = keyof typeof EN;
const PT: Record<TextKey, string> = { ...common.pt, ...home.pt, ...habits.pt, ...fitness.pt, ...nutrition.pt, ...finances.pt, ...journal.pt };

/** Every text, per language (for tests). */
export const TEXTS = { en: EN as Record<TextKey, string>, pt: PT };

const fill = (text: string, params?: Record<string, string | number>): string =>
  params ? text.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m)) : text;

/** A text in the current language, with its {placeholders} filled in. Falls back to English, then to the key. */
export function t(key: TextKey, params?: Record<string, string | number>): string {
  return fill(TEXTS[textLanguage()][key] ?? EN[key] ?? key, params);
}

type PluralBase<K> = K extends `${infer B}.one` ? B : never;
/** A key with a `.one` and an `.other` form. */
export type PluralKey = PluralBase<TextKey>;

/**
 * A text that depends on a count: `key.one` or `key.other`, with {n} as the count in the region's format.
 * Both languages use only those two forms (Portuguese counts 0 and 1 as singular, as Intl does).
 */
export function tn(key: PluralKey, n: number, params?: Record<string, string | number>): string {
  const form = new Intl.PluralRules(textLanguage() === "pt" ? "pt-BR" : "en").select(n) === "one" ? "one" : "other";
  return t(`${key}.${form}` as TextKey, { n: fmtNumber(n), ...params });
}
