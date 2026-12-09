import { afterEach, describe, expect, it, vi } from "vitest";

// cockpit.ts pulls in ui.ts, which extends Obsidian UI classes the shared stub does not define.
vi.mock("obsidian", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const blank = class {};
  return { SuggestModal: blank, Menu: blank, Setting: blank, FuzzySuggestModal: blank, AbstractInputSuggest: blank, ...real };
});
const { TEXTS, t, tn } = await import("../src/i18n");
const { setDeviceLocale, setTextLanguage, textLanguage, wordsDate, clockText } = await import("../src/locale");
const { hydrationTodayText } = await import("../src/modules/cockpit");
const { renderTemplateBody, findTemplate, checkinOption, checkinTags } = await import("../src/journal");

// =====================================================================================
// The plugin's texts in English and Portuguese (stage 3 of the app's issue #19). English is the default, which is
// what Obsidian shows; the Momentum Life app switches to Portuguese on a phone in Portuguese.
// =====================================================================================

afterEach(() => { setTextLanguage("en"); setDeviceLocale("en-US"); });

const placeholders = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("the dictionaries", () => {
  it("have the same keys in both languages, none empty", () => {
    expect(Object.keys(TEXTS.pt).sort()).toEqual(Object.keys(TEXTS.en).sort());
    for (const [k, v] of Object.entries(TEXTS.pt)) expect(v.trim(), k).not.toBe("");
  });

  it("keep the same {placeholders} in both languages", () => {
    for (const k of Object.keys(TEXTS.en) as Array<keyof typeof TEXTS.en>) {
      expect(placeholders(TEXTS.pt[k]), k).toEqual(placeholders(TEXTS.en[k]));
    }
  });

  it("have both plural forms for every counted text", () => {
    const keys = Object.keys(TEXTS.en);
    for (const k of keys.filter((k) => k.endsWith(".one"))) expect(keys, k).toContain(k.replace(/\.one$/, ".other"));
    for (const k of keys.filter((k) => k.endsWith(".other"))) expect(keys, k).toContain(k.replace(/\.other$/, ".one"));
  });
});

describe("choosing the language", () => {
  it("is English unless the host sets another one", () => {
    expect(textLanguage()).toBe("en");
    expect(t("habits.markToday")).toBe("Mark today");
    expect(t("common.save")).toBe("Save");
  });

  it("switches every text to Portuguese", () => {
    setTextLanguage("pt");
    expect(t("habits.markToday")).toBe("Marcar hoje");
    expect(t("habits.removeHabit", { name: "Ler" })).toBe("Remover o hábito “Ler”?");
    expect(t("common.cancel")).toBe("Cancelar");
  });

  it("counts in both languages, with the number in the region's format", () => {
    expect(tn("home.openTasks", 1)).toBe("1 open task");
    expect(tn("home.openTasks", 3)).toBe("3 open tasks");
    setTextLanguage("pt");
    setDeviceLocale("pt-BR");
    expect(tn("home.openTasks", 1)).toBe("1 tarefa em aberto");
    expect(tn("home.openTasks", 1234)).toBe("1.234 tarefas em aberto");
    expect(tn("home.doStreak", 0)).toBe("🔥 0 dia seguido");
  });
});

describe("dates follow the texts' language, the clock follows the region", () => {
  const dec7 = new Date(2026, 11, 7, 21, 5);

  it("writes month and weekday names in English by default, even in Brazil", () => {
    setDeviceLocale("pt-BR");
    expect(wordsDate(dec7, { month: "long" })).toBe("December");
  });

  it("writes them in Portuguese once the texts are in Portuguese", () => {
    setDeviceLocale("pt-BR");
    setTextLanguage("pt");
    expect(wordsDate(dec7, { month: "long", year: "numeric" })).toBe("dezembro de 2026");
    expect(wordsDate(dec7, { weekday: "short" })).toBe("seg.");
    expect(clockText("21:05")).toBe("21:05");
  });

  it("uses Brazilian Portuguese where the region has no Portuguese variant", () => {
    setDeviceLocale("en-US");
    setTextLanguage("pt");
    expect(wordsDate(dec7, { month: "long" })).toBe("dezembro");
  });

  it("translates the Hydration line on Home", () => {
    setDeviceLocale("pt-BR");
    setTextLanguage("pt");
    expect(hydrationTodayText(0.75, 2.5)).toBe("Hoje: 0,75 L de uma meta de 2,50 L");
  });
});

describe("Journal", () => {
  it("writes a new entry from a template in the language of the moment", () => {
    const five = findTemplate("five-minute")!;
    expect(renderTemplateBody(five, "2026-12-09")).toContain("## Morning\n\n### I'm grateful for\n> Three things, big or small.");
    setTextLanguage("pt");
    const body = renderTemplateBody(five, "2026-12-09");
    expect(body.startsWith("# 🌅 2026-12-09 · Diário de 5 minutos\n")).toBe(true);
    expect(body).toContain("## Manhã\n\n### Sou grato por\n> Três coisas, grandes ou pequenas.");
    expect(body).toContain("## Noite\n\n### Destaques do dia");
  });

  it("translates the check-in labels but keeps the stored values and tags English", () => {
    setTextLanguage("pt");
    const great = checkinOption("mood", "great")!;
    expect(great.label).toBe("Ótimo");
    expect(great.value).toBe("great");
    expect(checkinTags({ mood: "great", stress: "calm" })).toEqual(["mood/great", "stress/calm"]);
    setTextLanguage("en");
    expect(checkinOption("mood", "great")!.label).toBe("Great");
  });
});
