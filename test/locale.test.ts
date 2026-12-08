import { describe, it, expect, afterEach } from "vitest";
import {
  setDeviceLocale, deviceLocale, formatLocale, textLocale, fmtMoney, fmtNumber, dayTick, monthTick,
  numericDate, numericDateTime, wordsDate,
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

  it("ignores an empty or invalid tag", () => {
    setDeviceLocale("pt-BR");
    setDeviceLocale("");
    setDeviceLocale("not a locale!!");
    setDeviceLocale(undefined);
    expect(deviceLocale()).toBe("pt-BR");
  });
});
