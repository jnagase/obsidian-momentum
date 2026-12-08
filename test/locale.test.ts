import { describe, it, expect, afterEach } from "vitest";
import {
  setDeviceLocale, deviceLocale, formatLocale, textLocale, fmtMoney, fmtNumber, dayTick, monthTick,
  numericDate, numericDateTime, wordsDate, fmtDecimal, fmtUpTo,
} from "../src/locale";

// Regional formats follow the device's region; words inside dates follow the texts' language (English today).
afterEach(() => setDeviceLocale("en-US"));

const dec7 = new Date(2026, 11, 7, 21, 57);

describe("device locale", () => {
  it("phone in Portuguese, region Brazil", () => {
    setDeviceLocale("pt-BR");
    expect(deviceLocale()).toBe("pt-BR");
    expect(formatLocale()).toBe("pt-BR");
    expect(fmtMoney("R$", 1234.5)).toBe("R$1.234,50");
    expect(fmtNumber(12345)).toBe("12.345");
    expect(dayTick("2026-12-07")).toBe("07/12");
    expect(monthTick("2026-12")).toBe("12/26");
    expect(numericDate(dec7)).toBe("07/12/2026");
    expect(numericDateTime(dec7)).toBe("07/12/2026, 21:57");
    // Words stay English (the texts are English), but the clock is the region's 24 h.
    expect(wordsDate(dec7, { month: "long" })).toBe("December");
    expect(wordsDate(dec7, { weekday: "long", day: "numeric", month: "short" })).toBe("Monday, Dec 7");
    expect(wordsDate(dec7, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })).toBe("Dec 7, 21:57");
  });

  it("phone in English, region Brazil: Brazilian formats, English words", () => {
    setDeviceLocale("en-BR");
    // Intl has no en-BR data (it would format like the US), so the region's own language formats the numbers.
    expect(formatLocale()).toBe("pt-BR");
    expect(fmtMoney("R$", 1234.5)).toBe("R$1.234,50");
    expect(dayTick("2026-12-07")).toBe("07/12");
    expect(textLocale()).toBe("en-US");
    expect(wordsDate(dec7, { month: "long", year: "numeric" })).toBe("December 2026");
  });

  it("phone in the US", () => {
    setDeviceLocale("en-US");
    expect(fmtMoney("$", 1234.5)).toBe("$1,234.50");
    expect(dayTick("2026-12-07")).toBe("12/07");
    expect(numericDateTime(dec7)).toBe("12/7/26, 9:57 PM");
    expect(wordsDate(dec7, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })).toBe("Dec 7, 9:57 PM");
  });

  it("phone in the UK: English words in the British order", () => {
    setDeviceLocale("en-GB");
    expect(textLocale()).toBe("en-GB");
    expect(dayTick("2026-12-07")).toBe("07/12");
    expect(wordsDate(dec7, { weekday: "long", day: "numeric", month: "short" })).toBe("Monday 7 Dec");
  });

  it("phone in Portugal and in Germany", () => {
    setDeviceLocale("pt-PT");
    expect(fmtMoney("€", 1234.5)).toMatch(/^€1\s?234,50$/);
    setDeviceLocale("de-DE");
    expect(fmtMoney("€", 1234.5)).toBe("€1.234,50");
    expect(wordsDate(dec7, { month: "long" })).toBe("December");
  });

  it("formats every number on screen in the region's format: thousands and the decimal mark", () => {
    setDeviceLocale("pt-BR");
    expect(fmtNumber(2000)).toBe("2.000");
    expect(fmtDecimal(2.5, 1)).toBe("2,5");
    expect(fmtDecimal(0, 1)).toBe("0,0");
    expect(fmtUpTo(1.1, 1)).toBe("1,1");
    expect(fmtUpTo(75, 1)).toBe("75");
    expect(fmtUpTo(2.25, 2)).toBe("2,25");
    expect(fmtNumber(-1234)).toBe("-1.234");
    setDeviceLocale("en-US");
    expect(fmtNumber(2000)).toBe("2,000");
    expect(fmtDecimal(2.5, 1)).toBe("2.5");
    expect(fmtUpTo(75.25, 1)).toBe("75.3");
  });

  it("ignores an empty or invalid tag", () => {
    setDeviceLocale("pt-BR");
    setDeviceLocale("");
    setDeviceLocale("not a locale!!");
    setDeviceLocale(undefined);
    expect(deviceLocale()).toBe("pt-BR");
  });
});

describe("numbers on screen go through src/locale.ts", () => {
  // toFixed() always writes "2.5", whatever the region. Allowed only where the text is not shown to a person:
  // notes (data.ts, readablenotes.ts keep one format on every device) and SVG coordinates in charts.ts.
  it("no toFixed() in screen code", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { basename, join } = await import("node:path");
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
      });
    const allowed = new Set(["data.ts", "readablenotes.ts"]);
    const bad: string[] = [];
    for (const f of files(join(__dirname, "..", "src"))) {
      if (allowed.has(basename(f))) continue;
      readFileSync(f, "utf8").split(/\r?\n/).forEach((line, i) => {
        if (!line.includes(".toFixed(")) return;
        if (f.endsWith("charts.ts") && /toFixed\(1\)\}?,|,\$\{[^}]*toFixed\(1\)\}/.test(line)) return; // SVG points
        bad.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
