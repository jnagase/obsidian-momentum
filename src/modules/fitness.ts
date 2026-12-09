import { t as tx, tn } from "../i18n";
import { PAContext } from "../context";
import { Exercise, ExerciseKind, Split, Workout, WorkoutExercise, DEFAULT_SPLITS } from "../types";
import { ConfirmModal, FieldSpec, FormModal, toast, appendSidebarBtn } from "../ui";
import { todayLocal, ymd, dayTick } from "../util";
import { fmtNumber, fmtUpTo, numericDate, wordsDate } from "../locale";
import { drawRing, drawLineChart, LineSeries } from "../charts";
import { computePace } from "../data";
import { weightUnit, kgToDisplay, displayToKg } from "../loaders";
import { ACCENT, ACCENT_ALT } from "../palette";
import { healthSource } from "../healthSource";

const SERIES_COLORS = [ACCENT, "#f59e0b", "#16a34a", "#3b82f6", "#ec4899", "#0ea5e9", "#ef4444", "#10b981", ACCENT_ALT];

/** Renders the Fitness page: monthly rings, workout plan, stats, calendar, weight progress and an active-workout flow. */
export class FitnessModule {
  private ctx: PAContext;
  private selectedSplit: string | null = null; // open workout (edit mode)
  private workoutActive = false;                // timer running / logging session
  private selectedDate: string | null = null;  // calendar day detail
  private weightSplit = "A";                    // weight-progress chart
  private startTime: number | null = null;
  private pastDuration = 0;             // session duration (min) for the no-timer "log for a past date" flow
  private checked = new Set<string>();
  private timerId: number | null = null;
  private timerEl: HTMLElement | null = null;
  private calMonth: number;
  private calYear: number;

  constructor(ctx: PAContext) {
    this.ctx = ctx;
    const now = new Date();
    this.calMonth = now.getMonth();
    this.calYear = now.getFullYear();
    this.selectedDate = todayLocal(); // show today's log by default
  }

  // Weight unit helpers (storage is always kg; these convert for display/input only).
  private wUnit(): string { return weightUnit(this.ctx.config.unitSystem); }
  private wShow(kg: number): number { return kgToDisplay(kg, this.ctx.config.unitSystem); }
  private wStore(v: number): number { return displayToKg(v, this.ctx.config.unitSystem); }

  destroy(): void { this.stopTimer(); }
  private stopTimer(): void { if (this.timerId != null) { window.clearInterval(this.timerId); this.timerId = null; } }

  private getSplits(): Split[] {
    const map = new Map<string, Split>();
    DEFAULT_SPLITS.forEach((s) => map.set(s.id, { ...s }));
    this.ctx.store.loadSplits().forEach((s) => map.set(s.id, s));
    this.ctx.config.customSplits.forEach((s) => map.set(s.id, s));
    return Array.from(map.values());
  }

  render(root: HTMLElement): void {
    this.stopTimer();
    root.empty();

    const exercises = this.ctx.store.loadExercises();
    const workouts = this.ctx.store.loadWorkouts();
    const gymLog = new Set(workouts.map((w) => w.date));

    this.renderHeader(root, workouts);
    this.renderStats(root, workouts, gymLog);

    const cols = root.createDiv({ cls: "pa-two-col" });
    this.renderCalendar(cols, workouts);
    this.renderBodyWeight(cols);
    this.renderWeightProgress(cols, exercises, workouts);
    this.renderSleepChart(cols);

    this.renderWorkoutPlan(root, exercises);
    if (this.selectedSplit) this.renderWorkoutEditor(root, exercises);

    if (this.selectedDate) this.renderDayDetail(root, workouts);
  }

  // ---- Header with 3 monthly rings ----
  private renderHeader(root: HTMLElement, workouts: Workout[]): void {
    const head = root.createDiv({ cls: "pa-ht-header" });
    const left = head.createDiv();
    left.createDiv({ text: tx("fitness.title"), cls: "pa-h1" });
    left.createDiv({ text: tx("fitness.subtitle"), cls: "pa-muted" });
    appendSidebarBtn(left, this.ctx.openSidePanel);

    const rings = head.createDiv({ cls: "pa-ht-rings" });
    const now = new Date();
    for (let m = 2; m >= 0; m--) {
      const d = new Date(now.getFullYear(), now.getMonth() - m, 1);
      const y = d.getFullYear();
      const mon = d.getMonth();
      const prefix = `${y}-${String(mon + 1).padStart(2, "0")}`;
      const isCurrent = m === 0;
      const daysElapsed = isCurrent ? now.getDate() : new Date(y, mon + 1, 0).getDate();
      const workoutDays = new Set(workouts.filter((w) => w.date.startsWith(prefix)).map((w) => w.date)).size;
      const pct = daysElapsed ? Math.round((workoutDays / daysElapsed) * 100) : 0;
      const color = pct >= 70 ? "#16a34a" : pct >= 30 ? ACCENT : "#d97706";
      drawRing(rings, pct, color, tx("fitness.ringLabel", { month: wordsDate(d, { month: "short" }), year: String(y).slice(2), done: workoutDays, days: daysElapsed }), 58);
    }
  }

  // ---- Workout plan cards ----
  private renderWorkoutPlan(root: HTMLElement, exercises: Exercise[]): void {
    const splits = this.getSplits();
    const panel = root.createDiv({ cls: "pa-panel" });
    panel.createEl("h3", { text: tx("fitness.planTitle", { n: splits.length }), cls: "pa-panel-title" });

    const grid = panel.createDiv({ cls: "pa-plan-grid" });
    splits.forEach((s) => {
      const exs = exercises.filter((e) => e.split === s.id);
      const card = grid.createDiv({ cls: "pa-plan-card pa-clickable" + (this.selectedSplit === s.id ? " on" : "") });
      card.onclick = () => {
        if (this.selectedSplit === s.id) { this.endWorkout(); }
        else { this.selectedSplit = s.id; this.weightSplit = s.id; this.workoutActive = false; this.startTime = null; this.checked.clear(); }
        this.ctx.refresh();
      };
      const ch = card.createDiv({ cls: "pa-plan-head" });
      ch.createSpan({ text: tx("fitness.planCard", { id: s.id, name: s.name, n: exs.length }), cls: "pa-plan-title" });
      const listEl = card.createDiv({ cls: "pa-plan-list" });
      if (!exs.length) listEl.createDiv({ cls: "pa-muted", text: tx("fitness.noExercises") });
      else exs.forEach((ex) => listEl.createDiv({ cls: "pa-plan-ex", text: `${ex.name} — ${ex.sets}${ex.weight ? ` · ${fmtUpTo(this.wShow(ex.weight), 1)}${this.wUnit()}` : ""}` }));
    });
  }

  private endWorkout(): void { this.stopTimer(); this.selectedSplit = null; this.workoutActive = false; this.startTime = null; this.pastDuration = 0; this.checked.clear(); }

  // ---- Stats ----
  private renderStats(root: HTMLElement, workouts: Workout[], gymLog: Set<string>): void {
    const total = workouts.length;
    const last = workouts.length ? workouts[workouts.length - 1].date : "—";
    let streak = 0;
    for (let i = 0; i < 60; i++) { const d = new Date(); d.setDate(d.getDate() - i); if (gymLog.has(ymd(d))) streak++; else if (i > 0) break; }
    const durations = workouts.map((w) => w.duration).filter((d) => d > 0);
    const avg = durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0;

    const row = root.createDiv({ cls: "pa-stats-row" });
    const stat = (label: string, value: string) => {
      const c = row.createDiv({ cls: "pa-stat" });
      c.createDiv({ text: value, cls: "pa-stat-value" });
      c.createDiv({ text: label, cls: "pa-stat-label" });
    };
    stat(tx("fitness.statSessions"), String(total));
    stat(tx("fitness.statStreak"), String(streak));
    stat(tx("fitness.statAvgMin"), fmtNumber(avg));
    stat(tx("fitness.statLast"), last !== "—" ? dayTick(last) : "—");
  }

  // ---- Calendar ----
  /** A small emoji for a workout, from its name (watch names come localized, e.g. "Caminhada"). */
  private workoutEmoji(name: string): string {
    const n = name.toLowerCase();
    const map: [RegExp, string][] = [
      [/camin|walk|hik|trilh/, "🚶"], [/corr|run|esteira|treadmill|jog/, "🏃"],
      [/bik|cicl|bicic|spin/, "🚴"], [/nata|swim|pisc/, "🏊"], [/pilat|yoga|along|stretch/, "🧘"],
      [/fute|soccer|football/, "⚽"], [/tênis|tenis|tennis|padel|beach/, "🎾"], [/basq|basket/, "🏀"],
      [/danc|danç/, "💃"], [/for[çc]a|strength|weight|muscula|gym|hiit|crossfit/, "🏋️"],
    ];
    for (const [re, e] of map) if (re.test(n)) return e;
    return "💪";
  }

  /** "1h50" / "45m". */
  private fmtMinutes(min: number): string {
    const m = Math.round(min);
    return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}` : `${m}m`;
  }

  private renderCalendar(root: HTMLElement, workouts: Workout[]): void {
    const byDay = new Map<string, Workout[]>();
    workouts.forEach((w) => {
      const arr = byDay.get(w.date) || [];
      arr.push(w);
      byDay.set(w.date, arr);
    });

    const card = root.createDiv({ cls: "pa-panel" });
    card.createEl("h3", { text: tx("fitness.calendar"), cls: "pa-panel-title" });
    const header = card.createDiv({ cls: "pa-cal-head" });
    const prev = header.createEl("button", { text: "←", cls: "pa-icon-btn" });
    header.createSpan({ text: wordsDate(new Date(this.calYear, this.calMonth, 1), { month: "long", year: "numeric" }), cls: "pa-cal-title" });
    const next = header.createEl("button", { text: "→", cls: "pa-icon-btn" });
    prev.onclick = () => { this.calMonth--; if (this.calMonth < 0) { this.calMonth = 11; this.calYear--; } this.ctx.refresh(); };
    next.onclick = () => { this.calMonth++; if (this.calMonth > 11) { this.calMonth = 0; this.calYear++; } this.ctx.refresh(); };

    const dow = card.createDiv({ cls: "pa-cal-dow-row" });
    // 4 Jan 2026 is a Sunday: the week's short day names in the texts' language.
    for (let i = 0; i < 7; i++) dow.createDiv({ text: wordsDate(new Date(2026, 0, 4 + i), { weekday: "short" }), cls: "pa-cal-dow" });
    const days = card.createDiv({ cls: "pa-cal-grid pa-cal-days" });
    const firstDow = new Date(this.calYear, this.calMonth, 1).getDay();
    const daysInMonth = new Date(this.calYear, this.calMonth + 1, 0).getDate();
    for (let i = 0; i < firstDow; i++) days.createDiv({ cls: "pa-cal-cell empty" });
    const today = todayLocal();
    for (let day = 1; day <= daysInMonth; day++) {
      const ds = `${this.calYear}-${String(this.calMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const cell = days.createDiv({ cls: "pa-cal-cell" });
      cell.createDiv({ text: String(day), cls: "pa-cal-day" });
      const dayW = byDay.get(ds);
      if (dayW && dayW.length) {
        cell.addClass("worked");
        // Icons (one per distinct activity, max 3) + total time — readable at any width, instead
        // of a run-on list of names. The full list stays in the tooltip.
        const names = dayW.map((w) => this.workoutLabel(w));
        const icons = [...new Set(names.map((n) => this.workoutEmoji(n)))];
        cell.createDiv({ text: icons.slice(0, 3).join("") + (icons.length > 3 ? "+" : ""), cls: "pa-cal-icons" });
        const total = dayW.reduce((a, w) => a + (w.duration || 0), 0);
        if (total > 0) cell.createDiv({ text: this.fmtMinutes(total), cls: "pa-cal-tag" });
        cell.setAttr("title", names.join(" · "));
        cell.setAttr("aria-label", `${ds}: ${names.join(", ")}`);
      }
      cell.addClass("pa-clickable");
      cell.onclick = () => { this.selectedDate = ds; this.ctx.refresh(); };
      if (ds === today) cell.addClass("today");
      if (ds === this.selectedDate) cell.addClass("selected");
    }
  }

  // ---- Weight progress (strength exercises only) ----
  // ---- Body weight (manual entry): latest + trend chart + goal + recent log ----
  private renderBodyWeight(root: HTMLElement): void {
    const u = this.ctx.config.unitSystem;
    const UL = weightUnit(u); // "kg" | "lb" — storage stays kg; this is display/input only.
    const card = root.createDiv({ cls: "pa-panel" });
    const head = card.createDiv({ cls: "pa-section-head" });
    head.createEl("h3", { text: tx("fitness.bodyWeight"), cls: "pa-panel-title" });

    // Unit selector (kg / lb) right where the weights are — storage stays kg; this only changes
    // how weights are shown and typed, across body weight AND exercise weights.
    const unitSel = head.createEl("select", { cls: "pa-select pa-weight-unit-select" });
    // Unit symbols are intentionally lowercase; source them from weightUnit() (a function value,
    // not a string literal) so the sentence-case UI lint doesn't force "Kg"/"Lb".
    const optKg = unitSel.createEl("option", { value: "metric" }); optKg.textContent = weightUnit("metric");
    const optLb = unitSel.createEl("option", { value: "imperial" }); optLb.textContent = weightUnit("imperial");
    unitSel.value = u;
    unitSel.setAttr("aria-label", tx("fitness.unitLabel"));
    unitSel.onchange = () => void (async () => {
      const cfg = await this.ctx.store.loadConfig();
      cfg.unitSystem = unitSel.value === "imperial" ? "imperial" : "metric";
      await this.ctx.store.saveConfig(cfg);
      await this.ctx.reloadConfig();
      this.ctx.refresh();
    })();

    // Goal weight — shown/typed in the user's unit, persisted to config as kg (0 = no goal).
    const goal = this.ctx.config.weightTarget || 0; // kg
    const goalWrap = head.createDiv({ cls: "pa-weight-goal" });
    goalWrap.createSpan({ text: "🎯", cls: "pa-muted" });
    const goalInput = goalWrap.createEl("input", { cls: "pa-fit-input pa-weight-goal-input" });
    goalInput.type = "number";
    goalInput.step = "0.1";
    goalInput.placeholder = tx("fitness.goal");
    if (goal > 0) goalInput.value = String(kgToDisplay(goal, u));
    goalInput.setAttr("aria-label", u === "imperial" ? tx("fitness.goalInPounds") : tx("fitness.goalInKilograms"));
    goalWrap.createSpan({ text: UL, cls: "pa-muted" });
    goalInput.onchange = () => void (async () => {
      const cfg = await this.ctx.store.loadConfig();
      cfg.weightTarget = Math.max(0, displayToKg(parseFloat(goalInput.value) || 0, u));
      await this.ctx.store.saveConfig(cfg);
      await this.ctx.reloadConfig();
      this.ctx.refresh();
    })();

    const log = this.ctx.store.loadWeightLog();
    const dates = Object.keys(log).sort();

    // Latest value + change since the previous entry + distance to goal.
    const summary = card.createDiv({ cls: "pa-weight-summary" });
    if (dates.length) {
      const last = dates[dates.length - 1];
      const latest = log[last]; // kg
      summary.createSpan({ cls: "pa-weight-current", text: `${fmtUpTo(kgToDisplay(latest, u), 1)} ${UL}` });
      if (dates.length > 1) {
        const prev = log[dates[dates.length - 2]];
        const delta = kgToDisplay(latest - prev, u); // difference is linear → convert directly
        const cls = delta < 0 ? "pa-weight-down" : delta > 0 ? "pa-weight-up" : "pa-muted";
        summary.createSpan({ cls: `pa-weight-delta ${cls}`, text: `${delta > 0 ? "+" : ""}${fmtUpTo(delta, 1)} ${UL}` });
      }
      summary.createSpan({ cls: "pa-muted", text: `· ${numericDate(new Date(last + "T00:00:00"))}` });
      if (goal > 0) {
        const toGo = kgToDisplay(latest - goal, u);
        summary.createSpan({ cls: "pa-muted", text: toGo === 0 ? tx("fitness.atGoal") : tx("fitness.toGoal", { weight: `${fmtUpTo(Math.abs(toGo), 1)} ${UL}` }) });
      }
    } else {
      summary.createSpan({ cls: "pa-muted", text: tx("fitness.noWeighIns") });
    }

    // Manual add row: weight (kg) + date (defaults today) + save.
    const addRow = card.createDiv({ cls: "pa-weight-add" });
    const kgInput = addRow.createEl("input", { cls: "pa-fit-input" });
    kgInput.type = "number";
    kgInput.step = "0.1";
    kgInput.placeholder = tx("fitness.weightPlaceholder", { unit: UL });
    kgInput.setAttr("aria-label", u === "imperial" ? tx("fitness.weightInPounds") : tx("fitness.weightInKilograms"));
    const dateInput = addRow.createEl("input", { cls: "pa-fit-input" });
    dateInput.type = "date";
    dateInput.value = todayLocal();
    dateInput.setAttr("aria-label", tx("fitness.weighInDate"));
    const save = addRow.createEl("button", { cls: "pa-btn", text: tx("common.save") });
    const doSave = () => {
      const kg = displayToKg(parseFloat(kgInput.value) || 0, u); // store canonical kg
      if (kg <= 0) { toast(tx("fitness.enterWeight", { unit: UL })); return; }
      const date = dateInput.value || todayLocal();
      void (async () => {
        await this.ctx.store.logWeight(date, kg);
        toast(tx("fitness.weightLogged", { weight: fmtUpTo(kgToDisplay(kg, u), 2), unit: UL, date: numericDate(new Date(date + "T00:00:00")) }));
        this.ctx.refresh();
      })();
    };
    save.onclick = doSave;
    kgInput.onkeydown = (e) => { if (e.key === "Enter") doSave(); };

    // Trend chart (weight over time) with the goal line.
    const labels = dates.map(dayTick);
    const series: LineSeries[] = [{ name: tx("fitness.weightSeries"), color: ACCENT, values: dates.map((d) => kgToDisplay(log[d], u)) }];
    drawLineChart(card, labels, series, { height: 200, goal: goal > 0 ? kgToDisplay(goal, u) : undefined, format: (n) => `${fmtUpTo(n, 1)} ${UL}` });

    // Recent weigh-ins (newest first) with a delete for corrections.
    if (dates.length) {
      const list = card.createDiv({ cls: "pa-weight-list" });
      for (const d of dates.slice(-8).reverse()) {
        const row = list.createDiv({ cls: "pa-weight-row" });
        row.createSpan({ cls: "pa-weight-row-date", text: numericDate(new Date(d + "T00:00:00")) });
        row.createSpan({ cls: "pa-weight-row-kg", text: `${fmtUpTo(kgToDisplay(log[d], u), 1)} ${UL}` });
        const del = row.createEl("button", { cls: "pa-icon-btn", text: "🗑" });
        del.setAttr("aria-label", tx("fitness.deleteWeighIn", { date: numericDate(new Date(d + "T00:00:00")) }));
        del.onclick = () => void (async () => { await this.ctx.store.removeWeight(d); this.ctx.refresh(); })();
      }
    }
  }

  private renderWeightProgress(root: HTMLElement, exercises: Exercise[], workouts: Workout[]): void {
    const card = root.createDiv({ cls: "pa-panel" });
    const head = card.createDiv({ cls: "pa-section-head" });
    head.createEl("h3", { text: tx("fitness.weightProgress"), cls: "pa-panel-title" });
    const sel = head.createEl("select", { cls: "pa-select" });
    this.getSplits().forEach((s) => { const o = sel.createEl("option", { text: tx("fitness.workoutSplit", { id: s.id }), value: s.id }); if (s.id === this.weightSplit) o.selected = true; });
    sel.onchange = () => { this.weightSplit = sel.value; this.ctx.refresh(); };

    const splitWorkouts = workouts.filter((w) => w.split === this.weightSplit).sort((a, b) => a.date.localeCompare(b.date));
    const labels = splitWorkouts.map((w) => dayTick(w.date));
    const exs = exercises.filter((e) => e.split === this.weightSplit && e.kind !== "cardio");
    const series: LineSeries[] = exs.map((ex, i) => ({
      name: ex.name,
      color: SERIES_COLORS[i % SERIES_COLORS.length],
      values: splitWorkouts.map((w) => {
        const found = w.exercises.find((we) => we.exercise === ex.name);
        return found ? this.wShow(found.weight) : null;
      }),
    })).filter((s) => s.values.some((v) => v != null));

    drawLineChart(card, labels, series, { height: 220, format: (n) => `${fmtUpTo(n, 1)} ${this.wUnit()}` });
  }

  // ---- Sleep (from Google health) — sibling to weight progress. Replaced the old "Cardio
  // progress" chart, which stayed empty for most users (it only plotted cardio plan exercises). ----
  private renderSleepChart(root: HTMLElement): void {
    const card = root.createDiv({ cls: "pa-panel" });
    card.createEl("h3", { text: tx("fitness.sleep"), cls: "pa-panel-title" });
    const days = this.ctx.store.loadHealthDays();
    // Last 30 calendar days, gaps kept as null so a missing night shows as a break in the line.
    const today = new Date();
    const labels: string[] = [];
    const values: Array<number | null> = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      const key = ymd(d);
      labels.push(dayTick(key));
      const min = days[key]?.sleepMin;
      values.push(min ? Math.round((min / 60) * 10) / 10 : null);
    }
    const nights = values.filter((v): v is number => v != null);
    if (!nights.length) {
      card.createDiv({ cls: "pa-muted", text: tx("fitness.noSleep", { hint: healthSource.connectHint }) });
      return;
    }
    const avg = nights.reduce((a, b) => a + b, 0) / nights.length;
    const hm = (h: number) => `${Math.floor(h)}h${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;
    const summary = card.createDiv({ cls: "pa-weight-summary" });
    summary.createSpan({ cls: "pa-weight-current", text: hm(nights[nights.length - 1]) });
    summary.createSpan({ cls: "pa-muted", text: tx("fitness.sleepSummary", { avg: hm(avg), n: nights.length }) });
    drawLineChart(card, labels, [{ name: tx("fitness.sleepSeries"), color: "#6366f1", values }], { height: 220, goal: 8, goalColor: "#16a34a", format: hm });
  }

  // ---- Calendar day detail ----
  private renderDayDetail(root: HTMLElement, workouts: Workout[]): void {
    const ds = this.selectedDate!;
    const dayWorkouts = workouts.filter((w) => w.date === ds);
    const panel = root.createDiv({ cls: "pa-panel pa-active" });
    const top = panel.createDiv({ cls: "pa-active-top" });
    const totalMin = dayWorkouts.reduce((a, w) => a + (w.duration || 0), 0);
    top.createEl("h3", { text: `${tn("fitness.dayTitle", dayWorkouts.length, { date: numericDate(new Date(ds + "T00:00:00")) })}${totalMin ? ` · ${this.fmtMinutes(totalMin)}` : ""}`, cls: "pa-panel-title" });
    const headActions = top.createDiv({ cls: "pa-active-actions" });
    if (dayWorkouts.length) {
      const delDay = headActions.createEl("button", { text: "🗑", cls: "pa-icon-btn" });
      delDay.setAttr("aria-label", tx("fitness.deleteDay"));
      delDay.onclick = () => new ConfirmModal(this.ctx.app, tn("fitness.deleteDayConfirm", dayWorkouts.length, { date: numericDate(new Date(ds + "T00:00:00")) }), async () => {
        for (const w of dayWorkouts) await this.ctx.store.deleteWorkout(w);
        this.selectedDate = null;
        this.ctx.refresh();
      }).open();
    }
    const close = headActions.createEl("button", { text: "✕", cls: "pa-icon-btn" });
    close.setAttr("aria-label", tx("common.close"));
    close.onclick = () => { this.selectedDate = null; this.ctx.refresh(); };

    if (!dayWorkouts.length) { panel.createEl("p", { cls: "pa-muted", text: tx("fitness.noWorkoutsDay") }); return; }
    dayWorkouts.forEach((w) => this.renderLoggedWorkout(panel, w));
  }

  /** Display name of a logged workout: the split's name for manual logs, the activity for imports. */
  private workoutLabel(w: Workout): string {
    if (w.source) return w.split;
    const split = this.getSplits().find((s) => s.id === w.split);
    return split?.name ? `${w.split} — ${split.name}` : w.split;
  }

  /** Imported (watch) workout: a compact read-only summary card instead of the editable table. */
  private renderImportedWorkout(panel: HTMLElement, w: Workout): void {
    const card = panel.createDiv({ cls: "pa-card pa-wk-imported" });
    const head = card.createDiv({ cls: "pa-wk-imported-head" });
    head.createSpan({ text: this.workoutEmoji(w.split), cls: "pa-wk-imported-icon" });
    const titleWrap = head.createDiv({ cls: "pa-wk-imported-title" });
    titleWrap.createEl("strong", { text: w.split });
    titleWrap.createSpan({ text: tx("fitness.fromSource", { source: healthSource.label }), cls: "pa-wk-source" });
    const del = head.createEl("button", { text: "🗑", cls: "pa-icon-btn" });
    del.setAttr("aria-label", tx("fitness.deleteImported"));
    del.onclick = () => new ConfirmModal(this.ctx.app, tx("fitness.deleteImportedConfirm", { name: w.split, min: w.duration, origin: healthSource.origin }), async () => {
      await this.ctx.store.deleteWorkout(w);
      this.ctx.refresh();
    }).open();

    const chips = card.createDiv({ cls: "pa-wk-chips" });
    const chip = (icon: string, value: string, label: string) => {
      const c = chips.createDiv({ cls: "pa-wk-chip" });
      c.createSpan({ text: icon, cls: "pa-wk-chip-icon" });
      c.createSpan({ text: value, cls: "pa-wk-chip-value" });
      c.setAttr("aria-label", `${label}: ${value}`);
    };
    if (w.duration) chip("⏱", this.fmtMinutes(w.duration), tx("fitness.duration"));
    const km = w.exercises.reduce((a, we) => a + (we.distance ?? 0), 0);
    if (km > 0) chip("📍", `${fmtUpTo(km, 2)} km`, tx("fitness.distance"));
    if (w.calories) chip("🔥", `${fmtNumber(w.calories)} kcal`, tx("fitness.calories"));
    if (w.avgHr) chip("❤️", `${fmtNumber(w.avgHr)} bpm`, tx("fitness.avgHeartRate"));
    if (w.steps) chip("👣", fmtNumber(w.steps), tx("fitness.steps"));
    const pace = km > 0 ? computePace(km, w.duration) : null;
    if (pace != null && /camin|walk|corr|run|esteira|treadmill|hik/i.test(w.split)) chip("🏁", `${fmtUpTo(pace, 1)} min/km`, tx("fitness.pace"));
  }

  private renderLoggedWorkout(panel: HTMLElement, w: Workout): void {
    if (w.source === "google-health") { this.renderImportedWorkout(panel, w); return; }
    const split = this.getSplits().find((s) => s.id === w.split);
    const card = panel.createDiv({ cls: "pa-card" });
    const head = card.createDiv({ cls: "pa-card-title-row" });
    head.createEl("strong", { text: this.workoutLabel(w) });
    // Editable duration for an already-logged session — previously shown as plain text
    // with no way to correct it (e.g. a past-date log that was saved with duration 0).
    const durWrap = head.createDiv({ cls: "pa-logged-dur-wrap" });
    const durInput = durWrap.createEl("input", { cls: "pa-fit-input pa-logged-dur" });
    durInput.type = "number";
    durInput.value = String(w.duration);
    durWrap.createSpan({ text: "min" });
    const del = head.createEl("button", { text: "🗑", cls: "pa-icon-btn" });
    del.setAttr("aria-label", tx("fitness.deleteLog"));
    del.onclick = () => new ConfirmModal(this.ctx.app, tx("fitness.deleteLogConfirm", { name: split?.name || w.split, min: w.duration }), async () => {
      await this.ctx.store.deleteWorkout(w);
      this.ctx.refresh();
    }).open();

    if (!w.exercises.length) { card.createEl("p", { cls: "pa-muted", text: tx("fitness.noExercisesDot") }); return; }
    const table = card.createEl("table", { cls: "pa-fit-table" });
    const thr = table.createEl("thead").createEl("tr");
    const hasCardio = w.exercises.some((we) => (we.kind ?? "strength") === "cardio");
    const hasStrength = w.exercises.some((we) => (we.kind ?? "strength") === "strength");
    const headers = [tx("fitness.colExercise")];
    if (hasStrength) headers.push(tx("fitness.colWeight", { unit: this.wUnit() }), tx("fitness.colSets"));
    if (hasCardio) headers.push(tx("fitness.colDistance"), tx("fitness.colDuration"), tx("fitness.pace"));
    headers.forEach((h) => thr.createEl("th", { text: h }));
    const tbody = table.createEl("tbody");
    w.exercises.forEach((we, idx) => {
      const kind: ExerciseKind = we.kind ?? "strength";
      const tr = tbody.createEl("tr");
      tr.dataset.idx = String(idx);
      tr.createEl("td", { text: we.exercise, cls: "pa-fit-name" });
      if (kind === "cardio") {
        if (hasStrength) { tr.createEl("td", { text: "—" }); tr.createEl("td", { text: "—" }); }
        const dIn = tr.createEl("td").createEl("input", { cls: "pa-fit-input pa-log-dist" });
        dIn.type = "number"; dIn.value = String(we.distance ?? 0);
        const durIn = tr.createEl("td").createEl("input", { cls: "pa-fit-input pa-log-dur" });
        durIn.type = "number"; durIn.value = String(we.duration ?? 0);
        const paceTd = tr.createEl("td", { cls: "pa-fit-pace" });
        const pace = computePace(we.distance ?? 0, we.duration ?? 0);
        paceTd.setText(pace != null ? `${fmtUpTo(pace, 1)} min/km` : "—");
      } else {
        const wIn = tr.createEl("td").createEl("input", { cls: "pa-fit-input pa-log-w" });
        wIn.type = "number"; wIn.value = String(this.wShow(we.weight));
        const sIn = tr.createEl("td").createEl("input", { cls: "pa-fit-input pa-log-s" });
        sIn.value = we.sets;
        if (hasCardio) { tr.createEl("td", { text: "—" }); tr.createEl("td", { text: "—" }); tr.createEl("td", { text: "—" }); }
      }
    });

    const save = card.createEl("button", { text: tx("fitness.saveChanges"), cls: "pa-mini-btn" });
    save.onclick = async () => {
      const updated: WorkoutExercise[] = w.exercises.map((we, idx) => {
        const kind: ExerciseKind = we.kind ?? "strength";
        const tr = tbody.querySelector(`tr[data-idx="${idx}"]`);
        if (kind === "cardio") {
          const dv = tr?.querySelector("input.pa-log-dist") as HTMLInputElement | null;
          const durv = tr?.querySelector("input.pa-log-dur") as HTMLInputElement | null;
          return { ...we, distance: dv ? parseFloat(dv.value) || 0 : we.distance, duration: durv ? parseFloat(durv.value) || 0 : we.duration };
        }
        const wv = tr?.querySelector("input.pa-log-w") as HTMLInputElement | null;
        const sv = tr?.querySelector("input.pa-log-s") as HTMLInputElement | null;
        return { ...we, weight: wv ? this.wStore(parseFloat(wv.value) || 0) : we.weight, sets: sv ? (sv.value.trim() || we.sets) : we.sets };
      });
      const newDuration = parseFloat(durInput.value) || 0;
      await this.ctx.store.updateWorkoutExercises(w, updated, newDuration);
      this.ctx.refresh();
      toast(tx("fitness.workoutUpdated"));
    };
  }

  // ---- Workout editor (edit mode + optional active session) ----
  private renderWorkoutEditor(root: HTMLElement, exercises: Exercise[]): void {
    const splitId = this.selectedSplit!;
    const exs = exercises.filter((e) => e.split === splitId);
    const panel = root.createDiv({ cls: "pa-panel pa-active" });

    const top = panel.createDiv({ cls: "pa-active-top" });
    const split = this.getSplits().find((s) => s.id === splitId);
    const titleWrap = top.createDiv({ cls: "pa-editor-title" });
    titleWrap.createEl("h3", { text: `${splitId} - ${split?.name || ""}`, cls: "pa-panel-title" });
    if (split) {
      const rename = titleWrap.createEl("button", { text: "✏️", cls: "pa-icon-btn" });
      rename.onclick = () => this.openSplitRename(split);
    }
    if (this.workoutActive) {
      this.timerEl = top.createSpan({ text: "⏱ 00:00", cls: "pa-timer" });
      this.startTimer();
    }

    if (!exs.length) {
      panel.createEl("p", { cls: "pa-muted", text: tx("fitness.emptyWorkout") });
    } else {
      const hasStrength = exs.some((e) => e.kind !== "cardio");
      const hasCardio = exs.some((e) => e.kind === "cardio");
      const table = panel.createEl("table", { cls: "pa-fit-table" });
      const cols = [
        ...(this.workoutActive ? ["✓"] : []),
        tx("fitness.colExercise"),
        ...(hasStrength ? [tx("fitness.colWeight", { unit: this.wUnit() }), tx("fitness.colSets")] : []),
        ...(hasCardio ? [tx("fitness.colDistance"), tx("fitness.colDuration"), tx("fitness.pace")] : []),
        tx("fitness.colHowTo"), "",
      ];
      const thead = table.createEl("thead").createEl("tr");
      cols.forEach((h) => thead.createEl("th", { text: h }));
      const tbody = table.createEl("tbody");
      exs.forEach((ex) => this.renderExerciseRow(tbody, ex, hasStrength, hasCardio));
    }

    const actions = panel.createDiv({ cls: "pa-active-actions" });
    if (this.workoutActive) {
      const finish = actions.createEl("button", { text: tx("fitness.finish"), cls: "pa-btn" });
      finish.onclick = () => this.finishWorkout(splitId, exs, panel);
    } else {
      const past = this.selectedDate && this.selectedDate !== todayLocal() ? this.selectedDate : null;
      if (past) {
        // No live timer makes sense for a past date, so the session duration needs a
        // plain input instead — this was previously hardcoded to 0 with no way to set it.
        const durLabel = actions.createEl("label", { cls: "pa-past-dur-label", text: tx("fitness.colDuration") });
        const durInput = durLabel.createEl("input", { cls: "pa-fit-input pa-past-dur" });
        durInput.type = "number";
        durInput.value = String(this.pastDuration || 0);
        durInput.oninput = () => { this.pastDuration = parseFloat(durInput.value) || 0; };
        const logPast = actions.createEl("button", { text: tx("fitness.logFor", { date: numericDate(new Date(past + "T00:00:00")) }), cls: "pa-btn" });
        logPast.onclick = () => this.logWorkoutForDate(splitId, exs, panel, past);
      } else {
        const start = actions.createEl("button", { text: tx("fitness.start"), cls: "pa-btn" });
        start.onclick = async () => {
          await this.persistRowEdits(exs, panel); // keep edits before timing begins
          this.workoutActive = true;
          this.startTime = Date.now();
          this.checked.clear();
          this.ctx.refresh();
        };
      }
      const addEx = actions.createEl("button", { text: tx("fitness.addExercise"), cls: "pa-mini-btn" });
      addEx.onclick = () => this.openExerciseModal(null);
      const save = actions.createEl("button", { text: tx("fitness.saveChanges"), cls: "pa-mini-btn" });
      save.onclick = async () => { const n = await this.persistRowEdits(exs, panel); toast(n ? tx("fitness.savedCount", { n }) : tx("fitness.saved")); };
    }
    const close = actions.createEl("button", { text: tx("common.close"), cls: "pa-mini-btn" });
    close.onclick = () => { this.endWorkout(); this.ctx.refresh(); };
  }

  /** Persist edited weight/sets (strength) or targetDistance/targetDuration (cardio) back
   *  to the exercise files. Returns number changed. */
  private async persistRowEdits(exs: Exercise[], panel: HTMLElement): Promise<number> {
    let changed = 0;
    for (const ex of exs) {
      if (ex.kind === "cardio") {
        const dInput = panel.querySelector<HTMLInputElement>(`input.pa-target-dist[data-ex="${CSS.escape(ex.name)}"]`);
        const durInput = panel.querySelector<HTMLInputElement>(`input.pa-target-dur[data-ex="${CSS.escape(ex.name)}"]`);
        const newDist = dInput ? parseFloat(dInput.value) || 0 : ex.targetDistance ?? 0;
        const newDur = durInput ? parseFloat(durInput.value) || 0 : ex.targetDuration ?? 0;
        if (newDist !== (ex.targetDistance ?? 0) || newDur !== (ex.targetDuration ?? 0)) {
          await this.ctx.store.saveExercise({ ...ex, targetDistance: newDist, targetDuration: newDur });
          changed++;
        }
        continue;
      }
      const wInput = panel.querySelector<HTMLInputElement>(`input.pa-weight-input[data-ex="${CSS.escape(ex.name)}"]`);
      const sInput = panel.querySelector<HTMLInputElement>(`input.pa-sets-input[data-ex="${CSS.escape(ex.name)}"]`);
      const newWeight = wInput ? this.wStore(parseFloat(wInput.value) || 0) : ex.weight;
      const newSets = sInput ? (sInput.value.trim() || ex.sets) : ex.sets;
      if (newWeight !== ex.weight || newSets !== ex.sets) { await this.ctx.store.saveExercise({ ...ex, weight: newWeight, sets: newSets }); changed++; }
    }
    return changed;
  }

  private renderExerciseRow(tbody: HTMLElement, ex: Exercise, hasStrength: boolean, hasCardio: boolean): void {
    const tr = tbody.createEl("tr");
    if (this.workoutActive) {
      const check = tr.createEl("td").createEl("input");
      check.type = "checkbox";
      check.checked = this.checked.has(ex.name);
      check.onchange = () => { if (check.checked) this.checked.add(ex.name); else this.checked.delete(ex.name); tr.toggleClass("done", check.checked); };
      tr.toggleClass("done", check.checked);
    }

    const nameTd = tr.createEl("td", { cls: "pa-fit-name" });
    nameTd.createDiv({ text: ex.name });
    if (ex.howto) nameTd.setAttr("title", ex.howto);

    if (ex.kind === "cardio") {
      if (hasStrength) { tr.createEl("td", { text: "—" }); tr.createEl("td", { text: "—" }); }
      const dInput = tr.createEl("td").createEl("input", { cls: "pa-fit-input pa-target-dist" });
      dInput.type = "number"; dInput.value = String(ex.targetDistance ?? 0); dInput.dataset.ex = ex.name;
      const durInput = tr.createEl("td").createEl("input", { cls: "pa-fit-input pa-target-dur" });
      durInput.type = "number"; durInput.value = String(ex.targetDuration ?? 0); durInput.dataset.ex = ex.name; durInput.addClass("pa-target-dur");
      dInput.addClass("pa-target-dist");
      const paceTd = tr.createEl("td", { cls: "pa-fit-pace" });
      const pace = computePace(ex.targetDistance ?? 0, ex.targetDuration ?? 0);
      paceTd.setText(pace != null ? `${fmtUpTo(pace, 1)} min/km` : "—");
    } else {
      const wInput = tr.createEl("td").createEl("input", { cls: "pa-fit-input" });
      wInput.type = "number"; wInput.value = String(this.wShow(ex.weight)); wInput.dataset.ex = ex.name; wInput.addClass("pa-weight-input");

      const setsInput = tr.createEl("td").createEl("input", { cls: "pa-fit-input" });
      setsInput.value = ex.sets; setsInput.dataset.ex = ex.name; setsInput.addClass("pa-sets-input");
      if (hasCardio) { tr.createEl("td", { text: "—" }); tr.createEl("td", { text: "—" }); tr.createEl("td", { text: "—" }); }
    }

    tr.createEl("td", { text: ex.howto || "—", cls: "pa-fit-howto" });

    const actionsTd = tr.createEl("td");
    const edit = actionsTd.createEl("button", { text: "✏️", cls: "pa-icon-btn" });
    edit.setAttr("aria-label", tx("fitness.editExercise"));
    edit.onclick = () => this.openExerciseModal(ex);
    const del = actionsTd.createEl("button", { text: "🗑", cls: "pa-icon-btn" });
    del.setAttr("aria-label", tx("fitness.deleteExercise"));
    del.onclick = () => new ConfirmModal(this.ctx.app, tx("fitness.deleteExerciseConfirm", { name: ex.name }), async () => {
      await this.ctx.store.deleteExercise(ex);
      this.ctx.refresh();
    }).open();
  }

  private startTimer(): void {
    this.stopTimer();
    const tick = () => {
      if (!this.startTime || !this.timerEl) return;
      const diff = Math.floor((Date.now() - this.startTime) / 1000);
      this.timerEl.setText(`⏱ ${String(Math.floor(diff / 60)).padStart(2, "0")}:${String(diff % 60).padStart(2, "0")}`);
    };
    tick();
    this.timerId = window.setInterval(tick, 1000);
  }

  /** Reads one exercise's row inputs and builds its WorkoutExercise entry (or null if a
   *  cardio row's distance/duration is not greater than zero — rejected per Req 2.4). */
  private readLoggedEntry(ex: Exercise, panel: HTMLElement): WorkoutExercise | null {
    if (ex.kind === "cardio") {
      const dInput = panel.querySelector<HTMLInputElement>(`input.pa-target-dist[data-ex="${CSS.escape(ex.name)}"]`);
      const durInput = panel.querySelector<HTMLInputElement>(`input.pa-target-dur[data-ex="${CSS.escape(ex.name)}"]`);
      const distance = dInput ? parseFloat(dInput.value) || 0 : ex.targetDistance ?? 0;
      const duration = durInput ? parseFloat(durInput.value) || 0 : ex.targetDuration ?? 0;
      if (!(distance > 0) || !(duration > 0)) return null; // Req 2.4: reject, leave unchanged
      return { exercise: ex.name, weight: 0, sets: "", kind: "cardio", distance, duration };
    }
    const wInput = panel.querySelector<HTMLInputElement>(`input.pa-weight-input[data-ex="${CSS.escape(ex.name)}"]`);
    const sInput = panel.querySelector<HTMLInputElement>(`input.pa-sets-input[data-ex="${CSS.escape(ex.name)}"]`);
    const weight = wInput ? this.wStore(parseFloat(wInput.value) || 0) : ex.weight;
    const sets = sInput ? (sInput.value.trim() || ex.sets) : ex.sets;
    return { exercise: ex.name, weight, sets, kind: "strength", feel: "good", oldWeight: ex.weight };
  }

  private async finishWorkout(splitId: string, exs: Exercise[], panel: HTMLElement): Promise<void> {
    if (!this.startTime) return;
    const duration = Math.max(1, Math.floor((Date.now() - this.startTime) / 1000 / 60));
    const logged: WorkoutExercise[] = [];
    let rejected = 0;
    for (const ex of exs) {
      if (!this.checked.has(ex.name)) continue;
      const entry = this.readLoggedEntry(ex, panel);
      if (!entry) { rejected++; continue; } // cardio row with invalid distance/duration
      if (ex.kind === "cardio") {
        if (entry.distance !== ex.targetDistance || entry.duration !== ex.targetDuration) {
          await this.ctx.store.saveExercise({ ...ex, targetDistance: entry.distance, targetDuration: entry.duration });
        }
      } else if (entry.weight !== ex.weight || entry.sets !== ex.sets) {
        await this.ctx.store.saveExercise({ ...ex, weight: entry.weight, sets: entry.sets });
      }
      logged.push(entry);
    }
    if (!logged.length) { toast(rejected ? tx("fitness.cardioNeedsValuesChecked") : tx("fitness.checkOne")); return; }
    await this.ctx.store.logWorkout(splitId, duration, logged);
    this.endWorkout();
    this.selectedDate = todayLocal(); // show the just-logged workout as a log at the bottom
    this.ctx.refresh();
    toast(`${tn("fitness.logged", logged.length, { min: duration })}${rejected ? tx("fitness.skippedSuffix", { n: rejected }) : ""}`);
  }

  /** Log the editor's workout (with current row weights/sets or distance/duration) to a
   *  specific date, no live timer. Cardio rows with invalid distance/duration are skipped
   *  (Req 2.4) rather than blocking the rest of the workout from being logged. */
  private async logWorkoutForDate(splitId: string, exs: Exercise[], panel: HTMLElement, date: string): Promise<void> {
    await this.persistRowEdits(exs, panel);
    const logged: WorkoutExercise[] = [];
    let rejected = 0;
    for (const ex of exs) {
      const entry = this.readLoggedEntry(ex, panel);
      if (!entry) { rejected++; continue; }
      logged.push(entry);
    }
    if (!logged.length) { toast(rejected ? tx("fitness.cardioNeedsValues") : tx("fitness.nothingToLog")); return; }
    await this.ctx.store.logWorkout(splitId, this.pastDuration, logged, date);
    this.pastDuration = 0;
    this.endWorkout();
    this.selectedDate = date;
    this.ctx.refresh();
    toast(`${tx("fitness.loggedFor", { id: splitId, date: numericDate(new Date(date + "T00:00:00")) })}${rejected ? tx("fitness.skippedParen", { n: rejected }) : ""}`);
  }

  // ---- Modals ----
  private openSplitRename(s: Split): void {
    new FormModal(this.ctx.app, tx("fitness.renameWorkout"), [{ key: "name", label: tx("fitness.workoutName"), type: "text", value: s.name }], async (v) => {
      const name = (v.name || "").trim();
      if (!name) return;
      const splits = this.getSplits().map((x) => (x.id === s.id ? { ...x, name } : x));
      await this.ctx.store.saveSplits(splits);
      this.ctx.refresh();
    }, tx("common.save")).open();
  }

  private openExerciseModal(ex: Exercise | null): void {
    const splitOptions = this.getSplits().map((s) => ({ value: s.id, label: `${s.id} — ${s.name}` }));
    const fields: FieldSpec[] = [
      { key: "name", label: tx("fitness.name"), type: "text", value: ex?.name || "" },
      { key: "split", label: tx("fitness.workout"), type: "dropdown", options: splitOptions, value: ex?.split || (this.selectedSplit || "A") },
      {
        key: "kind", label: tx("fitness.kind"), type: "dropdown",
        options: [{ value: "strength", label: tx("fitness.strength") }, { value: "cardio", label: tx("fitness.cardio") }],
        value: ex?.kind || "strength",
      },
      { key: "sets", label: tx("fitness.setsReps"), type: "text", value: ex?.sets || "3x10", visibleWhen: (v) => v.kind !== "cardio" },
      { key: "weight", label: tx("fitness.colWeight", { unit: this.wUnit() }), type: "number", value: this.wShow(ex?.weight ?? 0), visibleWhen: (v) => v.kind !== "cardio" },
      { key: "targetDistance", label: tx("fitness.targetDistance"), type: "number", value: ex?.targetDistance ?? 0, visibleWhen: (v) => v.kind === "cardio" },
      { key: "targetDuration", label: tx("fitness.targetDuration"), type: "number", value: ex?.targetDuration ?? 0, visibleWhen: (v) => v.kind === "cardio" },
      { key: "howto", label: tx("fitness.colHowTo"), type: "textarea", value: ex?.howto || "" },
    ];
    new FormModal(this.ctx.app, ex ? tx("fitness.editExercise") : tx("fitness.newExercise"), fields, async (v) => {
      const name = (v.name || "").trim();
      if (!name) return;
      const kind: ExerciseKind = v.kind === "cardio" ? "cardio" : "strength";
      const ok = await this.ctx.store.saveExercise({
        name, split: v.split, kind,
        sets: v.sets || "3x10", weight: this.wStore(parseFloat(v.weight) || 0),
        targetDistance: parseFloat(v.targetDistance) || 0, targetDuration: parseFloat(v.targetDuration) || 0,
        howto: v.howto || "",
        // preserve metadata not edited here
        muscle: ex?.muscle || "", type: ex?.type || "machine",
      }, ex?.name);
      if (!ok) { toast(tx("fitness.exerciseExists", { name })); return; }
      this.ctx.refresh();
    }, ex ? tx("common.save") : tx("common.create")).open();
  }
}
