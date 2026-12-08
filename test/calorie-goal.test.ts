import { describe, it, expect, beforeEach } from "vitest";
import { parse as parseYaml } from "yaml";
import { TFile } from "obsidian";
import { PADataStore, setDataRoot } from "../src/data";
import { defaultConfig } from "../src/types";
import {
  SINCE_ALWAYS, averageBurn, calorieGoalMet, correctGoal, dayStatus, goalOn, goalPeriods, hasChosenGoal, parsePeriods,
  startGoal, statusLegend,
} from "../src/caloriegoal";

// =====================================================================================
// The calorie goal over time. One target re-judged the whole history when it changed: lowering it for a cut
// turned every day of the past bulk into "over the goal" and reset the Calorie goal streak. Each day is now
// judged by the goal it had, and the phase sets the rule (cut 80-100%, maintenance 90-110%, bulk 100% or more).
// =====================================================================================

const TODAY = "2026-12-08";

describe("a vault from before phases", () => {
  it("has one goal for all time, with no phase, judged as before (up to the goal)", () => {
    const cfg = { ...defaultConfig(), calorieTarget: 2200 };
    expect(hasChosenGoal(cfg)).toBe(false);
    expect(goalPeriods(cfg)).toEqual([{ from: SINCE_ALWAYS, kcal: 2200, protein: 120, carbs: 200 }]);
    const g = goalOn(cfg, "2020-01-01");
    expect(calorieGoalMet(g, 1200)).toBe(true);
    expect(calorieGoalMet(g, 2200)).toBe(true);
    expect(calorieGoalMet(g, 2201)).toBe(false);
    expect(calorieGoalMet(g, 0)).toBe(false);
    // The calendar keeps its old colors: 80-110%.
    expect(dayStatus(g, 1700)).toBe("under");
    expect(dayStatus(g, 2400)).toBe("on");
    expect(dayStatus(g, 2500)).toBe("over");
  });
});

describe("phases", () => {
  const at = (phase: "cut" | "maintain" | "bulk") => ({ from: TODAY, phase, kcal: 2000, protein: 150, carbs: 200 });

  it("cutting: 80% to 100% of the goal; eating far less is not a win", () => {
    expect(calorieGoalMet(at("cut"), 1500)).toBe(false);
    expect(calorieGoalMet(at("cut"), 1600)).toBe(true);
    expect(calorieGoalMet(at("cut"), 2000)).toBe(true);
    expect(calorieGoalMet(at("cut"), 2050)).toBe(false);
  });

  it("maintenance: 90% to 110%", () => {
    expect(calorieGoalMet(at("maintain"), 1790)).toBe(false);
    expect(calorieGoalMet(at("maintain"), 1800)).toBe(true);
    expect(calorieGoalMet(at("maintain"), 2200)).toBe(true);
    expect(calorieGoalMet(at("maintain"), 2210)).toBe(false);
  });

  it("bulking: 100% or more; staying under is not a win", () => {
    expect(calorieGoalMet(at("bulk"), 1900)).toBe(false);
    expect(calorieGoalMet(at("bulk"), 2000)).toBe(true);
    expect(calorieGoalMet(at("bulk"), 3500)).toBe(true);
    expect(dayStatus(at("bulk"), 3500)).toBe("on");
  });

  it("the calendar legend follows the phase", () => {
    expect(statusLegend(at("cut")).map(([, l]) => l)).toEqual(["<80%", "80%-100%", ">100%"]);
    expect(statusLegend(at("bulk")).map(([, l]) => l)).toEqual(["<100%", "≥100%"]);
  });
});

describe("a new goal never rewrites the past", () => {
  it("the first goal keeps the old target for the days before it", () => {
    const cfg = startGoal({ ...defaultConfig(), calorieTarget: 2000 }, TODAY, { phase: "cut", kcal: 1600, protein: 150, carbs: 150 }, TODAY);
    expect(hasChosenGoal(cfg)).toBe(true);
    expect(goalOn(cfg, "2026-12-07")).toEqual({ from: SINCE_ALWAYS, kcal: 2000, protein: 120, carbs: 200 });
    expect(goalOn(cfg, TODAY)).toMatchObject({ phase: "cut", kcal: 1600 });
    // A 1,900 kcal day last week still met the old goal; today it is over the cut.
    expect(calorieGoalMet(goalOn(cfg, "2026-12-01"), 1900)).toBe(true);
    expect(calorieGoalMet(goalOn(cfg, TODAY), 1900)).toBe(false);
    // Today's goal is copied into the single targets (today's screens, older versions).
    expect([cfg.calorieTarget, cfg.proteinTarget, cfg.carbsTarget]).toEqual([1600, 150, 150]);
  });

  it("bulk then cut: each day is judged by its own phase", () => {
    let cfg = startGoal(defaultConfig(), "2026-09-01", { phase: "bulk", kcal: 2800, protein: 160, carbs: 350 }, "2026-09-01");
    cfg = startGoal(cfg, "2026-11-15", { phase: "cut", kcal: 1800, protein: 170, carbs: 150 }, TODAY);
    expect(calorieGoalMet(goalOn(cfg, "2026-10-10"), 2900)).toBe(true);
    expect(calorieGoalMet(goalOn(cfg, "2026-11-20"), 2900)).toBe(false);
    expect(calorieGoalMet(goalOn(cfg, "2026-11-20"), 1700)).toBe(true);
    expect(cfg.calorieTarget).toBe(1800);
  });

  it("a second goal on the same day replaces the first one", () => {
    let cfg = startGoal(defaultConfig(), TODAY, { phase: "cut", kcal: 1600, protein: 0, carbs: 0 }, TODAY);
    cfg = startGoal(cfg, TODAY, { phase: "maintain", kcal: 2100, protein: 0, carbs: 0 }, TODAY);
    expect(goalPeriods(cfg).filter((p) => p.from === TODAY)).toHaveLength(1);
    expect(goalOn(cfg, TODAY)).toMatchObject({ phase: "maintain", kcal: 2100 });
  });

  it("a goal that starts later leaves today alone", () => {
    const cfg = startGoal({ ...defaultConfig(), calorieTarget: 2000 }, "2026-12-15", { phase: "bulk", kcal: 2700, protein: 0, carbs: 0 }, TODAY);
    expect(cfg.calorieTarget).toBe(2000);
    expect(goalOn(cfg, "2026-12-16").kcal).toBe(2700);
  });

  it("fixing a typo changes the current goal without adding a period", () => {
    let cfg = startGoal(defaultConfig(), "2026-12-01", { phase: "cut", kcal: 16000, protein: 150, carbs: 150 }, TODAY);
    const before = goalPeriods(cfg).length;
    cfg = correctGoal(cfg, { phase: "cut", kcal: 1600, protein: 150, carbs: 150 }, TODAY);
    expect(goalPeriods(cfg)).toHaveLength(before);
    expect(goalOn(cfg, "2026-12-01").kcal).toBe(1600);
    expect(cfg.calorieTarget).toBe(1600);
  });
});

describe("goal_periods in the settings note", () => {
  it("drops malformed entries and sorts by start", () => {
    expect(parsePeriods([
      { from: "2026-12-01", phase: "cut", kcal: "1600", protein: 150, carbs: 150 },
      { from: "nope", kcal: 1 },
      { from: "2026-10-01", phase: "weird", kcal: 2500 },
      { from: "2026-11-01", kcal: 0 },
      "x",
    ])).toEqual([
      { from: "2026-10-01", kcal: 2500, protein: 0, carbs: 0 },
      { from: "2026-12-01", phase: "cut", kcal: 1600, protein: 150, carbs: 150 },
    ]);
    expect(parsePeriods(undefined)).toEqual([]);
  });

  const ROOT = "Momentum Life";
  function fakeApp(files: Map<string, string>) {
    const file = (p: string): TFile => Object.assign(new TFile(), { path: p, name: p.split("/").pop(), basename: "settings", extension: "md" });
    return {
      vault: {
        getAbstractFileByPath: (p: string) => (files.has(p) ? file(p) : null),
        read: async (f: TFile) => files.get(f.path) ?? "",
        cachedRead: async (f: TFile) => files.get(f.path) ?? "",
        create: async (p: string, c: string) => { files.set(p, c); return file(p); },
        modify: async (f: TFile, c: string) => { files.set(f.path, c); },
        process: async (f: TFile, fn: (s: string) => string) => { const n = fn(files.get(f.path) ?? ""); files.set(f.path, n); return n; },
        createFolder: async () => undefined,
        getMarkdownFiles: () => [...files.keys()].map(file),
      },
      fileManager: { trashFile: async () => undefined },
      metadataCache: {
        on: () => undefined,
        offref: () => undefined,
        getFileCache: (f: TFile) => {
          const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(files.get(f.path) ?? "");
          return m ? { frontmatter: parseYaml(m[1]) as Record<string, unknown> } : null;
        },
      },
    } as unknown as ConstructorParameters<typeof PADataStore>[0];
  }

  let files: Map<string, string>;
  let store: PADataStore;
  beforeEach(() => {
    setDataRoot(ROOT);
    files = new Map();
    store = new PADataStore(fakeApp(files));
  });

  it("is not written until a goal is set, so untouched vaults keep the same note", async () => {
    await store.saveConfig(await store.loadConfig());
    const raw = files.get(`${ROOT}/Config/settings.md`) ?? "";
    expect(raw).not.toContain("goal_periods");
    expect(raw).not.toContain("goal_prompt_dismissed");
  });

  it("round-trips the periods, the flat targets and \"Not now\"", async () => {
    const today = new Date();
    const ds = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const cfg = startGoal(await store.loadConfig(), ds, { phase: "bulk", kcal: 2800, protein: 160, carbs: 350 }, ds);
    cfg.goalPromptDismissed = true;
    await store.saveConfig(cfg);
    const raw = files.get(`${ROOT}/Config/settings.md`) ?? "";
    expect(raw).toContain("calorie_target: 2800");
    const back = await store.loadConfig();
    expect(goalPeriods(back)).toHaveLength(2);
    expect(goalOn(back, ds)).toMatchObject({ phase: "bulk", kcal: 2800 });
    expect(back.calorieTarget).toBe(2800);
    expect(back.goalPromptDismissed).toBe(true);
  });
});

describe("average burn (Health) shown as a reference", () => {
  it("averages the last 14 days with data, and needs at least 3 of them", () => {
    expect(averageBurn({ "2026-12-07": { caloriesKcal: 2500 }, "2026-12-06": { caloriesKcal: 2300 } }, TODAY)).toBe(0);
    expect(averageBurn({
      "2026-12-08": { caloriesKcal: 9999 }, // today is not over yet
      "2026-12-07": { caloriesKcal: 2500 }, "2026-12-06": { caloriesKcal: 2300 }, "2026-12-05": { caloriesKcal: 2400 },
      "2026-11-01": { caloriesKcal: 9999 }, // too old
    }, TODAY)).toBe(2400);
  });
});

// =====================================================================================
// Found testing on iOS (momentum-life-app#74).
// =====================================================================================

describe("a new goal back-dated before the current one", () => {
  it("becomes today's goal: periods from its start day on are replaced", () => {
    // A cut started this morning, then a bulk entered as "new goal from 3 days ago".
    let cfg = startGoal({ ...defaultConfig(), calorieTarget: 2000 }, TODAY, { phase: "cut", kcal: 1600, protein: 150, carbs: 140 }, TODAY);
    cfg = startGoal(cfg, "2026-12-05", { phase: "bulk", kcal: 2800, protein: 150, carbs: 140 }, TODAY);
    expect(goalOn(cfg, TODAY)).toMatchObject({ phase: "bulk", kcal: 2800 });
    expect(goalOn(cfg, "2026-12-04")).toMatchObject({ from: SINCE_ALWAYS, kcal: 2000 });
    expect(goalPeriods(cfg).map((p) => p.from)).toEqual([SINCE_ALWAYS, "2026-12-05"]);
    expect(cfg.calorieTarget).toBe(2800);
  });

  it("keeps earlier periods untouched", () => {
    let cfg = startGoal(defaultConfig(), "2026-09-01", { phase: "bulk", kcal: 2800, protein: 0, carbs: 0 }, "2026-09-01");
    cfg = startGoal(cfg, "2026-11-15", { phase: "cut", kcal: 1800, protein: 0, carbs: 0 }, TODAY);
    cfg = startGoal(cfg, "2026-12-01", { phase: "maintain", kcal: 2200, protein: 0, carbs: 0 }, TODAY);
    expect(goalPeriods(cfg).map((p) => [p.from, p.phase])).toEqual([
      [SINCE_ALWAYS, undefined], ["2026-09-01", "bulk"], ["2026-11-15", "cut"], ["2026-12-01", "maintain"],
    ]);
  });
});
