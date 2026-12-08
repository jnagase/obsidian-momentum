import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";

// cockpit.ts pulls in ui.ts, which extends Obsidian UI classes the shared stub does not define.
vi.mock("obsidian", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const blank = class {};
  return { SuggestModal: blank, Menu: blank, Setting: blank, FuzzySuggestModal: blank, AbstractInputSuggest: blank, ...real };
});
const { waterSteps } = await import("../src/modules/cockpit");

// =====================================================================================
// Home: water has its own Hydration card, and a wrong tap on +250ml / +500ml can be taken back there.
// It used to share the Calories card with only two "add" buttons, so a mistake could not be undone.
// =====================================================================================

describe("Hydration card water buttons", () => {
  it("only adds while nothing is logged today", () => {
    expect(waterSteps(0).map((s) => s.label)).toEqual(["+250ml", "+500ml"]);
  });

  it("offers -250ml and -500ml once water is logged", () => {
    const steps = waterSteps(0.75);
    expect(steps.map((s) => [s.label, s.liters, s.disabled])).toEqual([
      ["+250ml", 0.25, false], ["+500ml", 0.5, false], ["−250ml", -0.25, false], ["−500ml", -0.5, false],
    ]);
  });

  it("disables a take-back larger than today's total instead of hiding it", () => {
    const steps = waterSteps(0.25);
    expect(steps.find((s) => s.liters === -0.25)?.disabled).toBe(false);
    expect(steps.find((s) => s.liters === -0.5)?.disabled).toBe(true);
  });

  it("gives water a card of its own next to Calories", () => {
    const src = readFileSync("src/modules/cockpit.ts", "utf8");
    expect(src).toContain('"🥗 Calories (7d)"');
    expect(src).toContain('"💧 Hydration (7d)"');
  });
});
