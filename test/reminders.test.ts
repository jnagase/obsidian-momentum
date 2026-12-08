import { describe, it, expect, afterEach } from "vitest";
import { DEFAULT_REMINDER_PREFS, clockMinutes, isQuiet, planReminders, reminderId, type ReminderInput } from "../src/reminders";
import { clockText, setDeviceLocale } from "../src/locale";

// =====================================================================================
// Reminders (planned here, scheduled by the mobile app as local notifications). Only what is still missing is
// reminded: water when behind the goal, a meal when nothing was logged, a habit when it isn't marked, and one
// evening summary of what is left. Nothing in the quiet hours.
// =====================================================================================

afterEach(() => setDeviceLocale("en-US"));

const TODAY = "2026-12-08";
const at = (hhmm: string, ds = TODAY): Date => { const [y, m, d] = ds.split("-").map(Number); const [h, mi] = hhmm.split(":").map(Number); return new Date(y, m - 1, d, h, mi); };
const base = (over: Partial<ReminderInput> = {}): ReminderInput => ({ habits: [], water: {}, waterTarget: 2.5, calories: {}, ...over });
const keys = (rs: Array<{ key: string }>): string[] => rs.map((r) => r.key);

describe("water", () => {
  it("reminds at the check times only while behind the goal", () => {
    const rs = planReminders(base({ water: { [TODAY]: 1.0 } }), { ...DEFAULT_REMINDER_PREFS, meals: false, summary: false }, at("08:30"), 1);
    // 1.0 L of 2.5: past 30% (0.75) at 11h, behind 55% (1.375) at 14h and 80% (2.0) at 17h.
    expect(keys(rs)).toEqual([`water:${TODAY}:14:00`, `water:${TODAY}:17:00`]);
    expect(rs[0].body).toBe("You're at 1.00 L of 2.50 L today.");
    expect(rs[0].page).toBe("nutrition");
  });

  it("says nothing once the goal is met, and nothing for times already past", () => {
    const prefs = { ...DEFAULT_REMINDER_PREFS, meals: false, summary: false };
    expect(planReminders(base({ water: { [TODAY]: 2.5 } }), prefs, at("08:00"), 1)).toEqual([]);
    expect(keys(planReminders(base(), prefs, at("15:00"), 1))).toEqual([`water:${TODAY}:17:00`]);
  });

  it("writes liters in the region's format", () => {
    setDeviceLocale("pt-BR");
    const [r] = planReminders(base({ water: { [TODAY]: 0.5 } }), { ...DEFAULT_REMINDER_PREFS, meals: false, summary: false }, at("08:00"), 1);
    expect(r.body).toBe("You're at 0,50 L of 2,50 L today.");
  });

  it("keeps two decimals like the Hydration card: 750 ml is 0,75 L, not 0,8 L", () => {
    setDeviceLocale("pt-BR");
    const [r] = planReminders(base({ water: { [TODAY]: 0.75 } }), { ...DEFAULT_REMINDER_PREFS, meals: false, summary: false }, at("08:00"), 1);
    expect(r.body).toBe("You're at 0,75 L of 2,50 L today.");
  });
});

describe("meals", () => {
  it("reminds once at the set time when nothing was logged that day", () => {
    const prefs = { ...DEFAULT_REMINDER_PREFS, water: false, summary: false };
    expect(keys(planReminders(base(), prefs, at("09:00"), 1))).toEqual([`meal:${TODAY}`]);
    expect(planReminders(base(), prefs, at("09:00"), 1)[0].at).toEqual(at("14:00"));
    expect(planReminders(base({ calories: { [TODAY]: 450 } }), prefs, at("09:00"), 1)).toEqual([]);
  });
});

describe("habits", () => {
  const read = { id: "h1", name: "Read", emoji: "📚", habitType: "do", log: {}, remindAt: "20:00" };
  const quit = { id: "h2", name: "Smoking", emoji: "🚭", habitType: "quit", log: {}, remindAt: "20:00" };
  const walk = { id: "h3", name: "Walk", emoji: "🚶", habitType: "do", log: {} };
  const prefs = { ...DEFAULT_REMINDER_PREFS, water: false, meals: false, summary: false };

  it("reminds of a do habit at its time when not marked; never of a quit habit or one without a time", () => {
    const rs = planReminders(base({ habits: [read, quit, walk] }), prefs, at("09:00"), 1);
    expect(rs.map((r) => [r.key, r.title, r.body, r.page])).toEqual([[`habit:h1:${TODAY}`, "📚 Read", "Not marked yet today.", "habit-tracker"]]);
    expect(rs[0].at).toEqual(at("20:00"));
  });

  it("skips a habit already marked today, and still plans tomorrow", () => {
    const done = { ...read, log: { [TODAY]: true } };
    expect(keys(planReminders(base({ habits: [done] }), prefs, at("09:00")))).toEqual(["habit:h1:2026-12-09"]);
  });
});

describe("evening summary", () => {
  const prefs = { ...DEFAULT_REMINDER_PREFS, water: false, meals: false, habits: false };
  const habits = ["Read", "Meditate", "Stretch"].map((name, i) => ({ id: `h${i}`, name, emoji: "⭐", habitType: "do", log: i === 0 ? { [TODAY]: true } : {} }));

  it("one notification with what is left: habits, water and the calories against the day's goal", () => {
    const [r] = planReminders(base({ habits, water: { [TODAY]: 1.25 }, calories: { [TODAY]: 1200 }, calorieGoal: () => ({ from: TODAY, phase: "cut", kcal: 1600, protein: 0, carbs: 0 }) }), prefs, at("10:00"), 1);
    expect(r.key).toBe(`summary:${TODAY}`);
    expect(r.at).toEqual(at("21:00"));
    expect(r.title).toBe("🌙 1 of 3 habits done today");
    expect(r.body).toBe("Left: Meditate, Stretch. 💧 1.25 L of 2.50 L. 🥗 1,200 of 1,600 kcal.");
  });

  it("is not sent when nothing is left", () => {
    const all = habits.map((h) => ({ ...h, log: { [TODAY]: true } }));
    expect(planReminders(base({ habits: all, water: { [TODAY]: 3 } }), prefs, at("10:00"), 1)).toEqual([]);
  });
});

describe("quiet hours and times", () => {
  it("drops anything inside the quiet hours, also across midnight", () => {
    expect(isQuiet(clockMinutes("23:30")!, DEFAULT_REMINDER_PREFS)).toBe(true);
    expect(isQuiet(clockMinutes("07:59")!, DEFAULT_REMINDER_PREFS)).toBe(true);
    expect(isQuiet(clockMinutes("08:00")!, DEFAULT_REMINDER_PREFS)).toBe(false);
    expect(isQuiet(clockMinutes("13:00")!, { quietFrom: "12:00", quietTo: "14:00" })).toBe(true);
    const late = { id: "h", name: "Floss", emoji: "🦷", habitType: "do", log: {}, remindAt: "23:00" };
    expect(planReminders(base({ habits: [late] }), { ...DEFAULT_REMINDER_PREFS, water: false, meals: false, summary: false }, at("09:00"), 1)).toEqual([]);
  });

  it("reads HH:MM and rejects anything else", () => {
    expect(clockMinutes("8:05")).toBe(485);
    expect(clockMinutes("24:00")).toBeNull();
    expect(clockMinutes("")).toBeNull();
    expect(clockMinutes(undefined)).toBeNull();
  });

  it("shows a time in the region's clock", () => {
    setDeviceLocale("pt-BR");
    expect(clockText("20:00")).toBe("20:00");
    setDeviceLocale("en-US");
    expect(clockText("20:00")).toBe("8:00 PM");
    expect(clockText("nope")).toBe("nope");
  });

  it("gives each reminder the same positive id every time", () => {
    expect(reminderId("habit:h1:2026-12-08")).toBe(reminderId("habit:h1:2026-12-08"));
    expect(reminderId("habit:h1:2026-12-08")).not.toBe(reminderId("habit:h1:2026-12-09"));
    expect(reminderId("x")).toBeGreaterThan(0);
    expect(reminderId("x")).toBeLessThan(2 ** 31);
  });

  it("plans the next two days, sorted by time", () => {
    const rs = planReminders(base(), DEFAULT_REMINDER_PREFS, at("20:00"));
    expect(rs.every((r, i) => i === 0 || rs[i - 1].at <= r.at)).toBe(true);
    expect(new Set(rs.map((r) => r.key.split(":").find((p) => /^\d{4}-/.test(p))))).toEqual(new Set(["2026-12-08", "2026-12-09"]));
  });
});

describe("a habit's reminder time in its note", () => {
  it("is read back whether YAML kept it as text or as a base-60 number", async () => {
    const { PADataStore, setDataRoot } = await import("../src/data");
    const { TFile } = await import("obsidian");
    setDataRoot("M");
    const notes: Record<string, unknown> = { "M/Habits/A.md": { name: "A", remind_at: "7:30" }, "M/Habits/B.md": { name: "B", remind_at: 450 }, "M/Habits/C.md": { name: "C", remind_at: "late" } };
    const file = (p: string) => Object.assign(new TFile(), { path: p, basename: p.split("/").pop()!.replace(".md", ""), extension: "md" });
    const app = {
      vault: { getMarkdownFiles: () => Object.keys(notes).map(file), getAbstractFileByPath: () => null },
      metadataCache: { getFileCache: (f: { path: string }) => ({ frontmatter: notes[f.path] }), on: () => undefined },
    } as unknown as ConstructorParameters<typeof PADataStore>[0];
    const byName = Object.fromEntries(new PADataStore(app).loadHabits().map((h) => [h.name, h.remindAt]));
    expect(byName).toEqual({ A: "07:30", B: "07:30", C: undefined });
  });
});
