/**
 * Reminders: what is still left to do, worked out ahead of time so a phone can schedule local notifications.
 *
 * Only what is missing is reminded, so the reminders don't turn into noise that gets muted:
 *  - water: at a few check times, only when behind the day's goal at that hour;
 *  - meals: once, when nothing was logged by a time;
 *  - habits: at the time set on each "do" habit, only when it is not marked yet;
 *  - an evening summary: one notification with what is left (habits, water, calories), none when nothing is.
 *
 * A phone can't run this when the notification fires (the app is closed), so the app works out the next two days
 * now and again every time something changes or the app opens. The text is what was true when it was scheduled.
 *
 * Pure: no Obsidian, no Capacitor. The mobile app schedules the result; nothing here sends anything.
 */

import type { GoalPeriod } from "./caloriegoal";
import { fmtDecimal, fmtNumber } from "./locale";
import { ymd } from "./util";

export interface ReminderPrefs {
  water: boolean;
  meals: boolean;
  habits: boolean;
  summary: boolean;
  /** "HH:MM": the meal reminder fires when nothing was logged by then. */
  mealBy: string;
  /** "HH:MM": the evening summary. */
  summaryAt: string;
  /** "HH:MM" to "HH:MM": nothing fires in between (may cross midnight). */
  quietFrom: string;
  quietTo: string;
}

export const DEFAULT_REMINDER_PREFS: ReminderPrefs = {
  water: true,
  meals: true,
  habits: true,
  summary: true,
  mealBy: "14:00",
  summaryAt: "21:00",
  quietFrom: "22:00",
  quietTo: "08:00",
};

/** Water check times and the share of the day's goal expected by each. */
export const WATER_CHECKS: Array<{ at: string; share: number }> = [
  { at: "11:00", share: 0.3 },
  { at: "14:00", share: 0.55 },
  { at: "17:00", share: 0.8 },
];

export type ReminderKind = "water" | "meal" | "habit" | "summary";

export interface Reminder {
  /** Stable for the same reminder on the same day, so rescheduling replaces instead of duplicating. */
  key: string;
  kind: ReminderKind;
  at: Date;
  title: string;
  body: string;
  /** The page a tap opens. */
  page: string;
}

export interface ReminderHabit {
  id: string;
  name: string;
  emoji: string;
  habitType: string;
  log: Record<string, boolean>;
  remindAt?: string;
}

export interface ReminderInput {
  habits: ReminderHabit[];
  /** Liters per day. */
  water: Record<string, number>;
  waterTarget: number;
  /** Calories logged per day. */
  calories: Record<string, number>;
  /** The calorie goal of a day (src/caloriegoal.ts goalOn), or null when there is none to report. */
  calorieGoal?: (ds: string) => GoalPeriod | null;
}

/** "HH:MM" → minutes after midnight, or null when malformed. */
export function clockMinutes(hhmm: string | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/** Whether a time of day falls in the quiet hours. */
export function isQuiet(minutes: number, prefs: Pick<ReminderPrefs, "quietFrom" | "quietTo">): boolean {
  const from = clockMinutes(prefs.quietFrom), to = clockMinutes(prefs.quietTo);
  if (from == null || to == null || from === to) return false;
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}

const at = (day: Date, minutes: number): Date => {
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  d.setMinutes(minutes);
  return d;
};

/** Liters, in the region's format with two decimals like the Home Hydration card: "0,75 L", never rounded to "0,8 L". */
const liters = (n: number): string => `${fmtDecimal(Math.round(n * 100) / 100, 2)} L`;

/**
 * The reminders still due from `now` until the end of tomorrow. Days after today count as nothing done yet: the app
 * works them out again when it opens or something changes, which keeps them right.
 */
export function planReminders(input: ReminderInput, prefs: ReminderPrefs, now: Date, days = 2): Reminder[] {
  const out: Reminder[] = [];
  const add = (r: Reminder): void => {
    if (r.at.getTime() <= now.getTime()) return;
    if (isQuiet(r.at.getHours() * 60 + r.at.getMinutes(), prefs)) return;
    out.push(r);
  };
  for (let i = 0; i < days; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const ds = ymd(day);
    const water = input.water[ds] || 0;
    const kcal = input.calories[ds] || 0;
    const target = input.waterTarget > 0 ? input.waterTarget : 0;

    if (prefs.water && target) {
      for (const c of WATER_CHECKS) {
        const m = clockMinutes(c.at)!;
        if (water >= target * c.share) continue;
        add({
          key: `water:${ds}:${c.at}`, kind: "water", at: at(day, m), page: "nutrition",
          title: "💧 Time for some water",
          body: `You're at ${liters(water)} of ${liters(target)} today.`,
        });
      }
    }

    const mealBy = clockMinutes(prefs.mealBy);
    if (prefs.meals && mealBy != null && kcal <= 0) {
      add({
        key: `meal:${ds}`, kind: "meal", at: at(day, mealBy), page: "nutrition",
        title: "🥗 Nothing logged yet today",
        body: "Log what you ate so far in Nutrition.",
      });
    }

    const doHabits = input.habits.filter((h) => h.habitType !== "quit");
    if (prefs.habits) {
      for (const h of doHabits) {
        const m = clockMinutes(h.remindAt);
        if (m == null || h.log[ds]) continue;
        add({
          key: `habit:${h.id}:${ds}`, kind: "habit", at: at(day, m), page: "habit-tracker",
          title: `${h.emoji || "⭐"} ${h.name}`,
          body: "Not marked yet today.",
        });
      }
    }

    const summaryAt = clockMinutes(prefs.summaryAt);
    if (prefs.summary && summaryAt != null) {
      const left = doHabits.filter((h) => !h.log[ds]).map((h) => h.name);
      const parts: string[] = [];
      if (left.length) parts.push(`Left: ${left.slice(0, 4).join(", ")}${left.length > 4 ? ` and ${left.length - 4} more` : ""}.`);
      if (target && water < target) parts.push(`💧 ${liters(water)} of ${liters(target)}.`);
      const goal = input.calorieGoal?.(ds);
      if (goal && goal.kcal > 0 && kcal > 0) parts.push(`🥗 ${fmtNumber(Math.round(kcal))} of ${fmtNumber(goal.kcal)} kcal.`);
      const total = doHabits.length;
      if (left.length || (target && water < target)) {
        add({
          key: `summary:${ds}`, kind: "summary", at: at(day, summaryAt), page: "habit-tracker",
          title: total ? `🌙 ${total - left.length} of ${total} habits done today` : "🌙 Your day",
          body: parts.join(" "),
        });
      }
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** A positive 31-bit number for a reminder key: the notification id, the same every time it is rescheduled. */
export function reminderId(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 1) || 1;
}
