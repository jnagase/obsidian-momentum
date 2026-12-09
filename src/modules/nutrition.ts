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

/** Renders the Nutrition page, mirroring the Fitness UX (fixed plans + inline editor). */
/**
 * The water stat on Nutrition, with two decimals like the Home Hydration card and the reminders: 250 ml reads
 * "0,25L" of "2,50L", not "0,3L" of "2,5L" (momentum-life-app#73).
 */
export function waterStat(todayLiters: number, goalLiters: number): { label: string; value: string } {
  return { label: `💧 WATER /${fmtDecimal(goalLiters, 2)}L`, value: `${fmtDecimal(todayLiters, 2)}L` };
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
    left.createDiv({ text: "🥗 Nutrition", cls: "pa-h1" });
    left.createDiv({ text: "Daily food tracking", cls: "pa-muted" });
    appendSidebarBtn(left, this.ctx.openSidePanel);

    const rings = head.createDiv({ cls: "pa-ht-rings" });
    const dayN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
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
      const label = i === 0 ? `Today · ${fmtNumber(cal)} cal` : `${dayN[dt.getDay()]} ${dt.getDate()} · ${fmtNumber(cal)} cal`;
      drawRing(rings, pct, color, label, 58);
    }
  }

  // ---- Add a food (fixed bar) — to a plan (recurring) or just today's meal ----
  private renderAddFood(root: HTMLElement, meals: Meal[]): void {
    const panel = root.createDiv({ cls: "pa-panel pa-addfood" });
    const head = panel.createDiv({ cls: "pa-section-head" });
    head.createEl("h4", { text: "🔎 Add a food — pick the meal, then add to the plan or just to today", cls: "pa-panel-title" });
    const water = head.createEl("button", { text: "💧 +250ml", cls: "pa-mini-btn" });
    water.onclick = async () => { await this.ctx.store.addWater(todayLocal(), 0.25); this.ctx.refresh(); toast("💧 +250ml"); };

    const row = panel.createDiv({ cls: "pa-addfood-row" });
    const nameInput = row.createEl("input", { cls: "pa-addfood-name", placeholder: "Food name…" });
    nameInput.value = this.addForm.name;
    nameInput.oninput = () => { this.addForm.name = nameInput.value; this.clearFoodBasis(); };

    const qty = row.createEl("input", { cls: "pa-fit-input" });
    qty.type = "number"; qty.value = this.addForm.qty; qty.title = "Qty (g)";

    const cal = row.createEl("input", { cls: "pa-fit-input" });
    cal.type = "number"; cal.placeholder = "Cal"; cal.value = this.addForm.cal;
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
    SLOTS.forEach((s) => { const o = mealSel.createEl("option", { text: s.name, value: s.id }); if (s.id === this.addForm.meal) o.selected = true; });
    mealSel.onchange = () => (this.addForm.meal = mealSel.value);

    // Open Food Facts search button + results panel.
    const searchBtn = row.createEl("button", { text: "🔎 Search", cls: "pa-mini-btn" });
    const results = panel.createDiv({ cls: "pa-food-results" });
    results.hide();

    const doSearch = async () => {
      const q = this.addForm.name.trim();
      if (!q) { toast("Type a food name to search."); return; }
      results.empty(); results.show();
      results.createDiv({ cls: "pa-muted", text: `Searching “${q}” on Open Food Facts…` });
      searchBtn.disabled = true;
      try {
        const found = await searchFoods(q, 20);
        results.empty();
        if (!found.length) { results.createDiv({ cls: "pa-muted", text: "No results found." }); return; }
        found.forEach((f) => this.renderFoodResult(results, f, nameInput, qty, cal));
      } catch (e) {
        results.empty();
        results.createDiv({ cls: "pa-muted", text: "Search failed (check your connection). You can still enter the food manually." });
        console.error("Open Food Facts search error", e);
      } finally {
        searchBtn.disabled = false;
      }
    };
    searchBtn.onclick = doSearch;
    nameInput.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); void doSearch(); } };

    const buildItem = (): MealItem | null => {
      const name = this.addForm.name.trim();
      if (!name) { toast("Enter a food name."); return null; }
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
    const toDay = row.createEl("button", { text: isPast ? `+ add to ${targetDate}` : "+ add to today", cls: "pa-btn" });
    toDay.onclick = async () => {
      const item = buildItem();
      if (!item) return;
      await this.ctx.store.logMeal(targetMeal(), [item], targetDate);
      this.resetAddForm();
      this.selectedDate = targetDate;
      this.ctx.refresh();
      toast(`Logged ${item.name} to ${targetMeal().name}${isPast ? ` (${targetDate})` : ""}`);
    };
    const toPlan = row.createEl("button", { text: "+ add to plan", cls: "pa-mini-btn" });
    toPlan.onclick = async () => {
      const item = buildItem();
      if (!item) return;
      const meal = targetMeal();
      await this.ctx.store.saveMeal({ id: meal.id, name: meal.name, emoji: meal.emoji, items: [...meal.items, item] });
      this.resetAddForm();
      this.ctx.refresh();
      toast(`Added ${item.name} to ${meal.name} plan`);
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
      toast(`Selected ${f.name} — ${fmtNumber(Number(this.addForm.cal) || 0)} cal for ${fmtUpTo(q, 1)}g`);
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
    head.createEl("h3", { text: "🍽️ meal plan — 4 fixed slots · tap a card to edit", cls: "pa-panel-title" });
    const water = head.createEl("button", { text: "💧 +250ml", cls: "pa-mini-btn" });
    water.onclick = async () => { await this.ctx.store.addWater(todayLocal(), 0.25); this.ctx.refresh(); toast("💧 +250ml"); };

    const grid = panel.createDiv({ cls: "pa-plan-grid" });
    meals.forEach((m) => {
      const card = grid.createDiv({ cls: "pa-plan-card pa-clickable" + (this.selectedMeal === m.id ? " on" : "") });
      card.onclick = () => { this.selectedMeal = this.selectedMeal === m.id ? null : m.id; this.ctx.refresh(); };
      card.createDiv({ text: `${m.emoji || ""} ${m.name} (${fmtNumber(m.totalCal)} cal)`.trim(), cls: "pa-plan-title" });
      const listEl = card.createDiv({ cls: "pa-plan-list" });
      if (!m.items.length) listEl.createDiv({ cls: "pa-muted", text: "No items" });
      else m.items.forEach((it) => listEl.createDiv({ cls: "pa-plan-ex", text: `${it.name} — ${it.qty} ${it.unit}` }));
    });
  }

  // ---- Meal editor (below plans) ----
  private renderMealEditor(root: HTMLElement, meals: Meal[]): void {
    const meal = meals.find((m) => m.id === this.selectedMeal);
    if (!meal) return;
    const panel = root.createDiv({ cls: "pa-panel pa-active" });
    const top = panel.createDiv({ cls: "pa-active-top" });
    top.createEl("h3", { text: `${meal.emoji || ""} ${meal.name}`.trim(), cls: "pa-panel-title" });
    const totalEl = top.createSpan({ cls: "pa-muted" });

    const table = panel.createEl("table", { cls: "pa-fit-table" });
    const thr = table.createEl("thead").createEl("tr");
    ["✓", "Food", "Qty", "Unit", "Calories", ""].forEach((h) => thr.createEl("th", { text: h }));
    const tbody = table.createEl("tbody");

    const recalc = () => {
      let sum = 0;
      tbody.querySelectorAll("tr").forEach((tr) => {
        const chk = tr.querySelector("input.pa-it-check") as HTMLInputElement;
        const calIn = tr.querySelector("input.pa-it-cal") as HTMLInputElement;
        if (chk?.checked) sum += parseInt(calIn.value) || 0;
      });
      totalEl.setText(`Estimated total: ${fmtNumber(sum)} cal`);
    };

    if (!meal.items.length) {
      panel.createEl("p", { cls: "pa-muted", text: "No items in this plan yet. Add a food below." });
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
    const confirm = actions.createEl("button", { text: targetDate === todayLocal() ? "✓ confirm meal" : `✓ confirm meal for ${targetDate}`, cls: "pa-btn" });
    confirm.onclick = async () => {
      const eaten = this.readRows(tbody, meal, true);
      if (!eaten.length) { toast("Check at least one item."); return; }
      await this.ctx.store.logMeal(meal, eaten, targetDate);
      this.selectedMeal = null;
      this.selectedDate = targetDate; // show the log at the bottom
      this.ctx.refresh();
      toast(`✓ ${meal.name} confirmed${targetDate !== todayLocal() ? ` (${targetDate})` : ""}`);
    };
    const save = actions.createEl("button", { text: "💾 Save plan", cls: "pa-mini-btn" });
    save.onclick = async () => { await this.ctx.store.saveMeal({ id: meal.id, name: meal.name, emoji: meal.emoji, items: this.readRows(tbody, meal, false) }); this.ctx.refresh(); toast("💾 Plan saved"); };
    const close = actions.createEl("button", { text: "Close", cls: "pa-mini-btn" });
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
    stat("🥗 CALORIES TODAY", fmtNumber(consumed));
    const phase = phaseInfo(goalOn(cfg, today).phase);
    stat(phase ? `🎯 GOAL · ${phase.label.toUpperCase()}` : "🎯 DAILY GOAL", fmtNumber(cfg.calorieTarget), "var(--text-accent)");
    const goalStat = row.lastElementChild as HTMLElement;
    goalStat.addClass("pa-clickable");
    goalStat.setAttr("aria-label", "Change the calorie goal");
    goalStat.onclick = () => this.openGoalModal(today);
    stat("➖ REMAINING", fmtNumber(remaining), remaining >= 0 ? "#16a34a" : "#ef4444");
    const ws = waterStat(waterToday, cfg.waterTarget);
    stat(ws.label, ws.value, "#3b82f6");
  }

  // ---- Calendar ----
  private renderCalendar(root: HTMLElement, calByDay: Map<string, number>): void {
    const cfg = this.ctx.config;
    const card = root.createDiv({ cls: "pa-panel" });
    card.createEl("h3", { text: "📅 Meal calendar", cls: "pa-panel-title" });
    const header = card.createDiv({ cls: "pa-cal-head" });
    const prev = header.createEl("button", { text: "←", cls: "pa-icon-btn" });
    header.createSpan({ text: wordsDate(new Date(this.calYear, this.calMonth, 1), { month: "long", year: "numeric" }), cls: "pa-cal-title" });
    const next = header.createEl("button", { text: "→", cls: "pa-icon-btn" });
    prev.onclick = () => { this.calMonth--; if (this.calMonth < 0) { this.calMonth = 11; this.calYear--; } this.ctx.refresh(); };
    next.onclick = () => { this.calMonth++; if (this.calMonth > 11) { this.calMonth = 0; this.calYear++; } this.ctx.refresh(); };

    const dow = card.createDiv({ cls: "pa-cal-dow-row" });
    ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].forEach((d) => dow.createDiv({ text: d, cls: "pa-cal-dow" }));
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
    card.createEl("h3", { text: "📈 Calories last 7 days", cls: "pa-panel-title" });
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
    drawLineChart(card, labels, [{ name: "Calories", color: "#f59e0b", values }], { goal: goals, height: 220 });
  }

  // ---- First goal: asked the first time Nutrition opens, until set or "Not now" ----
  private renderGoalSetup(root: HTMLElement, today: string): void {
    const cfg = this.ctx.config;
    const panel = root.createDiv({ cls: "pa-panel pa-goal-setup" });
    panel.createEl("h3", { text: "🎯 Set your calorie goal", cls: "pa-panel-title" });
    panel.createEl("p", {
      cls: "pa-muted",
      text: "Pick the phase you are in and your daily goal. Each day is judged by the goal it had, so a new goal later never rewrites the past.",
    });
    const row = panel.createDiv({ cls: "pa-goal-row" });
    const phaseSel = row.createEl("select", { cls: "pa-select" });
    phaseSel.setAttr("aria-label", "Phase");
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
    const kcal = num("Calories", cfg.calorieTarget, "kcal");
    const protein = num("Protein", cfg.proteinTarget, "g");
    const carbs = num("Carbs", cfg.carbsTarget, "g");
    const rule = panel.createDiv({ cls: "pa-muted pa-goal-rule" });
    const showRule = () => rule.setText(`A day counts as on target at ${phaseInfo(phaseSel.value as GoalPhase)?.rule}.`);
    phaseSel.onchange = showRule;
    showRule();
    const burn = averageBurn(this.ctx.store.loadHealthDays(), today);
    if (burn) panel.createDiv({ cls: "pa-muted", text: `For reference: you burned about ${fmtNumber(burn)} kcal a day over the last 14 days (Health).` });

    const actions = panel.createDiv({ cls: "pa-active-actions" });
    const save = actions.createEl("button", { text: "Save goal", cls: "pa-btn" });
    save.onclick = async () => {
      const input: GoalInput = { phase: phaseSel.value as GoalPhase, kcal: parseFloat(kcal.value) || 0, protein: parseFloat(protein.value) || 0, carbs: parseFloat(carbs.value) || 0 };
      if (!(input.kcal > 0)) { toast("Enter your daily calories."); return; }
      await this.saveGoal((c) => startGoal(c, today, input, today));
      toast("🎯 Goal saved");
    };
    const later = actions.createEl("button", { text: "Not now", cls: "pa-mini-btn" });
    later.onclick = async () => {
      await this.saveGoal((c) => { c.goalPromptDismissed = true; return c; });
      toast("You can set it any time in “🎯 Calorie goal”.");
    };
  }

  // ---- The goal now and its history ----
  private renderGoal(root: HTMLElement, today: string): void {
    const cfg = this.ctx.config;
    const panel = root.createDiv({ cls: "pa-panel pa-goal" });
    const head = panel.createDiv({ cls: "pa-section-head" });
    head.createEl("h3", { text: "🎯 Calorie goal", cls: "pa-panel-title" });
    const change = head.createEl("button", { text: hasChosenGoal(cfg) ? "Change goal" : "Set goal", cls: "pa-mini-btn" });
    change.onclick = () => this.openGoalModal(today);

    const periods = goalPeriods(cfg);
    const cur = goalOn(cfg, today);
    const line = (p: (typeof periods)[number]): string => {
      const info = phaseInfo(p.phase);
      const parts = [`${fmtNumber(p.kcal)} kcal`];
      if (p.protein) parts.push(`P ${fmtNumber(p.protein)} g`);
      if (p.carbs) parts.push(`C ${fmtNumber(p.carbs)} g`);
      return `${info ? `${info.emoji} ${info.label}` : "No phase"} · ${parts.join(" · ")}`;
    };
    const since = (p: (typeof periods)[number]) => (p.from === SINCE_ALWAYS ? "" : ` since ${numericDate(p.from + "T00:00:00")}`);
    panel.createDiv({ cls: "pa-goal-now", text: `${line(cur)}${since(cur)}` });
    const info = phaseInfo(cur.phase);
    panel.createDiv({ cls: "pa-muted", text: info ? `On target at ${info.rule}.` : "On target when the day stays at or under the goal. Pick a phase to judge days by it." });

    // By start day, not identity: with no goal saved yet goalPeriods() builds a fresh period on every call, so
    // comparing objects listed today's goal again as "Before".
    const past = periods.filter((p) => p.from !== cur.from).reverse();
    if (!past.length) return;
    const list = panel.createEl("ul", { cls: "pa-goal-history" });
    past.forEach((p) => {
      const when = p.from === SINCE_ALWAYS ? "Before" : `From ${numericDate(p.from + "T00:00:00")}`;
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
        key: "mode", label: "Change", type: "dropdown" as const, value: "new",
        // Short options: a long one squeezes the label to nothing in the phone's modal.
        options: [{ value: "new", label: "New goal" }, { value: "fix", label: "Fix a typo" }],
      }] : []),
      { key: "from", label: "Starts on", type: "date" as const, value: today, visibleWhen: (v: Record<string, string>) => v.mode !== "fix" },
      { key: "phase", label: "Phase", type: "dropdown" as const, value: cur.phase ?? "maintain", options: PHASES.map((p) => ({ value: p.id, label: `${p.emoji} ${p.label}` })) },
      { key: "kcal", label: "Calories (kcal)", type: "number" as const, value: cur.kcal || "" },
      { key: "protein", label: "Protein (g)", type: "number" as const, value: cur.protein || "" },
      { key: "carbs", label: "Carbs (g)", type: "number" as const, value: cur.carbs || "" },
    ];
    new FormModal(this.ctx.app, "🎯 Calorie goal", fields, async (v) => {
      const input: GoalInput = { phase: isPhase(v.phase) ? v.phase : undefined, kcal: parseFloat(v.kcal) || 0, protein: parseFloat(v.protein) || 0, carbs: parseFloat(v.carbs) || 0 };
      if (!(input.kcal > 0)) { toast("Enter your daily calories."); return; }
      const from = /^\d{4}-\d{2}-\d{2}$/.test(v.from) ? v.from : today;
      await this.saveGoal((c) => (v.mode === "fix" ? correctGoal(c, input, today) : startGoal(c, from, input, today)));
      toast(v.mode === "fix" ? "🎯 Goal fixed" : `🎯 New goal from ${numericDate(from + "T00:00:00")}`);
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
      delDay.setAttr("aria-label", "Delete this day's meal logs");
      delDay.onclick = () => new ConfirmModal(this.ctx.app, `Delete all ${dayLogs.length} meal log${dayLogs.length === 1 ? "" : "s"} for ${ds}?`, async () => {
        for (const l of dayLogs) await this.ctx.store.deleteMealLog(l);
        this.selectedDate = null;
        this.ctx.refresh();
      }).open();
    }
    const close = headActions.createEl("button", { text: "✕", cls: "pa-icon-btn" });
    close.setAttr("aria-label", "Close");
    close.onclick = () => { this.selectedDate = null; this.ctx.refresh(); };

    if (!dayLogs.length) { panel.createEl("p", { cls: "pa-muted", text: "No meals logged this day. Use the \u201cadd a food\u201d bar above to log food for this date." }); return; }
    dayLogs.forEach((l) => {
      const meal = meals.find((m) => m.id === l.mealId);
      const card = panel.createDiv({ cls: "pa-card" });
      const tr = card.createDiv({ cls: "pa-card-title-row" });
      tr.createEl("strong", { text: meal ? `${meal.emoji || ""} ${meal.name}` : l.mealId || "Meal" });
      const del = tr.createEl("button", { text: "🗑", cls: "pa-icon-btn" });
      del.setAttr("aria-label", "Delete this meal log");
      del.onclick = () => new ConfirmModal(this.ctx.app, `Delete this ${meal ? meal.name : "meal"} log (${fmtNumber(l.totalCal)} cal)?`, async () => {
        await this.ctx.store.deleteMealLog(l);
        this.ctx.refresh();
      }).open();
      l.items.forEach((it) => card.createDiv({ cls: "pa-muted", text: `${it.name} — ${fmtUpTo(it.qty, 1)}${it.unit} (${fmtNumber(it.cal)} cal)` }));
      card.createDiv({ cls: "pa-macro-total", text: `Total: ${fmtNumber(l.totalCal)} cal` });
    });
  }
}
