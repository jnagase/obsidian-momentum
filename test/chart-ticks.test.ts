import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { dayTick, monthTick } from "../src/util";

// Chart axes: a day is "dd/mm", a month is "mm/yy", on every chart (Home and the other screens).
describe("chart axis labels", () => {
  it("formats a day as dd/mm and a month as mm/yy", () => {
    expect(dayTick("2026-12-05")).toBe("05/12");
    expect(dayTick("2026-01-31")).toBe("31/01");
    expect(monthTick("2026-12")).toBe("12/26");
    expect(monthTick("2027-01-15")).toBe("01/27");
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
