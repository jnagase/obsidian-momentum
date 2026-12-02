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
const { Modal } = await import("obsidian");
const { ensureUserName, needsUserName, UserNameModal } = await import("../src/userName");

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
      handlers: [] as Array<(f: TFile) => void>,
      on(_name: string, cb: (f: TFile) => void) { this.handlers.push(cb); return cb; },
      offref(ref: (f: TFile) => void) { this.handlers = this.handlers.filter((h) => h !== ref); },
      fire(p: string) { for (const h of [...this.handlers]) h(file(p)); },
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

  it("reads a vault saved before the field existed (and asks for the name there)", async () => {
    files.set(`${ROOT}/Config/settings.md`, "---\ntype: config\ncurrency: \"€\"\n---\n# Personal Assistant Config\n");
    const cfg = await store.loadConfig();
    expect(cfg.userName).toBe("");
    expect(cfg.currency).toBe("€");
  });
});

describe("the name is required", () => {
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
  let files: Map<string, string>;
  let app: ReturnType<typeof fakeApp> & { metadataCache: { fire(p: string): void; handlers: unknown[] } };
  let store: PADataStore;
  let opened: number;

  beforeEach(() => {
    setDataRoot(ROOT);
    files = new Map();
    app = fakeApp(files) as typeof app;
    store = new PADataStore(app);
    opened = 0;
    vi.spyOn(Modal.prototype, "open").mockImplementation(() => { opened++; });
    vi.stubGlobal("window", { setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms) });
  });

  it("treats an empty or blank name as missing", () => {
    expect(needsUserName("")).toBe(true);
    expect(needsUserName("   ")).toBe(true);
    expect(needsUserName(undefined)).toBe(true);
    expect(needsUserName("Ana")).toBe(false);
  });

  it("does not ask when the vault already has a name", async () => {
    const cfg = await store.loadConfig();
    cfg.userName = "Ana";
    await store.saveConfig(cfg);
    expect(await ensureUserName(app, store, () => undefined)).toBeNull();
    expect(opened).toBe(0);
  });

  it("asks on start while the name is empty, refuses a blank one and saves a real one", async () => {
    let redraws = 0;
    const modal = await ensureUserName(app, store, () => { redraws++; });
    expect(modal).toBeInstanceOf(UserNameModal);
    expect(opened).toBe(1);
    expect(await modal!.submit("   ")).toBe(false);
    expect((await store.loadConfig()).userName).toBe("");
    expect(await modal!.submit("  Ana  ")).toBe(true);
    expect((await store.loadConfig()).userName).toBe("Ana");
    expect(redraws).toBe(1);
    modal!.onClose(); // closed after saving: no new prompt
    await tick();
    expect(opened).toBe(1);
  });

  it("opens again when it is closed without a name", async () => {
    const modal = await ensureUserName(app, store, () => undefined);
    modal!.onClose(); // Esc or a click outside
    await tick();
    expect(opened).toBe(2);
  });

  it("goes away by itself when the name arrives from another device", async () => {
    let redraws = 0;
    const modal = await ensureUserName(app, store, () => { redraws++; });
    files.set(`${ROOT}/Config/settings.md`, "---\ntype: config\nuser_name: \"Ana\"\n---\n");
    app.metadataCache.fire(`${ROOT}/Config/settings.md`);
    await tick();
    expect(redraws).toBe(1);
    expect(app.metadataCache.handlers).toHaveLength(0);
    modal!.onClose();
    await tick();
    expect(opened).toBe(1); // finished: not asked again
  });
});
