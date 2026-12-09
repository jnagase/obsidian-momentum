// Journaling engine — pure (no Obsidian imports) so it stays testable and side-effect free.
// Templates describe the prompt structure; renderTemplateBody() turns a template into the
// Markdown body of a new daily entry. Entries are normal notes, so images use native embeds
// and the user edits them in Obsidian — the engine only produces the starting scaffold.

import { t } from "./i18n";
import type { TextKey } from "./i18n";

export type JournalBlockKind = "list" | "text" | "affirmation";

export interface JournalBlock {
  /** Section heading shown in the entry (rendered as an H3). */
  heading: string;
  kind: JournalBlockKind;
  /** Optional helper text shown under the heading as a quote. */
  prompt?: string;
  /** Groups blocks under a "Morning" / "Evening" H2 when set. */
  timeOfDay?: "am" | "pm";
}

export interface JournalTemplate {
  id: string;
  name: string;
  emoji: string;
  description: string;
  blocks: JournalBlock[];
}

// Names, descriptions, headings and prompts are read from src/i18n/journal.ts each time (getters), so they follow the
// language of the moment. A new entry is written in that language; ids stay the same in every language.
type TemplateId = "five-minute" | "gratitude" | "free";
type BlockId = "1" | "2" | "3" | "4" | "5";
type TodKey = "am" | "pm";

function block(tmpl: TemplateId, n: BlockId, kind: JournalBlockKind, timeOfDay?: TodKey): JournalBlock {
  return {
    get heading() { return t(`journal.tmpl.${tmpl}.b${n}` as TextKey); },
    get prompt() { return t(`journal.tmpl.${tmpl}.p${n}` as TextKey); },
    kind,
    ...(timeOfDay ? { timeOfDay } : {}),
  };
}

function template(id: TemplateId, emoji: string, blocks: JournalBlock[]): JournalTemplate {
  return {
    id,
    emoji,
    get name() { return t(`journal.tmpl.${id}.name` as TextKey); },
    get description() { return t(`journal.tmpl.${id}.desc` as TextKey); },
    blocks,
  };
}

/** Built-in templates shipped with the plugin. Custom templates (Phase 4) extend this at runtime. */
export const BUILTIN_TEMPLATES: JournalTemplate[] = [
  template("five-minute", "🌅", [
    block("five-minute", "1", "list", "am"),
    block("five-minute", "2", "affirmation", "am"),
    block("five-minute", "3", "list", "am"),
    block("five-minute", "4", "list", "pm"),
    block("five-minute", "5", "text", "pm"),
  ]),
  // Notice the good. Three things, then one that goes a level deeper.
  template("gratitude", "🙏", [block("gratitude", "1", "list"), block("gratitude", "2", "text")]),
  // A blank page.
  template("free", "✍️", [block("free", "1", "text")]),
];

/** Time-of-day group label for the H2 header. */
const todLabel = (tod: TodKey): string => t(`journal.tod.${tod}`);

/** A blank writing area for a block: an open list item for lists, blank lines otherwise. */
function blockPlaceholder(kind: JournalBlockKind): string {
  return kind === "list" ? "- \n- \n- \n" : "\n";
}

/**
 * Render a template into the Markdown body of a new entry, for the given date.
 * Deterministic and pure. Blocks with a `timeOfDay` are grouped under a Morning/Evening H2;
 * ungrouped blocks are rendered flat. Prompts become quote helpers under each H3.
 */
export function renderTemplateBody(tmpl: JournalTemplate, date: string): string {
  let body = `# ${tmpl.emoji} ${date} · ${tmpl.name}\n\n`;
  let currentTod: "am" | "pm" | undefined;
  for (const b of tmpl.blocks) {
    if (b.timeOfDay && b.timeOfDay !== currentTod) {
      currentTod = b.timeOfDay;
      body += `## ${todLabel(b.timeOfDay)}\n\n`;
    }
    body += `### ${b.heading}\n`;
    if (b.prompt) body += `> ${b.prompt}\n`;
    body += "\n" + blockPlaceholder(b.kind) + "\n";
  }
  return body.trimEnd() + "\n";
}

/** Look up a template by id across built-ins (and, later, custom ones passed in). */
export function findTemplate(id: string, extra: JournalTemplate[] = []): JournalTemplate | undefined {
  return [...BUILTIN_TEMPLATES, ...extra].find((x) => x.id === id);
}

/** A saved daily entry, derived from its note's frontmatter (filename is presentation only). */
export interface JournalEntry {
  date: string;   // YYYY-MM-DD
  path: string;   // vault path to the note
  template: string;
  /** Quick check-in answers keyed by question (mood/energy/connection/stress → option value). */
  checkin: Record<string, string>;
}

// ---- Quick check-in (mood + a few dimensions asked before writing) ----------------------

export interface CheckinOption {
  value: string;   // stored value + tag suffix, e.g. "great"
  label: string;   // human label
  emoji: string;
  color: string;   // chip / calendar tint color (green = good … red = bad)
}
export interface CheckinQuestion {
  key: string;     // frontmatter key + tag prefix, e.g. "mood"
  name: string;    // shown in the modal / table header
  options: CheckinOption[];
}

const RED = "#ef4444", ORANGE = "#f59e0b", YELLOW = "#eab308", LIME = "#84cc16", GREEN = "#16a34a";

/** One answer of a check-in question; its label is read in the language of the moment, its value stays English. */
function option(q: string, value: string, emoji: string, color: string): CheckinOption {
  return { value, emoji, color, get label() { return t(`journal.opt.${q}.${value}` as TextKey); } };
}

function question(key: "mood" | "energy" | "connection" | "stress", options: Array<[string, string, string]>): CheckinQuestion {
  return { key, get name() { return t(`journal.q.${key}`); }, options: options.map(([v, e, c]) => option(key, v, e, c)) };
}

/** The quick-check-in questions asked before writing. Scales so they colour + tabulate cleanly. */
export const CHECKIN_QUESTIONS: CheckinQuestion[] = [
  question("mood", [["awful", "😞", RED], ["low", "😕", ORANGE], ["ok", "😐", YELLOW], ["good", "🙂", LIME], ["great", "😄", GREEN]]),
  question("energy", [["low", "🪫", RED], ["medium", "😐", YELLOW], ["high", "⚡", GREEN]]),
  question("connection", [["distant", "😔", RED], ["ok", "😐", YELLOW], ["close", "🙂", LIME], ["very-close", "🥰", GREEN]]),
  // Inverted scale: calm is good (green), stressed is bad (red).
  question("stress", [["calm", "😌", GREEN], ["neutral", "😐", YELLOW], ["tense", "😟", ORANGE], ["stressed", "😣", RED]]),
];

/** Look up the option (emoji/label/color) for a given question key + stored value. */
export function checkinOption(key: string, value: string): CheckinOption | undefined {
  return CHECKIN_QUESTIONS.find((q) => q.key === key)?.options.find((o) => o.value === value);
}

/** Build the tag list for a set of check-in answers, e.g. { mood: "great" } → ["mood/great"]. */
export function checkinTags(answers: Record<string, string>): string[] {
  return Object.entries(answers)
    .filter(([, v]) => !!v)
    .map(([k, v]) => `${k}/${v}`);
}
