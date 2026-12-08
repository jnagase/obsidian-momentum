import { ItemView, WorkspaceLeaf, TFile, TFolder, setIcon, setTooltip, Notice, normalizePath, debounce } from "obsidian";
import { drawDonut, drawTreemap, drawLineChart, drawRing, drawClockProgress } from "./charts";
import { DriveViewConfig } from "./driveBrowser";
import { ConfirmModal } from "./ui";
import { DriveSyncSummary, DriveIssueCategory, DriveProgress, walkRemoteTree, isObsidianConfigSyncPath } from "./driveSync";
import { ACCENT } from "./palette";
import { fmtDecimal, fmtNumber, numericDate, wordsDate } from "./locale";

/** Enriched per-file status after an on-demand "Check Drive" (adds drive-only / diverged / remote). */
type CheckStatus = "synced" | "local" | "pending" | "diverged" | "remote" | "drive";
interface CheckedFile { path: string; cstatus: CheckStatus; mtime: number; at?: string }

export const VIEW_TYPE_QUICK = "momentum-quick-access";

/** Config for the File Manager tab: pin persistence, plus an OPTIONAL Google Drive (beta)
 *  section. When `driveEnabled()` is false (the default), the File Manager is a purely local
 *  vault dashboard and no Drive code runs — the Drive parts are gated, not baked in. */
export interface QuickAccessConfig {
  getPins: () => string[];
  setPins: (paths: string[]) => Promise<void>;
  drive?: DriveViewConfig;
  driveEnabled?: () => boolean;
  /** Open the full standalone Drive browser view. */
  openDriveBrowser?: () => void;
  /** Instant Drive status (last-sync summary + compliance counts + per-file table). No network. */
  driveStatus?: () => { last?: DriveSyncSummary; tracked: number; inScope: number; logPath: string; files: { path: string; status: "synced" | "local"; at?: string; mtime: number }[] };
  /** True while ANY Drive sync is running (button, interval, startup, on-change) — for the header. */
  isSyncing?: () => boolean;
  /** Subscribe to Drive sync progress from any trigger; returns an unsubscribe fn. Lets the card
   *  reflect a sync it didn't start itself (interval/startup/on-change). */
  subscribeDriveProgress?: (cb: (p: DriveProgress | null) => void) => () => void;
  /** Request a graceful stop of the running sync (finishes the current file, then stops). */
  cancelSync?: () => void;
}

/** Palette shared across the dashboard visualizations. */
const PALETTE = [ACCENT, "#3b82f6", "#16a34a", "#f59e0b", "#ef4444", "#0ea5e9", "#e11d48", "#10b981"];

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${fmtDecimal(bytes / 1024, 1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${fmtDecimal(bytes / (1024 * 1024), 1)} MB`;
  return `${fmtDecimal(bytes / (1024 * 1024 * 1024), 2)} GB`;
}

function relTime(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return "now";
  if (min < 60) return `${min}min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return "yesterday";
  if (d < 30) return `${d}d ago`;
  return numericDate(ms);
}

/** Top-level folder a path belongs to ("" → vault root). */
function topFolder(path: string): string {
  const i = path.indexOf("/");
  return i < 0 ? "/ (root)" : path.slice(0, i);
}

/**
 * A full file-manager dashboard for the vault, inspired by WinDirStat + Hope UI:
 *   - Storage ring by file type (how the vault's bytes split across types)
 *   - Treemap by top-level folder (what occupies the most space) — WinDirStat style
 *   - "Your Folders" cards with item counts
 *   - Activity chart: files modified per month over the last year
 *   - Recently modified list + Pinned + Recents
 * All drawn with the project's own chart helpers (drawDonut/drawTreemap/drawLineChart/drawRing).
 */
export class FileManagerView extends ItemView {
  private cfg: QuickAccessConfig;
  private bodyEl: HTMLElement | null = null;
  /** The "Your folders" card for the Drive mirror folder — target for the sync clock overlay. */
  private mirrorCardEl: HTMLElement | null = null;
  private driveSyncing = false;
  /** Live "Syncing… X/Y" line in the Drive card, updated from the sync's onProgress callback. */
  private driveLiveEl: HTMLElement | null = null;
  /** Live progress bar fill in the Drive card (determinate per phase, or animated while scanning). */
  private driveLiveBarEl: HTMLElement | null = null;
  /** Result of the last on-demand "Check Drive" walk (enriched statuses incl. drive-only/diverged). */
  private driveCheck: { files: CheckedFile[]; at: number } | null = null;
  private driveChecking = false;
  /** Per top-level folder: the sync-fill + label elements + counts, so a running sync can advance
   *  each folder card's background/legend and settle it green/yellow/red at the end. Rebuilt every render. */
  private folderFills: Map<string, { el: HTMLElement; labelEl: HTMLElement; total: number; done: number; sizeText: string }> = new Map();
  /** The "⏳ Syncing… / ✓ Synced" header above the folder grid inside the Drive section. */
  private folderSyncLabelEl: HTMLElement | null = null;
  /** Unsubscribe from the plugin's Drive-progress feed (so the card reflects ANY sync). */
  private driveProgressUnsub: (() => void) | null = null;
  /** Debounce the re-render that settles durable folder colours after a sync ends. */
  private driveSettleTimer = 0;
  /** The "⏹ Stop" button, shown only while a sync runs. */
  private driveStopBtnEl: HTMLButtonElement | null = null;
  /** Obsidian config files (theme, snippets, enabled plugins, hotkeys…) the vault API can't see.
   *  Gathered via the raw adapter (async) and cached, then folded into the storage overview so the
   *  dashboard reflects the config too. Uses the same allowlist as Drive config-sync, so it's a
   *  bounded set — never caches, data.json or per-device state. */
  private configFiles: { ext: string; size: number }[] = [];

  constructor(leaf: WorkspaceLeaf, cfg: QuickAccessConfig) {
    super(leaf);
    this.cfg = cfg;
  }

  getViewType(): string { return VIEW_TYPE_QUICK; }
  getDisplayText(): string { return "File manager (beta)"; }
  getIcon(): string { return "folder-open"; }

  async onOpen(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("pa-quick-root");
    const h = root.createEl("h3", { text: "🗂️ file manager " });
    h.createSpan({ cls: "pa-beta-tag", text: "beta" });
    this.bodyEl = root.createDiv();
    this.render();
    void this.gatherObsidianConfig(); // async: folds .obsidian config into the overview, re-renders when ready
    this.registerEvent(this.app.workspace.on("file-open", () => this.render()));
    // Keep the dashboard fresh as the vault changes (new/removed/renamed/edited files) — debounced,
    // and skipped WHILE a sync runs so it doesn't fight the live fills (the sync re-renders at its end).
    const refresh = debounce(() => { if (!this.isDriveSyncing()) this.render(); }, 800, true);
    this.registerEvent(this.app.vault.on("create", refresh));
    this.registerEvent(this.app.vault.on("delete", refresh));
    this.registerEvent(this.app.vault.on("rename", refresh));
    this.registerEvent(this.app.vault.on("modify", refresh));
    // Reflect ANY Drive sync (button, interval, startup, on-change), not just one started here.
    this.driveProgressUnsub = this.cfg.subscribeDriveProgress?.((p) => this.applyDriveProgress(p)) ?? null;
  }

  async onClose(): Promise<void> {
    this.driveProgressUnsub?.();
    this.driveProgressUnsub = null;
    window.clearTimeout(this.driveSettleTimer);
  }

  /** True while any Drive sync is running — the card's own run or one from another trigger. */
  private isDriveSyncing(): boolean { return this.driveSyncing || !!this.cfg.isSyncing?.(); }

  /** Show the Stop button only while a sync is running. */
  private updateStopBtn(): void { this.driveStopBtnEl?.toggleClass("pa-hidden", !this.isDriveSyncing()); }

  /** Update the live status line + bar. `frac === null` → indeterminate (animated) while scanning. */
  private setLive(text: string, frac: number | null): void {
    if (this.driveLiveEl) this.driveLiveEl.setText(text);
    if (this.driveLiveBarEl) {
      this.driveLiveBarEl.toggleClass("indeterminate", frac === null);
      this.driveLiveBarEl.setCssStyles({ width: frac === null ? "100%" : `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%` });
    }
  }

  /** Drive the live UI from a progress tick, from ANY sync trigger. A null tick means the sync
   *  finished: finalize the line and re-render so the folder cards settle to durable colours. */
  private applyDriveProgress(p: DriveProgress | null): void {
    if (p === null) {
      this.driveSyncing = false;
      this.setLive("Sync complete ✓", 1);
      this.setFolderSyncLabel();
      this.updateStopBtn();
      window.clearTimeout(this.driveSettleTimer);
      // Re-gather config too: a config-sync pull may have changed the .obsidian files, and
      // gatherObsidianConfig re-renders at the end (so this also settles the folder colours).
      this.driveSettleTimer = window.setTimeout(() => void this.gatherObsidianConfig(), 400);
      return;
    }
    this.driveSyncing = true;
    if (this.driveLiveEl) this.driveLiveEl.addClass("on");
    this.driveLiveBarEl?.parentElement?.addClass("on");
    this.setFolderSyncLabel();
    this.updateStopBtn();
    if (p.path) {
      const fe = this.folderFills.get(topFolder(p.path));
      if (fe) {
        fe.done = Math.min(fe.total, fe.done + 1);
        fe.el.removeClasses(["is-green", "is-yellow", "is-red"]);
        fe.el.addClass("is-progress");
        fe.el.setCssStyles({ width: `${Math.round((fe.done / Math.max(1, fe.total)) * 100)}%` });
        fe.labelEl.setText(`${fe.total} / ${fe.done} items · ${fe.sizeText}`);
      }
    }
    const frac = p.total ? p.done / p.total : null;
    if (p.phase === "scanning") this.setLive(p.incremental ? "Checking for changes… (incremental)" : p.reason ? `Scanning Drive… (full — ${p.reason})` : "Scanning Drive… (full)", null);
    else if (p.phase === "planning") this.setLive(p.total ? `Comparing files… ${p.done}/${p.total}` : "Comparing files…", frac);
    else { const pc = p.total ? Math.round((p.done / p.total) * 100) : 0; this.setLive(p.total ? `Applying changes… ${p.done}/${p.total} (${pc}%)` : "Applying changes…", frac); }
  }

  /** Walk the Obsidian config dir via the raw adapter (the vault API never lists it) and cache the
   *  allowlisted config files, then re-render so the storage overview includes them. Best-effort:
   *  any listing/stat failure is skipped so the dashboard never breaks on it. */
  private async gatherObsidianConfig(): Promise<void> {
    const adapter = this.app.vault.adapter;
    const cfgDir = this.app.vault.configDir; // not necessarily ".obsidian" — honour the user's setting
    const out: { ext: string; size: number }[] = [];
    const queue = [cfgDir];
    while (queue.length) {
      const dir = queue.shift()!;
      let listing: { files: string[]; folders: string[] };
      try { listing = await adapter.list(dir); } catch { continue; }
      for (const sub of listing.folders) queue.push(sub);
      for (const file of listing.files) {
        if (!isObsidianConfigSyncPath(file, cfgDir)) continue;
        let size = 0;
        try { size = (await adapter.stat(file))?.size ?? 0; } catch { /* ignore a single unreadable file */ }
        const slash = file.lastIndexOf("/"); const dot = file.lastIndexOf(".");
        out.push({ ext: dot > slash ? file.slice(dot + 1).toLowerCase() : "?", size });
      }
    }
    this.configFiles = out;
    this.render();
  }

  private render(): void {
    if (!this.bodyEl) return;
    this.bodyEl.empty();
    const files = this.app.vault.getFiles();

    // ---- aggregate once ----
    const byType = new Map<string, { count: number; size: number }>();
    const byFolder = new Map<string, { count: number; size: number }>();
    const monthly = new Map<string, number>();
    let totalSize = 0;
    for (const f of files) {
      const ext = (f.extension || "?").toLowerCase();
      const size = f.stat.size ?? 0;
      totalSize += size;
      const t = byType.get(ext) ?? { count: 0, size: 0 }; t.count++; t.size += size; byType.set(ext, t);
      const fol = topFolder(f.path);
      const g = byFolder.get(fol) ?? { count: 0, size: 0 }; g.count++; g.size += size; byFolder.set(fol, g);
      const d = new Date(f.stat.mtime);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      monthly.set(key, (monthly.get(key) ?? 0) + 1);
    }

    // Fold in the Obsidian config files (theme, snippets, enabled plugins, hotkeys…) so the type
    // donut and headline counters reflect them too. Kept out of the per-folder treemap/cards on
    // purpose — those drive the "reveal in explorer" and sync-colour logic, which is vault-only.
    for (const c of this.configFiles) {
      totalSize += c.size;
      const t = byType.get(c.ext) ?? { count: 0, size: 0 }; t.count++; t.size += c.size; byType.set(c.ext, t);
    }
    const fileCount = files.length + this.configFiles.length;

    const driveOn = !!(this.cfg.drive && this.cfg.driveEnabled?.());
    this.renderTopRow(fileCount, totalSize, byType);
    this.renderTreemap(byFolder);
    // "Your folders" lives in the main flow only when Drive is off; when Drive is on it moves
    // INTO the Google Drive section (below the status) so its per-folder sync colours sit in context.
    if (!driveOn) this.renderFolderCards(byFolder);
    this.renderActivity(monthly);
    // Recently modified · Pinned · Recently opened — side by side in a 3-column row.
    const cols = this.bodyEl.createDiv({ cls: "pa-fm-3col" });
    this.renderRecent(files, cols.createDiv({ cls: "pa-panel" }));
    this.renderPinned(cols.createDiv({ cls: "pa-panel" }));
    this.renderRecents(cols.createDiv({ cls: "pa-panel" }));
    this.renderDriveSection(byFolder);
  }

  /** OPTIONAL Google Drive (beta) section — only when Drive is enabled AND its config is
   *  present. With Drive off (the default) this is a no-op, so the File Manager stays local. */
  private renderDriveSection(byFolder: Map<string, { count: number; size: number }>): void {
    if (!this.cfg.drive || !this.cfg.driveEnabled?.()) return;
    const drive = this.cfg.drive;
    const sec = this.bodyEl!.createDiv({ cls: "pa-panel pa-fm-drive" });

    const head = sec.createDiv({ cls: "pa-fm-drive-head" });
    head.createSpan({ cls: "pa-panel-title", text: "☁️ google drive " });
    head.createSpan({ cls: "pa-beta-tag", text: "beta" });
    const actions = head.createDiv({ cls: "pa-fm-drive-actions" });
    if (drive.syncNow) {
      // Incremental = fast change-check (skips the full remote scan when nothing changed on Drive,
      // falling back to full automatically); Full = force a complete two-way walk.
      const inc = actions.createEl("button", { cls: "pa-fm-drive-sync", text: "⚡ Incremental" });
      inc.setAttr("title", "Fast sync: checks only what changed on Drive since last time (falls back to a full sync when needed).");
      inc.onclick = () => void this.runDriveSyncFromFileManager(inc, true);
      const full = actions.createEl("button", { cls: "pa-fm-drive-sync", text: "🔄 Full sync" });
      full.setAttr("title", "Full sync: scans every file on both sides. Slower, but the most thorough.");
      full.onclick = () => void this.runDriveSyncFromFileManager(full, false);
    }
    const check = actions.createEl("button", { cls: "pa-fm-drive-open", text: this.driveChecking ? "Checking…" : "🔍 Compare" });
    check.setAttr("title", "Compare your files with Google Drive to see what differs (drive-only, diverged, pending). Read-only — makes no changes.");
    check.setAttr("aria-label", "Compare with Google Drive (read-only, makes no changes)");
    check.disabled = this.driveChecking || this.driveSyncing;
    check.onclick = () => void this.checkDrive(check);
    // Stop button — visible only while a sync runs; asks for confirmation, then stops gracefully.
    const stop = actions.createEl("button", { cls: "pa-fm-drive-stop", text: "⏹ Stop" });
    stop.setAttr("title", "Stop the running sync. It finishes the current file, then stops safely — nothing already synced is undone, and the next sync resumes the rest.");
    stop.onclick = () => new ConfirmModal(
      this.app,
      "Stop the Google Drive sync now? It finishes the current file, then stops. Nothing already synced is undone; the next sync picks up the rest.",
      () => this.cfg.cancelSync?.(),
    ).open();
    this.driveStopBtnEl = stop;
    this.updateStopBtn();
    // Persistent status + folder cards + per-file table (instant, no network) — driven by the
    // last sync + baselines. The folder cards are rendered inside, between the sync-log link
    // and the per-file table (see renderDriveStatus).
    this.renderDriveStatus(sec.createDiv({ cls: "pa-drive-status" }), byFolder);
  }

  /** Set the folder-block header: hourglass while syncing, green check when idle/done. */
  private setFolderSyncLabel(): void {
    if (!this.folderSyncLabelEl) return;
    this.folderSyncLabelEl.removeClasses(["is-syncing", "is-synced"]);
    if (this.isDriveSyncing()) { this.folderSyncLabelEl.addClass("is-syncing"); this.folderSyncLabelEl.setText("⏳ Syncing…"); }
    else { this.folderSyncLabelEl.addClass("is-synced"); this.folderSyncLabelEl.setText("✓ synced"); }
  }

  /** On-demand: walk the Drive folder and enrich the table with drive-only / diverged / remote
   *  statuses, WITHOUT zeroing the persistent card. Compares remote modifiedTime vs the baseline
   *  and local mtime vs the last sync — no downloads. */
  private async checkDrive(btn: HTMLButtonElement): Promise<void> {
    if (this.driveChecking || !this.cfg.drive) return;
    const status = this.cfg.driveStatus?.();
    if (!status) return;
    this.driveChecking = true;
    btn.disabled = true;
    btn.setText("Checking…");
    try {
      const token = await this.cfg.drive.getToken();
      if (!token) { new Notice("Connect Google Drive first."); return; }
      const tree = await walkRemoteTree(token, this.cfg.drive.driveFolderId() || "root");
      const localByPath = new Map(status.files.map((f) => [f.path, f]));
      const merged: CheckedFile[] = [];
      for (const f of status.files) {
        const rf = tree.files.get(f.path);
        if (!rf) { merged.push({ path: f.path, cstatus: "local", mtime: f.mtime, at: f.at }); continue; }
        const remoteChanged = f.at ? rf.modifiedTime !== f.at : true;
        const localChanged = f.at ? f.mtime > Date.parse(f.at) : true;
        let cstatus: CheckStatus;
        if (f.status === "local") cstatus = "diverged"; // exists both sides but never synced
        else if (localChanged && remoteChanged) cstatus = "diverged";
        else if (remoteChanged) cstatus = "remote";
        else if (localChanged) cstatus = "pending";
        else cstatus = "synced";
        merged.push({ path: f.path, cstatus, mtime: f.mtime, at: f.at });
      }
      for (const [path, rf] of tree.files) {
        if (!localByPath.has(path)) merged.push({ path, cstatus: "drive", mtime: 0, at: rf.modifiedTime });
      }
      this.driveCheck = { files: merged, at: Date.now() };
      new Notice("Drive check complete.");
      this.render();
    } catch (e) {
      new Notice(`Drive check failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.driveChecking = false;
    }
  }

  /** Open a synced file by its Drive-relative path (resolves through the mirror-folder base). */
  private openDriveFile(relPath: string): void {
    const base = this.cfg.drive?.mirrorDir() === "" ? "" : normalizePath(this.cfg.drive?.mirrorDir() ?? "");
    const full = normalizePath(base ? `${base}/${relPath}` : relPath);
    const f = this.app.vault.getAbstractFileByPath(full);
    if (f instanceof TFile) void this.app.workspace.getLeaf(false).openFile(f);
  }

  /** Instant Drive status card: last sync, honest %, clickable category pills (with per-file
   *  drill-down), a live "Syncing…" line, and a persistent per-file table — no network. */
  private renderDriveStatus(el: HTMLElement, byFolder: Map<string, { count: number; size: number }>): void {
    const info = this.cfg.driveStatus?.();
    if (!info) return;
    const { last, inScope, files, logPath } = info;

    const scope = last?.scope ?? (this.cfg.drive?.mirrorDir() ? this.cfg.drive.mirrorDir() : "whole vault");

    // Authoritative per-category counts (NOT the capped issues list). The issues list only
    // supplies the file NAMES shown when a pill is expanded.
    const held = last?.blocked ?? 0;
    const errs = last?.errorCount ?? 0;
    const skip = last?.skippedBinary ?? 0;
    const conf = last?.conflicted ?? 0;
    const del = (last?.deletedLocal ?? 0) + (last?.deletedRemote ?? 0);
    const attention = held + errs + skip + conf;         // files not fully in sync
    const synced = Math.max(0, inScope - attention);
    const pct = inScope ? Math.round((synced / inScope) * 100) : 0;

    // Header: when + an HONEST % (drops below 100 whenever anything needs attention).
    const hdr = el.createDiv({ cls: "pa-drive-status-row" });
    hdr.createSpan({ cls: "pa-drive-status-when", text: last ? `Last sync ${relTime(Date.parse(last.time))}` : "Not synced yet" });
    hdr.createSpan({ cls: "pa-drive-status-pct", text: `${pct}% in sync` });

    // Live progress line + bar — filled while a sync runs (updated per phase from onProgress).
    const syncing = this.isDriveSyncing();
    this.driveLiveEl = el.createDiv({ cls: `pa-drive-live${syncing ? " on" : ""}` });
    if (syncing) this.driveLiveEl.setText("Syncing…");
    const liveBarTrack = el.createDiv({ cls: `pa-drive-live-track${syncing ? " on" : ""}` });
    this.driveLiveBarEl = liveBarTrack.createDiv({ cls: "pa-drive-live-fill" });

    // Multi-colour stacked bar (point 3): synced + held + errors + skipped + conflicts.
    const segs: Array<[number, string]> = [
      [synced, "#14b8a6"], [held, "#a855f7"], [errs, "#e11d48"], [skip, "#0ea5e9"], [conf, "#f59e0b"],
    ];
    const denom = Math.max(1, synced + attention);
    const bar = el.createDiv({ cls: "pa-drive-bar pa-drive-bar-stacked" });
    for (const [n, color] of segs) {
      if (n <= 0) continue;
      const s = bar.createDiv({ cls: "pa-drive-bar-seg" });
      s.style.width = `${(n / denom) * 100}%`;
      s.style.background = color;
    }
    const scopeLine = el.createDiv({ cls: "pa-drive-muted pa-drive-scopeline" });
    scopeLine.createSpan({ text: `${synced} of ${inScope} files in sync · scope: ${scope}` });
    // Subtle "!" when the in-scope count is below the vault's total — a few files are excluded
    // from sync on purpose; hovering explains why so the mismatch isn't alarming.
    const totalVault = this.app.vault.getFiles().length;
    if (totalVault > inScope) {
      const excluded = totalVault - inScope;
      const info = scopeLine.createSpan({ cls: "pa-drive-scopenote", text: "!" });
      const why = `${excluded} file${excluded === 1 ? "" : "s"} are intentionally left out of sync: Momentum's own logs, ` +
        `the task-list mirrors, and — while Google Tasks sync is on — your task notes (kept in sync by Google Tasks instead).`;
      info.setAttr("aria-label", why);
      setTooltip(info, why, { placement: "top" });
      info.onclick = () => new Notice(why, 8000); // click always shows it, even if hover tooltip is flaky
    }

    if (last) {
      // Clickable category pills. The "attention" ones (with a category) expand a per-file list.
      const pills = el.createDiv({ cls: "pa-drive-pills" });
      const detail = el.createDiv({ cls: "pa-drive-catfiles" });
      let openCat: DriveIssueCategory | null = null;
      const pillByCat: Partial<Record<DriveIssueCategory, HTMLElement>> = {};

      const renderCat = (cat: DriveIssueCategory, label: string): void => {
        detail.empty();
        const rows = (last.issues || []).filter((i) => i.category === cat);
        detail.createDiv({
          cls: "pa-drive-catfiles-head",
          text: rows.length ? `${label}: ${rows.length} file${rows.length === 1 ? "" : "s"}` : `${label}: no per-file detail recorded`,
        });
        for (const it of rows) {
          const r = detail.createDiv({ cls: "pa-drive-catfile" });
          const a = r.createEl("a", { cls: "pa-drive-catfile-path", text: it.path, href: "#" });
          a.onclick = (e) => { e.preventDefault(); this.openDriveFile(it.path); };
          r.createSpan({ cls: "pa-drive-catfile-reason", text: it.reason });
        }
        if (last.issuesTotal > last.issues.length) {
          detail.createDiv({ cls: "pa-drive-muted", text: "(list capped — see full sync log for the rest.)" });
        }
      };

      const pill = (glyph: string, count: number, label: string, color: string, cat?: DriveIssueCategory) => {
        const p = pills.createSpan({ cls: `pa-drive-pill${count > 0 ? " hot" : ""}${cat && count > 0 ? " pa-clickable" : ""}` });
        if (count > 0) p.style.setProperty("--pill", color);
        p.createSpan({ cls: "pa-drive-pill-n", text: `${glyph} ${count}` });
        p.createSpan({ cls: "pa-drive-pill-l", text: label });
        if (cat) {
          pillByCat[cat] = p;
          if (count > 0) {
            p.onclick = () => {
              if (openCat === cat) { openCat = null; detail.empty(); p.removeClass("active"); return; }
              for (const el2 of Object.values(pillByCat)) el2?.removeClass("active");
              openCat = cat; p.addClass("active"); renderCat(cat, label);
            };
          }
        }
      };
      pill("↑", last.pushed, "pushed", "#3b82f6");
      pill("↓", last.pulled, "pulled", "#16a34a");
      pill("⇄", last.merged, "merged", ACCENT);
      pill("⚠", conf, "conflicts", "#f59e0b", "conflict");
      pill("🗑", del, "deleted", "#ef4444", "deleted");
      pill("⛔", held, "held", "#a855f7", "held");
      pill("⊘", skip, "skipped", "#0ea5e9", "skipped");
      pill("✕", errs, "errors", "#e11d48", "error");

      const logLine = el.createDiv({ cls: "pa-drive-muted pa-drive-loglink" });
      const link = logLine.createEl("a", { text: "Open full sync log ↗", href: "#" });
      link.onclick = (e) => {
        e.preventDefault();
        const f = this.app.vault.getAbstractFileByPath(logPath);
        if (f instanceof TFile) void this.app.workspace.getLeaf(false).openFile(f);
        else new Notice("No sync log yet.");
      };
    }

    // "Your folders" block: sits between the sync log link and the per-file table. Colour-coded
    // per folder, with a Syncing/synced header, and advanced live during a sync.
    const foldersWrap = el.createDiv({ cls: "pa-fm-drive-folders" });
    this.folderSyncLabelEl = foldersWrap.createDiv({ cls: "pa-fm-drive-folders-label" });
    this.setFolderSyncLabel();
    this.renderFolderCards(byFolder, foldersWrap);

    // ---- Per-file table (persistent; enriched by "Check drive" when available) ----
    const STMETA: Record<CheckStatus, { label: string; cls: string }> = {
      synced:   { label: "✓ Synced",      cls: "is-synced" },
      pending:  { label: "● Pending",     cls: "is-pending" },
      diverged: { label: "⚠ Diverged",    cls: "is-diverged" },
      remote:   { label: "↓ Drive newer", cls: "is-remote" },
      local:    { label: "💾 Local only",  cls: "is-local" },
      drive:    { label: "☁ Drive only",   cls: "is-drive" },
    };
    // Fresh check (drive-only/diverged/…) if available; else baseline-derived (synced/local + pending).
    // "Pending" = genuinely modified SINCE THE LAST SYNC. Compare the local mtime to the last
    // sync time — NOT to the baseline's remote modifiedTime. The remote time is a different clock
    // (when Drive recorded the file); any pulled/imported file has a newer local mtime even when
    // its content is byte-identical to Drive, which used to flag hundreds of in-sync files as
    // "pending". A file untouched since the last sync is synced; one edited after it is pending.
    const lastSyncMs = this.driveCheck ? 0 : (last ? Date.parse(last.time) : 0);
    const rows0: CheckedFile[] = this.driveCheck
      ? this.driveCheck.files
      : files.map((f) => {
          const pending = f.status === "synced" && lastSyncMs > 0 && f.mtime > lastSyncMs;
          const cstatus: CheckStatus = f.status === "local" ? "local" : pending ? "pending" : "synced";
          return { path: f.path, cstatus, mtime: f.mtime, at: f.at };
        });

    const wrap = el.createDiv({ cls: "pa-drive-table-wrap" });
    wrap.createDiv({
      cls: "pa-drive-muted",
      text: this.driveCheck
        ? `Checked Drive ${relTime(this.driveCheck.at)} — live status (drive-only & diverged included).`
        : "Showing last-sync status. Use \"Check drive\" for drive-only / diverged.",
    });
    const controls = wrap.createDiv({ cls: "pa-drive-table-controls" });
    const search = controls.createEl("input", { cls: "pa-drive-search", type: "text", placeholder: "Search files…" });
    let filter: "all" | CheckStatus = "all";
    let query = "";
    const chipRow = controls.createDiv({ cls: "pa-drive-filterchips" });
    const chips: Record<string, HTMLElement> = {};
    const count = (s: CheckStatus) => rows0.filter((r) => r.cstatus === s).length;
    const mkChip = (key: "all" | CheckStatus, label: string) => {
      const c = chipRow.createEl("button", { cls: "pa-drive-filterchip", text: label });
      c.onclick = () => { filter = key; for (const k in chips) chips[k].toggleClass("active", k === key); renderRows(); };
      chips[key] = c;
    };
    mkChip("all", `All (${rows0.length})`);
    for (const s of ["synced", "pending", "diverged", "remote", "local", "drive"] as CheckStatus[]) {
      const n = count(s);
      if (n > 0) mkChip(s, `${STMETA[s].label} (${n})`);
    }
    chips.all.addClass("active");

    const listEl = wrap.createDiv({ cls: "pa-drive-table" });
    const base = this.cfg.drive?.mirrorDir() === "" ? "" : normalizePath(this.cfg.drive?.mirrorDir() ?? "");
    const CAP = 400;
    const renderRows = (): void => {
      listEl.empty();
      let rows = rows0;
      if (filter !== "all") rows = rows.filter((r) => r.cstatus === filter);
      if (query) rows = rows.filter((r) => r.path.toLowerCase().includes(query));
      const head = listEl.createDiv({ cls: "pa-drive-trow pa-drive-thead" });
      head.createSpan({ cls: "pa-drive-tname", text: "File" });
      head.createSpan({ cls: "pa-drive-tstatus", text: "Status" });
      head.createSpan({ cls: "pa-drive-twhen", text: "Modified" });
      head.createSpan({ cls: "pa-drive-twhen", text: "Synced" });
      if (rows.length === 0) { listEl.createDiv({ cls: "pa-drive-muted", text: "(none)" }); return; }
      for (const f of rows.slice(0, CAP)) {
        const r = listEl.createDiv({ cls: "pa-drive-trow" });
        if (f.cstatus === "pending" || f.cstatus === "diverged") r.addClass("pa-drive-pending-row");
        const name = r.createEl("a", { cls: "pa-drive-tname", text: f.path, href: "#" });
        name.onclick = (e) => {
          e.preventDefault();
          const full = normalizePath(base ? `${base}/${f.path}` : f.path);
          const file = this.app.vault.getAbstractFileByPath(full);
          if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
        };
        const meta = STMETA[f.cstatus];
        r.createSpan({ cls: `pa-drive-tstatus ${meta.cls}`, text: meta.label });
        r.createSpan({ cls: "pa-drive-twhen", text: f.mtime ? relTime(f.mtime) : "—" });
        r.createSpan({ cls: "pa-drive-twhen", text: f.at ? relTime(Date.parse(f.at)) : "—" });
      }
      if (rows.length > CAP) listEl.createDiv({ cls: "pa-drive-muted", text: `… and ${rows.length - CAP} more (use search to narrow).` });
    };
    search.oninput = () => { query = search.value.toLowerCase(); renderRows(); };
    renderRows();
  }

  /** Trigger a Drive sync from the File Manager, showing a clockwise-filling clock on the mirror
   *  folder card (or beside the button) as it progresses. */
  private async runDriveSyncFromFileManager(btn: HTMLButtonElement, incremental?: boolean): Promise<void> {
    if (this.isDriveSyncing() || !this.cfg.drive?.syncNow) return;
    btn.disabled = true;
    btn.addClass("is-syncing");
    btn.setText("⏳ Syncing…");

    // Prefer overlaying the clock on the mirror folder card; fall back to beside the button.
    const host = this.mirrorCardEl
      ? this.mirrorCardEl.createDiv({ cls: "pa-clock-overlay" })
      : btn.parentElement!.createSpan({ cls: "pa-clock-inline" });
    const clock = drawClockProgress(host, this.mirrorCardEl ? 48 : 22);

    // The live line/bar/folder-fills + the final re-render are driven by applyDriveProgress
    // through the plugin's progress feed (so any sync updates them). Here we only own the clock
    // overlay and the button state.
    try {
      await this.cfg.drive.syncNow((p) => clock.update(p.total ? p.done / p.total : 0.15), incremental);
      clock.update(1);
    } catch (e) {
      new Notice(`Drive sync failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      window.setTimeout(() => host.remove(), 350);
    }
  }

  // ---- top row: storage ring + type donut + headline counters ------------------------
  private renderTopRow(fileCount: number, totalSize: number, byType: Map<string, { count: number; size: number }>): void {
    const sec = this.bodyEl!.createDiv({ cls: "pa-panel" });
    sec.createDiv({ cls: "pa-panel-title", text: "Storage overview" });
    const row = sec.createDiv({ cls: "pa-quick-toprow" });

    // Ring: not a real disk quota (local vault), so show file count in the ring center with a
    // full ring — the headline is the total size next to it.
    const ringWrap = row.createDiv();
    drawRing(ringWrap, 100, PALETTE[1], humanSize(totalSize), 96);

    // Donut of bytes by type (top 7 + "other").
    const types = [...byType.entries()].sort((a, b) => b[1].size - a[1].size);
    const top = types.slice(0, 7);
    const otherSize = types.slice(7).reduce((s, [, v]) => s + v.size, 0);
    const segments = top.map(([ext, v], i) => ({ label: ext, value: v.size, color: PALETTE[i % PALETTE.length] }));
    if (otherSize > 0) segments.push({ label: "other", value: otherSize, color: "#9ca3af" });
    const donutWrap = row.createDiv();
    drawDonut(donutWrap, segments, 120, humanSize, () => `${fileCount}`);

    const counters = row.createDiv({ cls: "pa-quick-counters" });
    const stat = (label: string, value: string) => {
      const c = counters.createDiv({ cls: "pa-stat" });
      c.createDiv({ cls: "pa-stat-value", text: value });
      c.createDiv({ cls: "pa-stat-label", text: label });
    };
    stat("Files", fmtNumber(fileCount));
    stat("Total size", humanSize(totalSize));
    stat("File types", String(byType.size));
    stat("Notes", fmtNumber(this.app.vault.getMarkdownFiles().length));

    // Mobile tip: a big first sync can outlast the phone's screen timeout, and a locked screen
    // can suspend the sync mid-run. Tell users how to keep the screen awake until it finishes.
    const note = sec.createDiv({ cls: "pa-storage-note" });
    note.createEl("strong", { text: "Big sync on mobile? " });
    note.createSpan({ text: "Keep the screen on so it can finish — on Android, use the caffeine app; on iphone, set auto-lock to never in settings → display & brightness. Turn it back afterwards." });
  }

  // ---- treemap by top-level folder (WinDirStat style) --------------------------------
  private renderTreemap(byFolder: Map<string, { count: number; size: number }>): void {
    const sec = this.bodyEl!.createDiv({ cls: "pa-panel" });
    sec.createDiv({ cls: "pa-panel-title", text: "Space by folder" });
    const tiles = [...byFolder.entries()]
      .sort((a, b) => b[1].size - a[1].size)
      .map(([folder, v], i) => ({
        label: `${folder} · ${humanSize(v.size)}`,
        value: v.size,
        color: PALETTE[i % PALETTE.length],
        onClick: () => this.openFolder(folder),
      }));
    drawTreemap(sec, tiles, 240);
  }

  // ---- "Your Folders" cards ----------------------------------------------------------
  private renderFolderCards(byFolder: Map<string, { count: number; size: number }>, container?: HTMLElement): void {
    // Render into the given container (the Drive section) or, when Drive is off, a standalone panel.
    let grid: HTMLElement;
    if (container) {
      grid = container.createDiv({ cls: "pa-quick-grid" });
    } else {
      const sec = this.bodyEl!.createDiv({ cls: "pa-panel" });
      sec.createDiv({ cls: "pa-panel-title", text: "Your folders" });
      grid = sec.createDiv({ cls: "pa-quick-grid" });
    }
    const folders = [...byFolder.entries()].sort((a, b) => b[1].count - a[1].count);
    const mirror = this.cfg.driveEnabled?.() ? normalizePath(this.cfg.drive?.mirrorDir() ?? "") : "";
    this.mirrorCardEl = null;
    // Per-folder Drive sync status (green = fully synced, yellow = has differences, red = error),
    // shown as a fill behind each card that a running sync advances (see runDriveSyncFromFileManager).
    const fsync = this.cfg.driveEnabled?.() ? this.computeFolderSync()
      : new Map<string, { total: number; synced: number; error: boolean }>();
    this.folderFills = new Map();
    for (const [folder, v] of folders) {
      const card = grid.createDiv({ cls: "pa-quick-card pa-clickable" });
      const st = fsync.get(folder);
      const iconEl = card.createDiv({ cls: "pa-quick-card-icon" });
      setIcon(iconEl, "folder");
      card.createDiv({ cls: "pa-quick-card-name", text: folder });
      // Legend: for a synced folder show "local / drive items" (how many of the folder's files
      // have reached Drive); otherwise the plain local count.
      const sizeText = humanSize(v.size);
      const labelEl = card.createDiv({ cls: "pa-stat-label" });
      if (st && st.total > 0) {
        labelEl.setText(`${st.total} / ${st.synced} items · ${sizeText}`);
        const cls = st.error ? "is-red" : st.synced < st.total ? "is-yellow" : "is-green";
        const fill = card.createDiv({ cls: `pa-quick-card-fill ${cls}` });
        fill.setCssStyles({ width: `${Math.round((st.synced / st.total) * 100)}%` });
        this.folderFills.set(folder, { el: fill, labelEl, total: st.total, done: 0, sizeText });
        card.setAttr("title", st.error
          ? "Google Drive: this folder had a sync error"
          : st.synced < st.total ? `Google Drive: ${st.synced} of ${st.total} files synced`
          : "Google Drive: fully in sync");
      } else {
        labelEl.setText(`${v.count} items · ${sizeText}`);
      }
      card.onclick = () => this.openFolder(folder);
      if (mirror && normalizePath(folder) === mirror) this.mirrorCardEl = card;
    }
  }

  /** Aggregate the Drive per-file status into per-top-folder counts, so each "Your folders" card
   *  can show whether that folder is fully synced (green), has differences (yellow) or errored
   *  (red). Derived from the instant status (last sync + baselines) — no network. */
  private computeFolderSync(): Map<string, { total: number; synced: number; error: boolean }> {
    const out = new Map<string, { total: number; synced: number; error: boolean }>();
    const info = this.cfg.driveStatus?.();
    if (!info) return out;
    const bump = (folder: string) => {
      let e = out.get(folder);
      if (!e) { e = { total: 0, synced: 0, error: false }; out.set(folder, e); }
      return e;
    };
    for (const f of info.files) { const e = bump(topFolder(f.path)); e.total++; if (f.status === "synced") e.synced++; }
    for (const it of info.last?.issues ?? []) { if (it.category === "error") bump(topFolder(it.path)).error = true; }
    return out;
  }

  // ---- activity chart: files modified per month (last 12) ----------------------------
  private renderActivity(monthly: Map<string, number>): void {
    const sec = this.bodyEl!.createDiv({ cls: "pa-panel" });
    sec.createDiv({ cls: "pa-panel-title", text: "Activity — files modified per month" });
    const labels: string[] = [];
    const values: Array<number | null> = [];
    const now = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      labels.push(wordsDate(d, { month: "short" }));
      values.push(monthly.get(key) ?? 0);
    }
    drawLineChart(sec, labels, [{ name: "Modified", color: PALETTE[1], values }], { height: 200 });
  }

  // ---- recently modified -------------------------------------------------------------
  private renderRecent(files: TFile[], sec: HTMLElement): void {
    sec.createDiv({ cls: "pa-panel-title", text: "Recently modified" });
    const recent = files.slice().sort((a, b) => b.stat.mtime - a.stat.mtime).slice(0, 8);
    const list = sec.createDiv({ cls: "pa-quick-list" });
    for (const f of recent) {
      const row = list.createDiv({ cls: "pa-quick-listrow" });
      const name = row.createEl("a", { cls: "pa-quick-listname", text: f.name, href: "#" });
      name.onclick = (e) => { e.preventDefault(); void this.app.workspace.getLeaf(false).openFile(f); };
      row.createSpan({ cls: "pa-quick-listmeta", text: `${humanSize(f.stat.size ?? 0)} · ${relTime(f.stat.mtime)}` });
    }
  }

  private renderPinned(sec: HTMLElement): void {
    sec.createDiv({ cls: "pa-panel-title", text: "📌 Pinned" });
    const pins = this.cfg.getPins();
    if (pins.length === 0) {
      sec.createEl("p", { cls: "pa-quick-muted", text: "Nothing pinned yet. Open a file and click 📌 in the recents list." });
      return;
    }
    const grid = sec.createDiv({ cls: "pa-quick-grid" });
    for (const path of pins) {
      const file = this.app.vault.getAbstractFileByPath(path);
      const card = grid.createDiv({ cls: "pa-quick-card" });
      const stale = !(file instanceof TFile);
      const iconEl = card.createDiv({ cls: "pa-quick-card-icon" });
      setIcon(iconEl, stale ? "alert-triangle" : "file-text");
      card.createDiv({ cls: "pa-quick-card-name", text: path.split("/").pop() ?? path });
      if (stale) { card.addClass("stale"); card.title = "File not found (moved/deleted). Click to unpin."; card.onclick = () => void this.togglePin(path); }
      else card.onclick = () => { if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file); };
      const unpin = card.createEl("button", { cls: "pa-quick-unpin", text: "×" });
      unpin.title = "Unpin (doesn't delete the file)";
      unpin.onclick = (e) => { e.stopPropagation(); void this.togglePin(path); };
    }
  }

  private renderRecents(sec: HTMLElement): void {
    sec.createDiv({ cls: "pa-panel-title", text: "🕘 Recently opened" });
    const recents = this.app.workspace.getLastOpenFiles().slice(0, 12);
    if (recents.length === 0) { sec.createEl("p", { cls: "pa-quick-muted", text: "No recent files." }); return; }
    const pins = new Set(this.cfg.getPins());
    const list = sec.createDiv({ cls: "pa-quick-list" });
    for (const path of recents) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) continue;
      const row = list.createDiv({ cls: "pa-quick-listrow" });
      const name = row.createEl("a", { cls: "pa-quick-listname", text: file.basename, href: "#" });
      name.onclick = (e) => { e.preventDefault(); void this.app.workspace.getLeaf(false).openFile(file); };
      row.createSpan({ cls: "pa-quick-listmeta", text: relTime(file.stat.mtime) });
      const pin = row.createEl("button", { cls: "pa-quick-pin", text: pins.has(path) ? "📌" : "📍" });
      pin.title = pins.has(path) ? "Unpin" : "Pin";
      pin.onclick = () => void this.togglePin(path);
    }
  }

  /** Reveal a folder in Obsidian's native file explorer (expands + highlights it). */
  private openFolder(folder: string): void {
    if (folder.startsWith("/")) return; // vault root — nothing to reveal
    const f = this.app.vault.getAbstractFileByPath(folder);
    if (!(f instanceof TFolder)) return;

    // Preferred: the built-in File Explorer's revealInFolder — expands the tree to this folder
    // and highlights it, without opening any file. internalPlugins is not in the public typings.
    const internal = (this.app as unknown as {
      internalPlugins?: { getPluginById?: (id: string) => { instance?: { revealInFolder?: (f: TFolder) => void } } | undefined };
    }).internalPlugins;
    const instance = internal?.getPluginById?.("file-explorer")?.instance;
    if (instance?.revealInFolder) {
      const leaves = this.app.workspace.getLeavesOfType("file-explorer");
      if (leaves.length) void this.app.workspace.revealLeaf(leaves[0]);
      instance.revealInFolder(f);
      return;
    }
    // Fallback: at least surface the folder name so the click isn't silently dead.
    new Notice(`Folder: ${folder} (${f.children.length} items)`);
  }

  private async togglePin(path: string): Promise<void> {
    const pins = this.cfg.getPins().slice();
    const i = pins.indexOf(path);
    if (i >= 0) pins.splice(i, 1); else pins.push(path);
    await this.cfg.setPins(pins);
    this.render();
  }
}
