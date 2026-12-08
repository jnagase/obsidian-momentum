import { describe, it, expect, vi } from "vitest";

// habit-tracker.ts pulls in ui.ts, which extends Obsidian UI classes the shared stub does not define.
vi.mock("obsidian", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const blank = class {};
  return { SuggestModal: blank, Menu: blank, Setting: blank, FuzzySuggestModal: blank, AbstractInputSuggest: blank, ...real };
});
const { sparseDayLabels } = await import("../src/modules/habit-tracker");

// The habit charts label a month's days on one axis. "30/12" and "31/12" were both labelled and ran into each
// other (found testing on iOS, momentum-life-app#74).
const month = (y: number, m: number, days: number): string[] =>
  Array.from({ length: days }, (_, i) => `${y}-${String(m).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`);
const shown = (dates: string[]): string[] => sparseDayLabels(dates, (ds) => ds.slice(8, 10)).filter(Boolean);

describe("habit chart day labels", () => {
  it("labels the 1st, every 5th day and the last, without crowding the last", () => {
    expect(shown(month(2026, 12, 31))).toEqual(["01", "05", "10", "15", "20", "25", "31"]);
    expect(shown(month(2026, 11, 30))).toEqual(["01", "05", "10", "15", "20", "25", "30"]);
    expect(shown(month(2026, 2, 28))).toEqual(["01", "05", "10", "15", "20", "25", "28"]);
  });

  it("works on a month in progress", () => {
    expect(shown(month(2026, 12, 8))).toEqual(["01", "05", "08"]);
    expect(shown(month(2026, 12, 6))).toEqual(["01", "06"]);
  });
});
