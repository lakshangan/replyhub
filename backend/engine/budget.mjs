// Read-budget ledger: every billed X read is recorded here, and nothing may
// read from X once the day's cap (overall or per category) is used up.
import { getDb, utcDay } from './db.mjs';
import { BUDGET_CATEGORIES, getSettings } from './settings.mjs';

function usedToday(db, day) {
  const rows = db
    .prepare('SELECT category, SUM(reads) AS reads FROM read_ledger WHERE day = ? GROUP BY category')
    .all(day);
  const used = Object.fromEntries(BUDGET_CATEGORIES.map((c) => [c, 0]));
  for (const r of rows) used[r.category] = (used[r.category] || 0) + Number(r.reads || 0);
  return used;
}

/** Today's budget picture: cap, used and remaining, overall and per category. */
export function getBudgetStatus(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const settings = getSettings(rootDir);
  const day = utcDay();
  const used = usedToday(db, day);
  const cap = settings.dailyReadCap;
  const totalUsed = Object.values(used).reduce((a, b) => a + b, 0);
  const totalRemaining = Math.max(0, cap - totalUsed);

  const categories = {};
  for (const cat of BUDGET_CATEGORIES) {
    const share = settings.budgetShares[cat] ?? 0;
    const catCap = Math.floor((cap * share) / 100);
    // Starred may use anything still left in the day, beyond its own share.
    const remaining =
      cat === 'starred'
        ? totalRemaining
        : Math.max(0, Math.min(catCap - used[cat], totalRemaining));
    categories[cat] = { share, cap: catCap, used: used[cat], remaining };
  }

  return {
    day,
    cap,
    used: totalUsed,
    remaining: totalRemaining,
    costPerReadUsd: settings.costPerReadUsd,
    spentUsd: Number((totalUsed * settings.costPerReadUsd).toFixed(4)),
    capUsd: Number((cap * settings.costPerReadUsd).toFixed(2)),
    categories,
  };
}

/**
 * How many reads `category` may spend right now, up to `wanted`.
 * Returns 0 when the budget is exhausted.
 */
export function allowance(category, wanted, rootDir = process.cwd()) {
  if (!BUDGET_CATEGORIES.includes(category)) {
    throw new Error(`Unknown budget category: ${category}`);
  }
  const status = getBudgetStatus(rootDir);
  return Math.max(0, Math.min(Number(wanted) || 0, status.categories[category].remaining));
}

export class BudgetExceededError extends Error {
  constructor(category, status) {
    super(
      `Daily X read budget reached for "${category}" (${status.used}/${status.cap} reads used today, UTC). ` +
        'Raise the cap in Admin settings or wait for tomorrow.'
    );
    this.status = 429;
    this.code = 'READ_BUDGET_EXCEEDED';
  }
}

/** Throws BudgetExceededError unless at least `minReads` are available. */
export function requireAllowance(category, minReads, rootDir = process.cwd()) {
  const allowed = allowance(category, minReads, rootDir);
  if (allowed < minReads) throw new BudgetExceededError(category, getBudgetStatus(rootDir));
  return allowed;
}

/** Record reads that X actually returned (and billed). */
export function recordReads(
  { category, reads, endpoint, note = '', userId = null },
  rootDir = process.cwd()
) {
  const n = Math.max(0, Math.round(Number(reads) || 0));
  if (n === 0) return;
  if (!BUDGET_CATEGORIES.includes(category)) {
    throw new Error(`Unknown budget category: ${category}`);
  }
  const db = getDb(rootDir);
  const { costPerReadUsd } = getSettings(rootDir);
  db.prepare(
    `INSERT INTO read_ledger (day, category, endpoint, reads, cost_usd, note, user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(utcDay(), category, endpoint, n, Number((n * costPerReadUsd).toFixed(4)), note, userId);
}

/** Daily totals for the last `days` days, for the API Cost page. */
export function getBudgetHistory(days = 30, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const since = utcDay(new Date(Date.now() - (days - 1) * 86_400_000));
  const rows = db
    .prepare(
      `SELECT day, category, SUM(reads) AS reads, SUM(cost_usd) AS cost
       FROM read_ledger WHERE day >= ? GROUP BY day, category ORDER BY day`
    )
    .all(since);
  const byDay = new Map();
  for (const r of rows) {
    const entry = byDay.get(r.day) || { day: r.day, reads: 0, costUsd: 0, byCategory: {} };
    entry.reads += Number(r.reads);
    entry.costUsd = Number((entry.costUsd + Number(r.cost)).toFixed(4));
    entry.byCategory[r.category] = Number(r.reads);
    byDay.set(r.day, entry);
  }
  return [...byDay.values()];
}
