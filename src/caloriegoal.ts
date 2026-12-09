/**
 * The nutrition goal over time: a list of periods, each valid from a date until the next one starts.
 *
 * A single calorie target re-judged the whole history whenever it changed: lowering it for a cut turned every day of
 * the previous bulk into "over the goal". Each day is now judged by the goal it had, and the phase sets the rule:
 *  - cut: between 80% and 100% of the goal (eating far less is not a win);
 *  - maintain: between 90% and 110%;
 *  - bulk: 100% or more.
 * A period without a phase is the goal from before phases existed, judged as before (up to the goal).
 *
 * Stored in Config/settings.md as `goal_periods`. The flat targets (calorie_target, protein_target, carbs_target)
 * keep holding today's goal, so the screens that only show today, and older versions of the plugin, read the same
 * numbers.
 */
import { t } from "./i18n";

export type GoalPhase = "cut" | "maintain" | "bulk";

export interface GoalPeriod {
  /** First day the goal is valid, "YYYY-MM-DD". */
  from: string;
  phase?: GoalPhase;
  kcal: number;
  protein: number;
  carbs: number;
}

export interface PhaseInfo {
  id: GoalPhase;
  label: string;
  emoji: string;
  /** Share of the goal that counts as on target: [low, high], high null = no upper limit. */
  band: [number, number | null];
  rule: string;
}

/** One phase; its label and rule are read in the texts' language each time (src/i18n/nutrition.ts). */
const phase = (id: GoalPhase, emoji: string, band: [number, number | null]): PhaseInfo => ({
  id,
  emoji,
  band,
  get label() { return t(`nutrition.phase.${id}`); },
  get rule() { return t(`nutrition.rule.${id}`); },
});

export const PHASES: PhaseInfo[] = [
  phase("cut", "🔻", [0.8, 1]),
  phase("maintain", "⚖️", [0.9, 1.1]),
  phase("bulk", "🔺", [1, null]),
];

/** Before phases: a day met the goal when it stayed at or under it. Colors used 80% to 110%. */
const LEGACY_BAND: [number, number | null] = [0, 1];
const LEGACY_COLOR_BAND: [number, number | null] = [0.8, 1.1];

/** The start of time for the goal that existed before periods: it covers every past day. */
export const SINCE_ALWAYS = "0000-01-01";

export function phaseInfo(phase: GoalPhase | undefined): PhaseInfo | undefined {
  return PHASES.find((p) => p.id === phase);
}

export function isPhase(v: unknown): v is GoalPhase {
  return v === "cut" || v === "maintain" || v === "bulk";
}

interface FlatTargets {
  calorieTarget: number;
  proteinTarget: number;
  carbsTarget: number;
  goalPeriods: GoalPeriod[];
}

/** Periods oldest first, one per start day (the last one written for a day wins). */
export function normalizePeriods(list: GoalPeriod[]): GoalPeriod[] {
  const byDay = new Map<string, GoalPeriod>();
  for (const p of list) if (p && /^\d{4}-\d{2}-\d{2}$/.test(p.from) && p.kcal > 0) byDay.set(p.from, p);
  return Array.from(byDay.values()).sort((a, b) => a.from.localeCompare(b.from));
}

/**
 * The periods to judge days by. A vault that never set one has a single period covering all time with the flat
 * targets and no phase, so nothing in the past changes result.
 */
export function goalPeriods(cfg: FlatTargets): GoalPeriod[] {
  const list = normalizePeriods(cfg.goalPeriods || []);
  if (list.length) return list;
  return [{ from: SINCE_ALWAYS, kcal: cfg.calorieTarget || 2000, protein: cfg.proteinTarget || 0, carbs: cfg.carbsTarget || 0 }];
}

/** The goal valid on `ds`. Days before the first period use the first period. */
export function goalOn(cfg: FlatTargets, ds: string): GoalPeriod {
  const list = goalPeriods(cfg);
  let cur = list[0];
  for (const p of list) if (p.from <= ds) cur = p; else break;
  return cur;
}

/** Whether the person has set a goal in the app (periods saved), not only the old single target. */
export function hasChosenGoal(cfg: FlatTargets): boolean {
  return normalizePeriods(cfg.goalPeriods || []).length > 0;
}
export type DayStatus = "none" | "under" | "on" | "over";

const statusIn = (kcal: number, goal: number, band: [number, number | null]): DayStatus => {
  if (!(kcal > 0)) return "none";
  if (!(goal > 0)) return "on";
  const r = kcal / goal;
  if (r < band[0]) return "under";
  if (band[1] != null && r > band[1]) return "over";
  return "on";
};

/** Where a day's calories fall against its goal, for colors. */
export function dayStatus(goal: GoalPeriod, kcal: number): DayStatus {
  const info = phaseInfo(goal.phase);
  return statusIn(kcal, goal.kcal, info ? info.band : LEGACY_COLOR_BAND);
}

/** Whether a day met its goal (the "Calorie goal" habit). Nothing logged never counts. */
export function calorieGoalMet(goal: GoalPeriod, kcal: number): boolean {
  const info = phaseInfo(goal.phase);
  return statusIn(kcal, goal.kcal, info ? info.band : LEGACY_BAND) === "on";
}

/** Colors for a day's status. */
export const STATUS_COLOR: Record<DayStatus, string> = {
  none: "transparent",
  under: "#f59e0b",
  on: "#16a34a",
  over: "#ef4444",
};

/** Legend for the calendar, for the goal valid today. */
export function statusLegend(goal: GoalPeriod): Array<[string, string]> {
  const info = phaseInfo(goal.phase);
  const [lo, hi] = info ? info.band : LEGACY_COLOR_BAND;
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const out: Array<[string, string]> = [[STATUS_COLOR.under, `<${pct(lo)}`]];
  out.push([STATUS_COLOR.on, hi == null ? `≥${pct(lo)}` : `${pct(lo)}-${pct(hi)}`]);
  if (hi != null) out.push([STATUS_COLOR.over, `>${pct(hi)}`]);
  return out;
}

/** Copies today's goal into the flat targets (what today's screens and older versions read). */
export function syncFlatTargets<T extends FlatTargets>(cfg: T, today: string): T {
  if (!hasChosenGoal(cfg)) return cfg;
  const g = goalOn(cfg, today);
  cfg.calorieTarget = g.kcal;
  cfg.proteinTarget = g.protein;
  cfg.carbsTarget = g.carbs;
  return cfg;
}

export type GoalInput = Omit<GoalPeriod, "from">;

/**
 * A new goal from `from` on: the period running then ends the day before. Days before `from` keep their goal.
 * Periods that started on or after `from` are replaced: the new goal is the one from that day on, so a bulk
 * back-dated to last week is today's goal even if a cut was started this morning.
 * The first goal a person sets keeps the old single target (without a phase) for the days before it, so no past
 * day changes result.
 */
export function startGoal<T extends FlatTargets>(cfg: T, from: string, input: GoalInput, today: string): T {
  const before = goalPeriods(cfg).filter((p) => p.from < from);
  cfg.goalPeriods = normalizePeriods([...before, { from, ...cleanInput(input) }]);
  return syncFlatTargets(cfg, today);
}

/** Fixes the goal valid on `today` in place (a typo), without starting a new period. */
export function correctGoal<T extends FlatTargets>(cfg: T, input: GoalInput, today: string): T {
  const had = normalizePeriods(cfg.goalPeriods || []);
  if (!had.length) return startGoal(cfg, today, input, today);
  const cur = goalOn(cfg, today);
  cfg.goalPeriods = had.map((p) => (p.from === cur.from ? { from: p.from, ...cleanInput(input) } : p));
  return syncFlatTargets(cfg, today);
}

function cleanInput(input: GoalInput): GoalInput {
  const out: GoalInput = {
    kcal: Math.max(0, Math.round(input.kcal || 0)),
    protein: Math.max(0, Math.round(input.protein || 0)),
    carbs: Math.max(0, Math.round(input.carbs || 0)),
  };
  if (isPhase(input.phase)) out.phase = input.phase;
  return out;
}

/** Reads `goal_periods` from the settings frontmatter, dropping anything malformed. */
export function parsePeriods(v: unknown): GoalPeriod[] {
  if (!Array.isArray(v)) return [];
  const out: GoalPeriod[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const n = (x: unknown) => (typeof x === "number" ? x : typeof x === "string" ? parseFloat(x) || 0 : 0);
    const p: GoalPeriod = { from: typeof o.from === "string" ? o.from : "", kcal: n(o.kcal), protein: n(o.protein), carbs: n(o.carbs) };
    if (isPhase(o.phase)) p.phase = o.phase;
    out.push(p);
  }
  return normalizePeriods(out);
}

/** Average daily energy burned over the last `days` days with data (Health import), or 0. */
export function averageBurn(days: Record<string, { caloriesKcal?: number }>, today: string, span = 14): number {
  const base = new Date(today + "T00:00:00");
  const vals: number[] = [];
  for (let i = 1; i <= span; i++) {
    const d = new Date(base);
    d.setDate(d.getDate() - i);
    const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const v = days[ds]?.caloriesKcal;
    if (v && v > 0) vals.push(v);
  }
  return vals.length >= 3 ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
}
