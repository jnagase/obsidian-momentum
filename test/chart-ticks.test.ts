import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { dayTick, monthTick } from "../src/util";
import { setDeviceLocale } from "../src/locale";

// Chart axes: a day and a month, numeric, in the device region's order, on every chart (Home and the others).
describe("chart axis labels", () => {
  it("formats a day as dd/mm and a month as mm/yy in Brazil", () => {
    setDeviceLocale("pt-BR");
    expect(dayTick("2026-12-05")).toBe("05/12");
    expect(dayTick("2026-01-31")).toBe("31/01");
    expect(monthTick("2026-12")).toBe("12/26");
    expect(monthTick("2027-01-15")).toBe("01/27");
  });

  it("follows the region: mm/dd in the US, dd.mm. in Germany", () => {
    setDeviceLocale("en-US");
    expect(dayTick("2026-12-05")).toBe("12/05");
    expect(monthTick("2026-12")).toBe("12/26");
    setDeviceLocale("de-DE");
    expect(dayTick("2026-12-05")).toBe("05.12.");
    setDeviceLocale("pt-BR");
  });

  it("no chart labels its points with a bare slice of the date", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
      });
    const bad: string[] = [];
    for (const f of files(join(__dirname, "..", "src"))) {
      readFileSync(f, "utf8").split(/\r?\n/).forEach((line, i) => {
        if (/label:\s*\w+(\.date)?\.slice\(|labels\.push\(\w+\.slice\(|labels = \w+\.map\(\(\w+\) => \w+(\.date)?\.slice\(/.test(line)) bad.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
