import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
// ui.ts extends a few Obsidian UI classes the shared stub does not define; they are never used here.
vi.mock("obsidian", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const blank = class {};
  return { SuggestModal: blank, Menu: blank, Setting: blank, FuzzySuggestModal: blank, AbstractInputSuggest: blank, ...real };
});

const { openExternal } = await import("../src/ui");

// =====================================================================================
// Links from notes only open web pages.
//
// A note can come from someone else (a shared vault, a synced folder), so any URL read from a note, like a
// study card's `url:`, must go through openExternal(): http(s) only. A bare window.open(url) hands the URL
// to Obsidian, which opens obsidian:// links (vault actions, other plugins' URI handlers) without asking and
// OS schemes (search-ms:, ms-msdt:, file:) after a single warning dialog.
// =====================================================================================

const HOSTILE = [
  "obsidian://new?vault=Life&file=x&content=pwned",
  "obsidian://advanced-uri?commandid=editor:delete-paragraph",
  "javascript:alert(1)",
  " JavaScript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "file:///C:/Windows/System32/calc.exe",
  "search-ms:query=x&crumb=location:\\\\evil\\share",
  "ms-msdt:/id PCWDiagnostic",
  "intent://scan/#Intent;scheme=zxing;end",
  "//evil.example/x",
  "",
];

describe("openExternal", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("opens http(s) in a new window without an opener, and nothing else", () => {
    const open = vi.fn();
    vi.stubGlobal("window", { open });
    for (const u of HOSTILE) openExternal(u);
    expect(open).not.toHaveBeenCalled();
    openExternal(" https://example.com/a?b=1 ");
    openExternal("HTTP://example.com");
    expect(open.mock.calls).toEqual([
      ["https://example.com/a?b=1", "_blank", "noopener,noreferrer"],
      ["HTTP://example.com", "_blank", "noopener,noreferrer"],
    ]);
  });
});

describe("window.open call sites", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });

  /**
   * Every window.open in the shipped code, with what it opens. A new entry must open a URL the plugin builds
   * itself; a URL that comes from a note goes through openExternal() instead.
   */
  const ALLOWED: Array<[string, RegExp]> = [
    ["ui.ts", /window\.open\(u, "_blank", "noopener,noreferrer"\)/], // openExternal itself, after the http(s) check
    ["main.ts", /window\.open\(url, "_blank"\)/], // Google OAuth consent URLs built by googletasks/driveAuth/healthAuth
    ["main.ts", /window\.open\("https:\/\/buymeacoffee\.com\/jnagase", "_blank"\)/],
    ["main.ts", /window\.open\(PRO_CHECKOUT_URL, "_blank"\)/],
    ["main.ts", /window\.open\("https:\/\/github\.com\/jnagase\/obsidian-momentum\/blob\/main\/docs\/pro-terms\.md", "_blank"\)/],
  ];

  it("only open URLs the plugin builds itself (note URLs go through openExternal)", () => {
    const src = join(__dirname, "..", "src");
    const offenders: string[] = [];
    for (const f of files(src)) {
      readFileSync(f, "utf8").split(/\r?\n/).forEach((line, i) => {
        if (!line.includes("window.open(")) return;
        const name = f.slice(src.length + 1).replace(/\\/g, "/");
        if (!ALLOWED.some(([file, re]) => name === file && re.test(line))) offenders.push(`${name}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("the study card link in the side panel goes through openExternal", () => {
    const side = readFileSync(join(__dirname, "..", "src", "side.ts"), "utf8");
    const block = side.slice(side.indexOf("renderStudyContext"), side.indexOf("// --- Meal plan"));
    expect(block).toMatch(/openExternal\((card\.)?url\)/);
    expect(block).not.toMatch(/window\.open\(/);
    expect(block).not.toMatch(/href:\s*card\.url\s*}/); // a non-web URL is never a real href
  });
});
