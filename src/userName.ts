import { App, Modal, TFile } from "obsidian";
import type { PADataStore } from "./data";

/**
 * The name the Cockpit greets the person with (`user_name` in Config/settings.md). It is required: while it is
 * empty, Momentum asks for it when Obsidian starts, and the prompt comes back if it is closed without a name.
 */
export const needsUserName = (name: string | undefined): boolean => !(name ?? "").trim();
export const MAX_USER_NAME = 40;

export class UserNameModal extends Modal {
  private value = "";
  private done = false;

  constructor(app: App, private save: (name: string) => Promise<void>) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "What should we call you?" });
    contentEl.createEl("p", { text: "Momentum greets you by name in the cockpit. You can change it later in settings." });
    const input = contentEl.createEl("input", { type: "text", cls: "pa-username-input", attr: { placeholder: "Your name", maxlength: String(MAX_USER_NAME), "aria-label": "Your name" } });
    const row = contentEl.createDiv({ cls: "modal-button-container" });
    const btn = row.createEl("button", { text: "Save", cls: "mod-cta" });
    btn.disabled = true;
    input.addEventListener("input", () => { this.value = input.value; btn.disabled = needsUserName(this.value); });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); void this.submit(this.value); } });
    btn.addEventListener("click", () => void this.submit(this.value));
    window.setTimeout(() => input.focus(), 0);
  }

  /** Saves a non-empty name and closes; an empty one is ignored. */
  async submit(raw: string): Promise<boolean> {
    const name = raw.trim().slice(0, MAX_USER_NAME);
    if (needsUserName(name)) return false;
    await this.save(name);
    this.finish();
    return true;
  }

  /** Closes without asking again (the name was saved here, or arrived from another device). */
  finish(): void {
    this.done = true;
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
    // Required: closed with Esc or a click outside while still empty, it opens again.
    if (!this.done) window.setTimeout(() => new UserNameModal(this.app, this.save).open(), 0);
  }
}

/**
 * Asks for the name when it is missing. `onSaved` redraws open views so the greeting updates. If the
 * settings note arrives from another device with a name while the prompt is open, the prompt closes.
 */
export async function ensureUserName(app: App, store: PADataStore, onSaved: () => void): Promise<UserNameModal | null> {
  if (!needsUserName((await store.loadConfig()).userName)) return null;
  const modal = new UserNameModal(app, async (name) => {
    const cfg = await store.loadConfig(); // fresh: keep anything that changed meanwhile
    cfg.userName = name;
    await store.saveConfig(cfg);
    onSaved();
  });
  const path = store.full("Config/settings.md");
  const ref = app.metadataCache.on("changed", (file: TFile) => {
    if (file.path !== path) return;
    void store.loadConfig().then((cfg) => {
      if (needsUserName(cfg.userName)) return;
      app.metadataCache.offref(ref);
      modal.finish();
      onSaved();
    });
  });
  modal.open();
  return modal;
}
