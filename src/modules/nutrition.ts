import { t, tn, TextKey } from "../i18n";
import { PAContext } from "../context";
import { Meal, MealItem, MealLog, PAConfig } from "../types";
import { ConfirmModal, FormModal, toast, appendSidebarBtn } from "../ui";
import { todayLocal, ymd, dayTick } from "../util";
import { fmtDecimal, fmtNumber, fmtUpTo, numericDate, wordsDate } from "../locale";
import {
  GoalInput, GoalPhase, PHASES, SINCE_ALWAYS, STATUS_COLOR, averageBurn, correctGoal, dayStatus, goalOn, goalPeriods,
  hasChosenGoal, isPhase, phaseInfo, startGoal, statusLegend,
} from "../caloriegoal";
import { drawRing, drawLineChart } from "../charts";
import { searchFoods, FoodResult } from "../foodapi";

/** Fixed meal slots — names are not editable, only their plans. */
const SLOTS = [
  { id: "breakfast", name: "Breakfast", emoji: "☕" },
  { id: "lunch", name: "Lunch", emoji: "🍽️" },
  { id: "dinner", name: "Dinner", emoji: "🌙" },
  { id: "snacks", name: "Snacks", emoji: "🍎" },
];

/**
 * A meal's name on screen. The fixed slots keep their English name in the notes (data that other screens and older
 * versions read) and show it in the texts' language; any other meal shows its own name.
 */
function mealLabel(m: { id: string; name: string }): string {
  return SLOTS.some((s) => s.id === m.id) ? t(`nutrition.slot.${m.id}` as TextKey) : m.name;
}

/** Short weekday name (0 = Sunday) in the texts' language: "Sun" in English. 2 Jan 2000 was a Sunday. */
const weekdayShort = (dow: number): string => wordsDate(new Date(2000, 0, 2 + dow), { weekday: "short" });

/** Renders the Nutrition page, mirroring the Fitness UX (fixed plans + inline editor). */
/**
 * The water stat on Nutrition, with two decimals like the Home Hydration card and the reminders: 250 ml reads
 * "0,25L" of "2,50L", not "0,3L" of "2,5L" (momentum-life-app#73).
 */
export function waterStat(todayLiters: number, goalLiters: number): { label: string; value: string } {
  return { label: t("nutrition.statWater", { goal: fmtDecimal(goalLiters, 2) }), value: `${fmtDecimal(todayLiters, 2)}L` };
}

export class NutritionModule {
  private ctx: PAContext;
  private selectedMeal: string | null = null;
  private selectedDate: string | null = null;
  private calMonth: number;
  private calYear: number;
  private addForm = { name: "", qty: "100", cal: "", meal: "lunch", kcal100: 0, protein100: 0, carbs100: 0, fat100: 0 };

  constructor(ctx: PAContext) {
    const now = new Date();
    this.ctx = ctx;
    this.calMonth = now.getMonth();
    this.calYear = now.getFullYear();
    this.selectedDate = todayLocal(); // show today's log by default
  }

  /** The 4 fixed slots, hydrated with any saved plan file. */
  private getMeals(): Meal[] {
    const saved = this.ctx.store.loadMeals();
    return SLOTS.map((s) => {
      const m = saved.find((x) => x.id === s.id);
      return m ? { ...m, name: s.name, emoji: s.emoji } : ({ id: s.id, name: s.name, emoji: s.emoji, totalCal: 0, items: [], path: "" });
    });
  }

  render(root: HTMLElement): void {
    root.empty();
    const meals = this.getMeals();
    const logs = this.ctx.store.loadMealLogs();
    const water = this.ctx.store.loadWaterLog();
    const today = todayLocal();
    const calByDay = new Map<string, number>();
    logs.forEach((l) => calByDay.set(l.date, (calByDay.get(l.date) || 0) + l.totalCal));

    this.renderHeader(root, calByDay, today);
    if (!hasChosenGoal(this.ctx.config) && !this.ctx.config.goalPromptDismissed) this.renderGoalSetup(root, today);
    this.renderStats(root, calByDay, water, today);

    const cols = root.createDiv({ cls: "pa-two-col" });
    this.renderCalendar(cols, calByDay);
    this.renderTrend(cols, calByDay, today);
    this.renderGoal(root, today);

    // While a meal editor is open, the "add a food" bar targets that meal by default,
    // so "add to plan" goes to the meal you're editing (not whatever was last selected).
    if (this.selectedMeal) this.addForm.meal = this.selectedMeal;

    this.renderMealPlans(root, meals);
    this.renderAddFood(root, meals);
    if (this.selectedMeal) this.renderMealEditor(root, meals);

    if (this.selectedDate) this.renderDayDetail(root, meals, logs);
  }

  // ---- Header rings (last 3 days calorie %) ----
  private renderHeader(root: HTMLElement, calByDay: Map<string, number>, today: string): void {
    const head = root.createDiv({ cls: "pa-ht-header" });
    const left = head.createDiv();
    left.createDiv({ text: t("nutrition.title"), cls: "pa-h1" });
    left.createDiv({ text: t("nutrition.subtitle"), cls: "pa-muted" });
    appendSidebarBtn(left, this.ctx.openSidePanel);

    const rings = head.createDiv({ cls: "pa-ht-rings" });
    const base = new Date(today + "T00:00:00");
    for (let i = 2; i >= 0; i--) {
      const dt = new Date(base);
      dt.setDate(dt.getDate() - i);
      const ds = ymd(dt);
      const cal = calByDay.get(ds) || 0;
      const goal = goalOn(this.ctx.config, ds);
      const pct = goal.kcal ? Math.round((cal / goal.kcal) * 100) : 0;
      const status = dayStatus(goal, cal);
      const color = status === "none" ? STATUS_COLOR.under : STATUS_COLOR[status];
      const label = i === 0 ? `${t("common.today")} · ${fmtNumber(cal)} cal` : `${weekdayShort(dt.getDay())} ${dt.getDate()} · ${fmtNumber(cal)} cal`;
      drawRing(rings, pct, color, label, 58);
    }
  }

  // ---- Add a food (fixed bar) — to a plan (recurring) or just today's meal ----
  private renderAddFood(root: HTMLElement, meals: Meal[]): void {
    const panel = root.createDiv({ cls: "pa-panel pa-addfood" });
    const head = panel.createDiv({ cls: "pa-section-head" });
    head.createEl("h4", { text: t("nutrition.addFood"), cls: "pa-panel-title" });
    const water = head.createEl("button", { text: "💧 +250ml", cls: "pa-mini-btn" });
    water.onclick = async () => { await this.ctx.store.addWater(todayLocal(), 0.25); this.ctx.refresh(); toast("💧 +250ml"); };

    const row = panel.createDiv({ cls: "pa-addfood-row" });
    const nameInput = row.createEl("input", { cls: "pa-addfood-name", placeholder: t("nutrition.foodNamePlaceholder") });
    nameInput.value = this.addForm.name;
    nameInput.oninput = () => { this.addForm.name = nameInput.value; this.clearFoodBasis(); };

    const qty = row.createEl("input", { cls: "pa-fit-input" });
    qty.type = "number"; qty.value = this.addForm.qty; qty.title = t("nutrition.qtyTitle");

    const cal = row.createEl("input", { cls: "pa-fit-input" });
    cal.type = "number"; cal.placeholder = t("nutrition.calPlaceholder"); cal.value = this.addForm.cal;
    cal.oninput = () => (this.addForm.cal = cal.value);

    // Recompute calories from the per-100g basis when a product was picked.
    qty.oninput = () => {
      this.addForm.qty = qty.value;
      if (this.addForm.kcal100 > 0) {
        const q = parseFloat(qty.value) || 0;
        this.addForm.cal = String(Math.round((this.addForm.kcal100 * q) / 100));
        cal.value = this.addForm.cal;
      }
    };

    const mealSel = row.createEl("select", { cls: "pa-select" });
    SLOTS.forEach((s) => { const o = mealSel.createEl("option", { text: mealLabel(s), value: s.id }); if (s.id === this.addForm.meal) o.selected = true; });
    mealSel.onchange = () => (this.addForm.meal = mealSel.value);

    // Open Food Facts search button + results panel.
    const searchBtn = row.createEl("button", { text: t("nutrition.search"), cls: "pa-mini-btn" });
    const results = panel.createDiv({ cls: "pa-food-results" });
    results.hide();

    const doSearch = async () => {
      const q = this.addForm.name.trim();
      if (!q) { toast(t("nutrition.typeToSearch")); return; }
      results.empty(); results.show();
      results.createDiv({ cls: "pa-muted", text: t("nutrition.searching", { query: q }) });
      searchBtn.disabled = true;
      try {
        const found = await searchFoods(q, 20);
        results.empty();
        if (!found.length) { results.createDiv({ cls: "pa-muted", text: t("nutrition.noResults") }); return; }
        found.forEach((f) => this.renderFoodResult(results, f, nameInput, qty, cal));
      } catch (e) {
        results.empty();
        results.createDiv({ cls: "pa-muted", text: t("nutrition.searchFailed") });
        console.error("Open Food Facts search error", e);
      } finally {
        searchBtn.disabled = false;
      }
    };
    searchBtn.onclick = doSearch;
    nameInput.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); void doSearch(); } };

    const buildItem = (): MealItem | null => {
      const name = this.addForm.name.trim();
      if (!name) { toast(t("nutrition.enterFoodName")); return null; }
      const q = parseFloat(this.addForm.qty) || 0;
      const item: MealItem = { name, qty: q, unit: "g", cal: parseInt(this.addForm.cal) || 0 };
      if (this.addForm.protein100 > 0) item.protein = Math.round((this.addForm.protein100 * q) / 100 * 10) / 10;
      if (this.addForm.carbs100 > 0) item.carbs = Math.round((this.addForm.carbs100 * q) / 100 * 10) / 10;
      if (this.addForm.fat100 > 0) item.fat = Math.round((this.addForm.fat100 * q) / 100 * 10) / 10;
      return item;
    };
    const targetMeal = () => meals.find((m) => m.id === this.addForm.meal)!;

    const today = todayLocal();
    const targetDate = this.selectedDate && this.selectedDate !== today ? this.selectedDate : today;
    const isPast = targetDate !== today;
    const toDay = row.createEl("button", { text: isPast ? t("nutrition.addToDate", { date: targetDate }) : t("nutrition.addToToday"), cls: "pa-btn" });
    toDay.onclick = async () => {
      const item = buildItem();
      if (!item) return;
      await this.ctx.store.logMeal(targetMeal(), [item], targetDate);
      this.resetAddForm();
      this.selectedDate = targetDate;
      this.ctx.refresh();
      toast(`${t("nutrition.loggedTo", { food: item.name, meal: mealLabel(targetMeal()) })}${isPast ? ` (${targetDate})` : ""}`);
    };
    const toPlan = row.createEl("button", { text: t("nutrition.addToPlan"), cls: "pa-mini-btn" });
    toPlan.onclick = async () => {
      const item = buildItem();
      if (!item) return;
      const meal = targetMeal();
      await this.ctx.store.saveMeal({ id: meal.id, name: meal.name, emoji: meal.emoji, items: [...meal.items, item] });
      this.resetAddForm();
      this.ctx.refresh();
      toast(t("nutrition.addedToPlan", { food: item.name, meal: mealLabel(meal) }));
    };
  }

  /** Render a single Open Food Facts result row; clicking fills the form. */
  private renderFoodResult(parent: HTMLElement, f: FoodResult, nameInput: HTMLInputElement, qty: HTMLInputElement, cal: HTMLInputElement): void {
    const item = parent.createDiv({ cls: "pa-food-result pa-clickable" });
    const main = item.createDiv({ cls: "pa-food-result-main" });
    main.createSpan({ cls: "pa-food-result-name", text: f.brand ? `${f.name} · ${f.brand}` : f.name });
    const macros = [`${fmtNumber(f.kcal100)} kcal/100g`];
    if (f.protein100) macros.push(`P ${fmtUpTo(f.protein100, 1)}g`);
    if (f.carbs100) macros.push(`C ${fmtUpTo(f.carbs100, 1)}g`);
    if (f.fat100) macros.push(`F ${fmtUpTo(f.fat100, 1)}g`);
    item.createDiv({ cls: "pa-food-result-macros pa-muted", text: macros.join(" · ") });
    item.onclick = () => {
      this.addForm.name = f.name;
      this.addForm.kcal100 = f.kcal100;
      this.addForm.protein100 = f.protein100 || 0;
      this.addForm.carbs100 = f.carbs100 || 0;
      this.addForm.fat100 = f.fat100 || 0;
      const q = parseFloat(this.addForm.qty) || 100;
      this.addForm.cal = String(Math.round((f.kcal100 * q) / 100));
      nameInput.value = f.name;
      cal.value = this.addForm.cal;
      qty.value = this.addForm.qty;
      parent.empty(); parent.hide();
      toast(t("nutrition.selectedFood", { food: f.name, cal: fmtNumber(Number(this.addForm.cal) || 0), qty: fmtUpTo(q, 1) }));
    };
  }

  /** Drop any picked per-100g basis (user is typing a custom name). */
  private clearFoodBasis(): void {
    this.addForm.kcal100 = 0;
    this.addForm.protein100 = 0;
    this.addForm.carbs100 = 0;
    this.addForm.fat100 = 0;
  }

  private resetAddForm(): void {
    this.addForm.name = "";
    this.addForm.cal = "";
    this.clearFoodBasis();
  }

  // ---- Meal plan cards (fixed 4, whole card clickable) ----
  private renderMealPlans(root: HTMLElement, meals: Meal[]): void {
    const panel = root.createDiv({ cls: "pa-panel" });
    const head = panel.createDiv({ cls: "pa-section-head" });
    head.createEl("h3", { text: t("nutrition.mealPlanTitle"), cls: "pa-panel-title" });
    const water = head.createEl("button", { text: "💧 +250ml", cls: "pa-mini-btn" });
    water.onclick = async () => { await this.ctx.store.addWater(todayLocal(), 0.25); this.ctx.refresh(); toast("💧 +250ml"); };

    const grid = panel.createDiv({ cls: "pa-plan-grid" });
    meals.forEach((m) => {
      const card = grid.createDiv({ cls: "pa-plan-card pa-clickable" + (this.selectedMeal === m.id ? " on" : "") });
      card.onclick = () => { this.selectedMeal = this.selectedMeal === m.id ? null : m.id; this.ctx.refresh(); };
      card.createDiv({ text: `${m.emoji || ""} ${mealLabel(m)} (${fmtNumber(m.totalCal)} cal)`.trim(), cls: "pa-plan-title" });
      const listEl = card.createDiv({ cls: "pa-plan-list" });
      if (!m.items.length) listEl.createDiv({ cls: "pa-muted", text: t("nutrition.noItems") });
      else m.items.forEach((it) => listEl.createDiv({ cls: "pa-plan-ex", text: `${it.name} — ${it.qty} ${it.unit}` }));
    });
  }

  // ---- Meal editor (below plans) ----
  private renderMealEditor(root: HTMLElement, meals: Meal[]): void {
    const meal = meals.find((m) => m.id === this.selectedMeal);
    if (!meal) return;
    const panel = root.createDiv({ cls: "pa-panel pa-active" });
    const top = panel.createDiv({ cls: "pa-active-top" });
    top.createEl("h3", { text: `${meal.emoji || ""} ${mealLabel(meal)}`.trim(), cls: "pa-panel-title" });
    const totalEl = top.createSpan({ cls: "pa-muted" });

    const table = panel.createEl("table", { cls: "pa-fit-table" });
    const thr = table.createEl("thead").createEl("tr");
    ["✓", t("nutrition.colFood"), t("nutrition.colQty"), t("nutrition.colUnit"), t("nutrition.calories"), ""].forEach((h) => thr.createEl("th", { text: h }));
    const tbody = table.createEl("tbody");

    const recalc = () => {
      let sum = 0;
      tbody.querySelectorAll("tr").forEach((tr) => {
        const chk = tr.querySelector("input.pa-it-check") as HTMLInputElement;
        const calIn = tr.querySelector("input.pa-it-cal") as HTMLInputElement;
        if (chk?.checked) sum += parseInt(calIn.value) || 0;
      });
      totalEl.setText(t("nutrition.estimatedTotal", { cal: fmtNumber(sum) }));
    };

    if (!meal.items.length) {
      panel.createEl("p", { cls: "pa-muted", text: t("nutrition.planEmpty") });
    } else {
      meal.items.forEach((it, idx) => {
        const tr = tbody.createEl("tr");
        tr.dataset.idx = String(idx);
        const chk = tr.createEl("td").createEl("input", { cls: "pa-it-check" });
        chk.type = "checkbox"; chk.checked = true; chk.onchange = recalc;
        tr.createEl("td", { text: it.name, cls: "pa-fit-name" });
        const qtyIn = tr.createEl("td").createEl("input", { cls: "pa-fit-input pa-it-qty" });
        qtyIn.type = "number"; qtyIn.value = String(it.qty);
        tr.createEl("td", { text: it.unit, cls: "pa-muted" });
        const calIn = tr.createEl("td").createEl("input", { cls: "pa-fit-input pa-it-cal" });
        calIn.type = "number"; calIn.value = String(it.cal); calIn.oninput = recalc;
        const del = tr.createEl("td").createEl("button", { text: "🗑", cls: "pa-icon-btn" });
        del.onclick = () => { tr.remove(); recalc(); };
      });
    }
    recalc();

    const actions = panel.createDiv({ cls: "pa-active-actions" });
    // Confirm to the currently selected day (falls back to today when nothing is selected),
    // matching the "add a food" bar's behavior of targeting the open calendar day.
    const targetDate = this.selectedDate || todayLocal();
    const confirm = actions.createEl("button", { text: targetDate === todayLocal() ? t("nutrition.confirmMeal") : t("nutrition.confirmMealFor", { date: targetDate }), cls: "pa-btn" });
    confirm.onclick = async () => {
      const eaten = this.readRows(tbody, meal, true);
      if (!eaten.length) { toast(t("nutrition.checkOne")); return; }
      await this.ctx.store.logMeal(meal, eaten, targetDate);
      this.selectedMeal = null;
      this.selectedDate = targetDate; // show the log at the bottom
      this.ctx.refresh();
      toast(`${t("nutrition.mealConfirmed", { meal: mealLabel(meal) })}${targetDate !== todayLocal() ? ` (${targetDate})` : ""}`);
    };
    const save = actions.createEl("button", { text: t("nutrition.savePlan"), cls: "pa-mini-btn" });
    save.onclick = async () => { await this.ctx.store.saveMeal({ id: meal.id, name: meal.name, emoji: meal.emoji, items: this.readRows(tbody, meal, false) }); this.ctx.refresh(); toast(t("nutrition.planSaved")); };
    const close = actions.createEl("button", { text: t("common.close"), cls: "pa-mini-btn" });
    close.onclick = () => { this.selectedMeal = null; this.ctx.refresh(); };
  }

  private readRows(tbody: HTMLElement, meal: Meal, onlyChecked: boolean): MealItem[] {
    const items: MealItem[] = [];
    tbody.querySelectorAll("tr").forEach((tr) => {
      const chk = tr.querySelector("input.pa-it-check") as HTMLInputElement;
      if (onlyChecked && !chk.checked) return;
      const idx = parseInt((tr as HTMLElement).dataset.idx || "0");
      const base = meal.items[idx] || { name: "Item", unit: "g" };
      items.push({
        name: base.name,
        unit: base.unit,
        qty: parseFloat((tr.querySelector("input.pa-it-qty") as HTMLInputElement).value) || 0,
        cal: parseInt((tr.querySelector("input.pa-it-cal") as HTMLInputElement).value) || 0,
        protein: base.protein, carbs: base.carbs, fat: base.fat,
      });
    });
    return items;
  }

  // ---- Stats ----
  private renderStats(root: HTMLElement, calByDay: Map<string, number>, water: Record<string, number>, today: string): void {
    const cfg = this.ctx.config;
    const consumed = calByDay.get(today) || 0;
    const remaining = cfg.calorieTarget - consumed;
    const waterToday = water[today] || 0;

    const row = root.createDiv({ cls: "pa-stats-row" });
    const stat = (label: string, value: string, color?: string) => {
      const c = row.createDiv({ cls: "pa-stat" });
      const v = c.createDiv({ text: value, cls: "pa-stat-value" });
      if (color) v.style.color = color;
      c.createDiv({ text: label, cls: "pa-stat-label" });
    };
    stat(t("nutrition.statCaloriesToday"), fmtNumber(consumed));
    const phase = phaseInfo(goalOn(cfg, today).phase);
    stat(phase ? t("nutrition.statGoalPhase", { phase: phase.label.toUpperCase() }) : t("nutrition.statDailyGoal"), fmtNumber(cfg.calorieTarget), "var(--text-accent)");
    const goalStat = row.lastElementChild as HTMLElement;
    goalStat.addClass("pa-clickable");
    goalStat.setAttr("aria-label", t("nutrition.changeGoalAria"));
    goalStat.onclick = () => this.openGoalModal(today);
    stat(t("nutrition.statRemaining"), fmtNumber(remaining), remaining >= 0 ? "#16a34a" : "#ef4444");
    const ws = waterStat(waterToday, cfg.waterTarget);
    stat(ws.label, ws.value, "#3b82f6");
  }

  // ---- Calendar ----
  private renderCalendar(root: HTMLElement, calByDay: Map<string, number>): void {
    const cfg = this.ctx.config;
    const card = root.createDiv({ cls: "pa-panel" });
    card.createEl("h3", { text: t("nutrition.calendar"), cls: "pa-panel-title" });
    const header = card.createDiv({ cls: "pa-cal-head" });
    const prev = header.createEl("button", { text: "←", cls: "pa-icon-btn" });
    header.createSpan({ text: wordsDate(new Date(this.calYear, this.calMonth, 1), { month: "long", year: "numeric" }), cls: "pa-cal-title" });
    const next = header.createEl("button", { text: "→", cls: "pa-icon-btn" });
    prev.onclick = () => { this.calMonth--; if (this.calMonth < 0) { this.calMonth = 11; this.calYear--; } this.ctx.refresh(); };
    next.onclick = () => { this.calMonth++; if (this.calMonth > 11) { this.calMonth = 0; this.calYear++; } this.ctx.refresh(); };

    const dow = card.createDiv({ cls: "pa-cal-dow-row" });
    for (let d = 0; d < 7; d++) dow.createDiv({ text: weekdayShort(d), cls: "pa-cal-dow" });
    const days = card.createDiv({ cls: "pa-cal-grid pa-cal-days" });
    const firstDow = new Date(this.calYear, this.calMonth, 1).getDay();
    const daysInMonth = new Date(this.calYear, this.calMonth + 1, 0).getDate();
    for (let i = 0; i < firstDow; i++) days.createDiv({ cls: "pa-cal-cell empty" });
    const today = todayLocal();
    for (let day = 1; day <= daysInMonth; day++) {
      const ds = `${this.calYear}-${String(this.calMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const cell = days.createDiv({ cls: "pa-cal-cell" });
      cell.createDiv({ text: String(day), cls: "pa-cal-day" });
      const cal = calByDay.get(ds);
      if (cal != null) {
        // Each day against the goal it had (a day of a past bulk is not judged by today's cut).
        const status = dayStatus(goalOn(cfg, ds), cal);
        const color = status === "none" ? STATUS_COLOR.under : STATUS_COLOR[status];
        cell.setCssStyles({ backgroundColor: color, color: "#fff" });
        cell.createDiv({ text: String(cal), cls: "pa-cal-tag" });
      }
      cell.addClass("pa-clickable");
      cell.onclick = () => { this.selectedDate = ds; this.ctx.refresh(); };
      if (ds === today) cell.addClass("today");
      if (ds === this.selectedDate) cell.addClass("selected");
    }
    const legend = card.createDiv({ cls: "pa-cal-legend" });
    statusLegend(goalOn(cfg, today)).forEach(([c, l]) => {
      const item = legend.createDiv({ cls: "pa-legend-item" });
      const dot = item.createSpan({ cls: "pa-legend-dot" }); dot.style.background = c;
      item.createSpan({ text: l });
    });
  }

  // ---- Calories last 7 days ----
  private renderTrend(root: HTMLElement, calByDay: Map<string, number>, today: string): void {
    const card = root.createDiv({ cls: "pa-panel" });
    card.createEl("h3", { text: t("nutrition.trend"), cls: "pa-panel-title" });
    const labels: string[] = [];
    const values: number[] = [];
    const goals: number[] = [];
    const base = new Date(today + "T00:00:00");
    for (let i = 6; i >= 0; i--) {
      const d = new Date(base); d.setDate(d.getDate() - i);
      const ds = ymd(d);
      labels.push(dayTick(ds));
      values.push(calByDay.get(ds) || 0);
      goals.push(goalOn(this.ctx.config, ds).kcal);
    }
    // The goal line steps where a new goal started.
    drawLineChart(card, labels, [{ name: t("nutrition.calories"), color: "#f59e0b", values }], { goal: goals, height: 220 });
  }

  // ---- First goal: asked the first time Nutrition opens, until set or "Not now" ----
  private renderGoalSetup(root: HTMLElement, today: string): void {
    const cfg = this.ctx.config;
    const panel = root.createDiv({ cls: "pa-panel pa-goal-setup" });
    panel.createEl("h3", { text: t("nutrition.setGoalTitle"), cls: "pa-panel-title" });
    panel.createEl("p", {
      cls: "pa-muted",
      text: t("nutrition.setGoalIntro"),
    });
    const row = panel.createDiv({ cls: "pa-goal-row" });
    const phaseSel = row.createEl("select", { cls: "pa-select" });
    phaseSel.setAttr("aria-label", t("nutrition.phase"));
    PHASES.forEach((p) => phaseSel.createEl("option", { value: p.id, text: `${p.emoji} ${p.label}` }));
    phaseSel.value = "maintain";
    const num = (label: string, value: number, unit: string): HTMLInputElement => {
      const wrap = row.createEl("label", { cls: "pa-goal-field" });
      wrap.createSpan({ text: label, cls: "pa-muted" });
      const input = wrap.createEl("input", { cls: "pa-fit-input" });
      input.type = "number";
      input.min = "0";
      input.value = value ? String(value) : "";
      wrap.createSpan({ text: unit, cls: "pa-muted" });
      return input;
    };
    const kcal = num(t("nutrition.calories"), cfg.calorieTarget, "kcal");
    const protein = num(t("nutrition.protein"), cfg.proteinTarget, "g");
    const carbs = num(t("nutrition.carbs"), cfg.carbsTarget, "g");
    const rule = panel.createDiv({ cls: "pa-muted pa-goal-rule" });
    const showRule = () => rule.setText(t("nutrition.ruleLine", { rule: phaseInfo(phaseSel.value as GoalPhase)?.rule ?? "" }));
    phaseSel.onchange = showRule;
    showRule();
    const burn = averageBurn(this.ctx.store.loadHealthDays(), today);
    if (burn) panel.createDiv({ cls: "pa-muted", text: t("nutrition.burnReference", { kcal: fmtNumber(burn) }) });

    const actions = panel.createDiv({ cls: "pa-active-actions" });
    const save = actions.createEl("button", { text: t("nutrition.saveGoal"), cls: "pa-btn" });
    save.onclick = async () => {
      const input: GoalInput = { phase: phaseSel.value as GoalPhase, kcal: parseFloat(kcal.value) || 0, protein: parseFloat(protein.value) || 0, carbs: parseFloat(carbs.value) || 0 };
      if (!(input.kcal > 0)) { toast(t("nutrition.enterDailyCalories")); return; }
      await this.saveGoal((c) => startGoal(c, today, input, today));
      toast(t("nutrition.goalSaved"));
    };
    const later = actions.createEl("button", { text: t("nutrition.notNow"), cls: "pa-mini-btn" });
    later.onclick = async () => {
      await this.saveGoal((c) => { c.goalPromptDismissed = true; return c; });
      toast(t("nutrition.setLater", { where: t("nutrition.calorieGoal") }));
    };
  }

  // ---- The goal now and its history ----
  private renderGoal(root: HTMLElement, today: string): void {
    const cfg = this.ctx.config;
    const panel = root.createDiv({ cls: "pa-panel pa-goal" });
    const head = panel.createDiv({ cls: "pa-section-head" });
    head.createEl("h3", { text: t("nutrition.calorieGoal"), cls: "pa-panel-title" });
    const change = head.createEl("button", { text: hasChosenGoal(cfg) ? t("nutrition.changeGoal") : t("nutrition.setGoal"), cls: "pa-mini-btn" });
    change.onclick = () => this.openGoalModal(today);

    const periods = goalPeriods(cfg);
    const cur = goalOn(cfg, today);
    const line = (p: (typeof periods)[number]): string => {
      const info = phaseInfo(p.phase);
      const parts = [`${fmtNumber(p.kcal)} kcal`];
      if (p.protein) parts.push(`P ${fmtNumber(p.protein)} g`);
      if (p.carbs) parts.push(`C ${fmtNumber(p.carbs)} g`);
      return `${info ? `${info.emoji} ${info.label}` : t("nutrition.noPhase")} · ${parts.join(" · ")}`;
    };
    const since = (p: (typeof periods)[number]) => (p.from === SINCE_ALWAYS ? "" : ` ${t("nutrition.since", { date: numericDate(p.from + "T00:00:00") })}`);
    panel.createDiv({ cls: "pa-goal-now", text: `${line(cur)}${since(cur)}` });
    const info = phaseInfo(cur.phase);
    panel.createDiv({ cls: "pa-muted", text: info ? t("nutrition.onTargetAt", { rule: info.rule }) : t("nutrition.onTargetLegacy") });

    // By start day, not identity: with no goal saved yet goalPeriods() builds a fresh period on every call, so
    // comparing objects listed today's goal again as "Before".
    const past = periods.filter((p) => p.from !== cur.from).reverse();
    if (!past.length) return;
    const list = panel.createEl("ul", { cls: "pa-goal-history" });
    past.forEach((p) => {
      const when = p.from === SINCE_ALWAYS ? t("nutrition.before") : t("nutrition.fromDate", { date: numericDate(p.from + "T00:00:00") });
      list.createEl("li", { text: `${when}: ${line(p)}` });
    });
  }

  /** New goal from a date (default) or a fix of the goal running today. */
  private openGoalModal(today: string): void {
    const cfg = this.ctx.config;
    const cur = goalOn(cfg, today);
    const chosen = hasChosenGoal(cfg);
    const fields = [
      ...(chosen ? [{
        key: "mode", label: t("nutrition.change"), type: "dropdown" as const, value: "new",
        // Short options: a long one squeezes the label to nothing in the phone's modal.
        options: [{ value: "new", label: t("nutrition.newGoal") }, { value: "fix", label: t("nutrition.fixTypo") }],
      }] : []),
      { key: "from", label: t("nutrition.startsOn"), type: "date" as const, value: today, visibleWhen: (v: Record<string, string>) => v.mode !== "fix" },
      { key: "phase", label: t("nutrition.phase"), type: "dropdown" as const, value: cur.phase ?? "maintain", options: PHASES.map((p) => ({ value: p.id, label: `${p.emoji} ${p.label}` })) },
      { key: "kcal", label: t("nutrition.caloriesKcal"), type: "number" as const, value: cur.kcal || "" },
      { key: "protein", label: t("nutrition.proteinG"), type: "number" as const, value: cur.protein || "" },
      { key: "carbs", label: t("nutrition.carbsG"), type: "number" as const, value: cur.carbs || "" },
    ];
    new FormModal(this.ctx.app, t("nutrition.calorieGoal"), fields, async (v) => {
      const input: GoalInput = { phase: isPhase(v.phase) ? v.phase : undefined, kcal: parseFloat(v.kcal) || 0, protein: parseFloat(v.protein) || 0, carbs: parseFloat(v.carbs) || 0 };
      if (!(input.kcal > 0)) { toast(t("nutrition.enterDailyCalories")); return; }
      const from = /^\d{4}-\d{2}-\d{2}$/.test(v.from) ? v.from : today;
      await this.saveGoal((c) => (v.mode === "fix" ? correctGoal(c, input, today) : startGoal(c, from, input, today)));
      toast(v.mode === "fix" ? t("nutrition.goalFixed") : t("nutrition.newGoalFrom", { date: numericDate(from + "T00:00:00") }));
    }).open();
  }

  private async saveGoal(change: (cfg: PAConfig) => PAConfig): Promise<void> {
    const cfg = await this.ctx.store.loadConfig();
    await this.ctx.store.saveConfig(change(cfg));
    await this.ctx.reloadConfig();
    this.ctx.refresh();
  }

  // ---- Selected day detail (log) ----
  private renderDayDetail(root: HTMLElement, meals: Meal[], logs: MealLog[]): void {
    const ds = this.selectedDate!;
    const dayLogs = logs.filter((l) => l.date === ds);
    const total = dayLogs.reduce((s, l) => s + l.totalCal, 0);
    const panel = root.createDiv({ cls: "pa-panel pa-active" });
    const top = panel.createDiv({ cls: "pa-active-top" });
    top.createEl("h3", { text: `🍴 ${ds} — ${fmtNumber(total)} cal`, cls: "pa-panel-title" });
    const headActions = top.createDiv({ cls: "pa-active-actions" });
    if (dayLogs.length) {
      const delDay = headActions.createEl("button", { text: "🗑", cls: "pa-icon-btn" });
      delDay.setAttr("aria-label", t("nutrition.deleteDayAria"));
      delDay.onclick = () => new ConfirmModal(this.ctx.app, tn("nutrition.deleteDayConfirm", dayLogs.length, { date: ds }), async () => {
        for (const l of dayLogs) await this.ctx.store.deleteMealLog(l);
        this.selectedDate = null;
        this.ctx.refresh();
      }).open();
    }
    const close = headActions.createEl("button", { text: "✕", cls: "pa-icon-btn" });
    close.setAttr("aria-label", t("common.close"));
    close.onclick = () => { this.selectedDate = null; this.ctx.refresh(); };

    if (!dayLogs.length) { panel.createEl("p", { cls: "pa-muted", text: t("nutrition.noMealsDay") }); return; }
    dayLogs.forEach((l) => {
      const meal = meals.find((m) => m.id === l.mealId);
      const card = panel.createDiv({ cls: "pa-card" });
      const tr = card.createDiv({ cls: "pa-card-title-row" });
      tr.createEl("strong", { text: meal ? `${meal.emoji || ""} ${mealLabel(meal)}` : l.mealId || t("nutrition.meal") });
      const del = tr.createEl("button", { text: "🗑", cls: "pa-icon-btn" });
      del.setAttr("aria-label", t("nutrition.deleteLogAria"));
      del.onclick = () => new ConfirmModal(this.ctx.app, t("nutrition.deleteLogConfirm", { meal: meal ? mealLabel(meal) : t("nutrition.mealLower"), cal: fmtNumber(l.totalCal) }), async () => {
        await this.ctx.store.deleteMealLog(l);
        this.ctx.refresh();
      }).open();
      l.items.forEach((it) => card.createDiv({ cls: "pa-muted", text: `${it.name} — ${fmtUpTo(it.qty, 1)}${it.unit} (${fmtNumber(it.cal)} cal)` }));
      card.createDiv({ cls: "pa-macro-total", text: t("nutrition.total", { cal: fmtNumber(l.totalCal) }) });
    });
  }
}
