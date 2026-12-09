import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";

// cockpit.ts pulls in ui.ts, which extends Obsidian UI classes the shared stub does not define.
vi.mock("obsidian", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const blank = class {};
  return { SuggestModal: blank, Menu: blank, Setting: blank, FuzzySuggestModal: blank, AbstractInputSuggest: blank, ...real };
});
const { waterSteps, hydrationTodayText, hydrationBarColor } = await import("../src/modules/cockpit");
const { PADataStore } = await import("../src/data");
const { setDeviceLocale } = await import("../src/locale");

// =====================================================================================
// Home: water has its own Hydration card, and a wrong tap on +250ml / +500ml can be taken back there.
// It used to share the Calories card with only two "add" buttons, so a mistake could not be undone.
// =====================================================================================

describe("Hydration card water buttons", () => {
  it("only adds while nothing is logged today", () => {
    expect(waterSteps(0).map((s) => s.label)).toEqual(["+250ml", "+500ml"]);
  });

  it("offers -250ml and -500ml once water is logged", () => {
    expect(waterSteps(0.75).map((s) => [s.label, s.liters])).toEqual([
      ["+250ml", 0.25], ["+500ml", 0.5], ["−250ml", -0.25], ["−500ml", -0.5],
    ]);
  });

  it("keeps -500ml available with only 250ml logged: it takes the day to 0", async () => {
    expect(waterSteps(0.25).map((s) => s.label)).toContain("−500ml");
    // The real PADataStore.addWater over a water.md holding 250ml for the day.
    const fm: Record<string, unknown> = { log: { "2026-12-07": 0.25 } };
    const fake = { fileAt: () => ({}), patchFrontmatter: async (_f: unknown, fn: (fm: Record<string, unknown>) => void) => fn(fm) };
    await PADataStore.prototype.addWater.call(fake as never, "2026-12-07", -0.5);
    expect((fm.log as Record<string, number>)["2026-12-07"]).toBe(0);
  });

  it("names what was drunk and the goal under the chart", () => {
    setDeviceLocale("en-US");
    expect(hydrationTodayText(0.25, 2.5)).toBe("Today: 0.25 L of 2.50 L goal");
    expect(hydrationTodayText(0, 3)).toBe("Today: 0.00 L of 3.00 L goal");
    // In the phone region's number format (src/locale.ts).
    setDeviceLocale("pt-BR");
    expect(hydrationTodayText(0.25, 2.5)).toBe("Today: 0,25 L of 2,50 L goal");
    setDeviceLocale("en-US");
  });

  it("paints a day's bar blue below the goal and green at or above it", () => {
    expect(hydrationBarColor(2.25, 2.5)).toBe("#3b82f6");
    expect(hydrationBarColor(2.5, 2.5)).toBe("#16a34a");
    expect(hydrationBarColor(3, 2.5)).toBe("#16a34a");
    // Sums of 0.25 steps can land a hair under the goal in floating point; that still reached it.
    expect(hydrationBarColor(2.5 - 1e-12, 2.5)).toBe("#16a34a");
  });

  it("gives water a card of its own next to Calories", () => {
    const src = readFileSync("src/modules/cockpit.ts", "utf8");
    expect(src).toContain('tr("home.calories")');
    expect(src).toContain('tr("home.hydration")');
    const texts = readFileSync("src/i18n/home.ts", "utf8");
    expect(texts).toContain('"home.calories": "🥗 Calories (7d)"');
    expect(texts).toContain('"home.hydration": "💧 Hydration (7d)"');
  });
});
