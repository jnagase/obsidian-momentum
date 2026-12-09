import { describe, it, expect, vi, afterEach } from "vitest";
import { setDeviceLocale } from "../src/locale";

// nutrition.ts pulls in ui.ts, which extends Obsidian UI classes the shared stub does not define.
vi.mock("obsidian", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const blank = class {};
  return { SuggestModal: blank, Menu: blank, Setting: blank, FuzzySuggestModal: blank, AbstractInputSuggest: blank, ...real };
});
const { waterStat } = await import("../src/modules/nutrition");

// The water stat on Nutrition rounded 250 ml to "0,3L" of "2,5L" while the Home Hydration card and the reminders
// say "0,25 L of 2,50 L" (found testing on iOS, momentum-life-app#73).
describe("Nutrition water stat", () => {
  afterEach(() => setDeviceLocale("en-US"));

  it("uses two decimals in the region's format", () => {
    setDeviceLocale("pt-BR");
    expect(waterStat(0.25, 2.5)).toEqual({ label: "💧 WATER /2,50L", value: "0,25L" });
    setDeviceLocale("en-US");
    expect(waterStat(0.75, 3)).toEqual({ label: "💧 WATER /3.00L", value: "0.75L" });
    expect(waterStat(0, 2.5).value).toBe("0.00L");
  });
});
