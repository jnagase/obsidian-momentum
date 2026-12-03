import { ItemView, WorkspaceLeaf, debounce } from "obsidian";
import { PAContext } from "./context";
import { PADataStore, DATA_ROOT } from "./data";
import { CockpitModule } from "./modules/cockpit";
import { HabitTrackerModule } from "./modules/habit-tracker";
import { TasksModule } from "./modules/tasks";
import { FitnessModule } from "./modules/fitness";
import { NutritionModule } from "./modules/nutrition";
import { StudiesModule } from "./modules/studies";
import { FinancesModule } from "./modules/finances";
import { JournalModule } from "./modules/journal";
import { CustomModule } from "./modules/custom";
import { CustomPage } from "./types";
import { VIEW_TYPE_PA_SIDE, PASideView } from "./side";

export const VIEW_TYPE_PA = "personal-assistant-view";

export const PAGES = [
  { id: "cockpit", label: "🎯 Cockpit Life" },
  { id: "habit-tracker", label: "🚀 Habit Tracker" },
  { id: "tasks", label: "✅ Tasks" },
  { id: "fitness", label: "🏋️ Fitness" },
  { id: "nutrition", label: "🥗 Nutrition" },
  { id: "studies", label: "📚 Studies" },
  { id: "finances", label: "💰 Finances" },
  { id: "journal", label: "📓 Journal" },
  { id: "quick-access", label: "🗂️ File Manager" },
];

/** Where a page can be opened in the workspace. */
export type PALocation = "center" | "left" | "right" | "bottom";

/** Implemented by the plugin so the nav + content views stay in sync. */
export interface PAHost {
  currentPage: string;
  openPage(id: string): void | Promise<void>;
  openPageIn(id: string, location: PALocation): void | Promise<void>;
  /** User-defined nav sections (persisted in config). */
  customPages: CustomPage[];
  /** Activate a custom section (run its command or open its legacy folder page). */
  activateCustomPage(id: string): void;
  /** Open the "new section" dialog. */
  addCustomPage(): void;
  /** Edit an existing custom section by id. */
  editCustomPage(id: string): void;
  /** Delete a custom section by id. */
  removeCustomPage(id: string): void | Promise<void>;
  /** True when a custom section's target (ribbon icon or command) can no longer be
   *  found — e.g. the other plugin was uninstalled. Drives a "broken" hint in the nav
   *  so a dead shortcut doesn't just silently do nothing when clicked. */
  isCustomPageBroken(id: string): boolean;
  /** Run a Google Tasks sync now (used by the "sync now" button on the tasks page). */
  syncGoogleTasks(silent?: boolean): void | Promise<void>;
  /** True when Google Tasks sync is enabled AND connected. */
  isGoogleTasksReady(): boolean;
  /** Open this plugin's settings tab. */
  openPluginSettings(): void;
  /** Optional: true when this host has no Studies area, so other pages leave Studies out. */
  hideStudies?: boolean;
}

export class PAView extends ItemView {
  private ctx: PAContext;
  private host: PAHost;
  private mainEl: HTMLElement | null = null;
  private pluginName: string;
  /** This view's own page, persisted per-leaf via get/setState. */
  private page = "cockpit";

  private cockpitModule: CockpitModule;
  private habitTrackerModule: HabitTrackerModule;
  private tasksModule: TasksModule;
  private fitnessModule: FitnessModule;
  private nutritionModule: NutritionModule;
  private studiesModule: StudiesModule;
  private financesModule: FinancesModule;
  private journalModule: JournalModule;
  private customModule: CustomModule;

  constructor(leaf: WorkspaceLeaf, store: PADataStore, host: PAHost, pluginName = "Momentum Life") {
    super(leaf);
    this.host = host;
    this.pluginName = pluginName;
    this.ctx = new PAContext(this.app, store);
    this.ctx.refresh = () => this.renderPage();
    this.ctx.openSidePanel = () => {
      const { workspace } = this.app;
      const leaf = workspace.getLeavesOfType(VIEW_TYPE_PA_SIDE)[0] ?? workspace.getRightLeaf(false);
      if (!leaf) return;
      void leaf.setViewState({ type: VIEW_TYPE_PA_SIDE, active: true })
        .then(() => { workspace.getLeavesOfType(VIEW_TYPE_PA_SIDE).forEach((l) => {
          if (l.view instanceof PASideView) l.view.showPage(this.page);
        }); void workspace.revealLeaf(leaf); });
    };
    // "Sync now" is always offered: when Google isn't connected yet the button explains how
    // to set it up instead of failing silently.
    this.ctx.syncGoogleTasks = () => { void host.syncGoogleTasks(false); };
    this.ctx.googleTasksReady = () => host.isGoogleTasksReady();
    this.ctx.openPluginSettings = () => host.openPluginSettings();
    this.ctx.hideStudies = host.hideStudies === true;
    this.cockpitModule = new CockpitModule(this.ctx);
    this.habitTrackerModule = new HabitTrackerModule(this.ctx);
    this.tasksModule = new TasksModule(this.ctx);
    this.fitnessModule = new FitnessModule(this.ctx);
    this.nutritionModule = new NutritionModule(this.ctx);
    this.studiesModule = new StudiesModule(this.ctx);
    this.financesModule = new FinancesModule(this.ctx);
    this.journalModule = new JournalModule(this.ctx);
    this.customModule = new CustomModule(this.ctx);
  }

  getViewType(): string { return VIEW_TYPE_PA; }
  getDisplayText(): string { return this.pluginName; }
  getIcon(): string { return "target"; }
  /** Expose the current page id so the plugin can sync state on restore. */
  getCurrentPage(): string { return this.page; }

  /** Persist this view's page so Obsidian restores it across restarts. */
  getState(): Record<string, unknown> {
    return { ...super.getState(), page: this.page };
  }

  async setState(state: unknown, result: unknown): Promise<void> {
    const s = (state ?? {}) as { page?: string };
    this.page = s.page ?? this.page ?? "cockpit";
    await super.setState(state, result as never);
    this.renderPage();
    // Update the tab title after a short delay so Obsidian's DOM is ready.
    const updateTitle = () => {
      const leaf = this.leaf as unknown as { updateHeader?: () => void; tabHeaderInnerTitleEl?: HTMLElement };
      leaf.updateHeader?.();
      if (leaf.tabHeaderInnerTitleEl) leaf.tabHeaderInnerTitleEl.textContent = this.getDisplayText();
    };
    updateTitle();
    window.setTimeout(updateTitle, 50);
  }

  async onOpen(): Promise<void> {
    await this.ctx.reloadConfig();
    const root = this.contentEl;
    root.empty();
    root.addClass("pa-root", "pa-content-root");
    this.mainEl = root.createDiv({ cls: "pa-page" });
    this.renderPage();

    const refresh = debounce(() => this.renderSafely(), 400, true);
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        if (!file.path.startsWith(DATA_ROOT + "/")) return;
        // Currency/targets live in the config file — reload it so the change shows immediately.
        if (file.path === `${DATA_ROOT}/Config/settings.md`) {
          void this.ctx.reloadConfig().then(() => this.renderSafely());
        } else {
          refresh();
        }
      })
    );
  }

  /** True while the user is actively typing in a text field inside this view (e.g. the
   *  Nutrition "add a food" search box). Background data changes (Google Tasks sync,
   *  the periodic folder-maintenance sweep, another leaf's edit, …) fire the
   *  metadataCache "changed" event constantly and used to call renderPage() unconditionally
   *  — which does root.empty() and rebuilds the whole page, destroying and recreating the
   *  focused input. On desktop that's just a lost text-cursor blink; on mobile, replacing
   *  the focused element closes the on-screen keyboard mid-typing (reported while
   *  searching for a food). Skipping the auto-refresh while typing avoids this without
   *  giving up the auto-refresh entirely — it simply resumes on the next data change once
   *  focus moves away from an input. */
  private isTypingInField(): boolean {
    const active = this.mainEl?.ownerDocument.activeElement;
    if (!active || !this.mainEl?.contains(active)) return false;
    const tag = active.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  }

  /** renderPage(), unless the user is mid-typing in this view's own content (see
   *  isTypingInField) — used by the background auto-refresh paths, never by actions the
   *  user just took directly (those still call renderPage()/refresh() straight away). */
  private renderSafely(): void {
    if (this.isTypingInField()) return;
    this.renderPage();
  }

  async onClose(): Promise<void> {
    this.fitnessModule.destroy();
  }

  /** Re-render this view's own page (e.g. after data changed elsewhere). */
  rerender(): void {
    if (this.mainEl) this.renderPage();
  }

  /** Switch this view's page (called by the nav view via the plugin). */
  setPage(id: string): void {
    this.page = id;
    if (this.mainEl) this.renderPage();
    const leaf = this.leaf as unknown as { updateHeader?: () => void; tabHeaderInnerTitleEl?: HTMLElement };
    leaf.updateHeader?.();
    if (leaf.tabHeaderInnerTitleEl) leaf.tabHeaderInnerTitleEl.textContent = this.getDisplayText();
  }

  private renderPage(): void {
    const main = this.mainEl;
    if (!main) return;
    this.fitnessModule.destroy();
    main.empty();

    switch (this.page) {
      case "cockpit": this.cockpitModule.render(main); break;
      case "habit-tracker": this.habitTrackerModule.render(main); break;
      case "tasks": this.tasksModule.render(main); break;
      case "fitness": this.fitnessModule.render(main); break;
      case "nutrition": this.nutritionModule.render(main); break;
      case "studies": this.studiesModule.render(main); break;
      case "finances": this.financesModule.render(main); break;
      case "journal": this.journalModule.render(main); break;
      default: {
        const custom = this.host.customPages.find((p) => p.id === this.page);
        if (custom) this.customModule.render(main, custom);
        else this.habitTrackerModule.render(main);
      }
    }
  }
}
