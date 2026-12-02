import { describe, it, expect, vi, beforeEach } from "vitest";
import { parse as parseYaml } from "yaml";
import { TFile } from "obsidian";
import { PADataStore, setDataRoot } from "../src/data";

// cockpit.ts pulls in ui.ts, which extends Obsidian UI classes the shared stub does not define.
vi.mock("obsidian", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const blank = class {};
  return { SuggestModal: blank, Menu: blank, Setting: blank, FuzzySuggestModal: blank, AbstractInputSuggest: blank, ...real };
});
const { greetingLine } = await import("../src/modules/cockpit");

// =====================================================================================
// The Cockpit greets the person by the name they set (Config/settings.md `user_name`), never by a
// hard-coded one. It used to say "Good morning, Jaime" to everyone.
// =====================================================================================

const ROOT = "Momentum Life";

/** Just enough of a vault for loadConfig / saveConfig (Config/settings.md). */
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
      getFileCache: (f: TFile) => {
        const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(files.get(f.path) ?? "");
        return m ? { frontmatter: parseYaml(m[1]) as Record<string, unknown> } : null;
      },
    },
  } as unknown as ConstructorParameters<typeof PADataStore>[0];
}

describe("greeting", () => {
  it("uses the name when there is one, and no name otherwise", () => {
    expect(greetingLine("Good morning", "Ana")).toBe("Good morning, Ana");
    expect(greetingLine("Good evening", "  Ana Lúcia  ")).toBe("Good evening, Ana Lúcia");
    expect(greetingLine("Good afternoon", "")).toBe("Good afternoon");
    expect(greetingLine("Good afternoon", "   ")).toBe("Good afternoon");
    expect(greetingLine("Good afternoon", undefined)).toBe("Good afternoon");
  });

  it("has no hard-coded name left in the Cockpit", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/modules/cockpit.ts", "utf8")).not.toMatch(/Jaime/);
  });
});

describe("user name in Config/settings.md", () => {
  let files: Map<string, string>;
  let store: PADataStore;
  beforeEach(() => {
    setDataRoot(ROOT);
    files = new Map();
    store = new PADataStore(fakeApp(files));
  });

  it("is empty for a new vault", async () => {
    expect((await store.loadConfig()).userName).toBe("");
  });

  it("round-trips through the note, trimmed, without touching the other options", async () => {
    const cfg = await store.loadConfig();
    cfg.userName = "  Ana  ";
    cfg.currency = "R$";
    await store.saveConfig(cfg);
    const raw = files.get(`${ROOT}/Config/settings.md`) ?? "";
    expect(raw).toMatch(/user_name: "?Ana"?/);
    const back = await store.loadConfig();
    expect(back.userName).toBe("Ana");
    expect(back.currency).toBe("R$");
  });

  it("reads a vault saved before the field existed", async () => {
    files.set(`${ROOT}/Config/settings.md`, "---\ntype: config\ncurrency: \"€\"\n---\n# Personal Assistant Config\n");
    const cfg = await store.loadConfig();
    expect(cfg.userName).toBe("");
    expect(cfg.currency).toBe("€");
  });
});
