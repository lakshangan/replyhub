// The always-on engine worker.  Run with:  npm run worker
//
// It shares the same SQLite file as the web app. Step 0 only runs housekeeping
// jobs; the next steps register more jobs here (tiered watchlist polling,
// re-checks, scoring, alerts, nightly learning) without changing the loop.
//
// Rules for every job:
//   - it must ask budget.allowance() before reading from X, and recordReads() after;
//   - it must be safe to run twice (the worker can restart at any time);
//   - one job failing never stops the others.
import { getDb, getState, nowIso, setState, closeAll } from './engine/db.mjs';
import { expireClaims } from './engine/posts.mjs';
import { ensureSeedData } from './engine/watchlists.mjs';
import { getBudgetStatus } from './engine/budget.mjs';

const TICK_MS = 5_000;
const LEASE_MS = 60_000;
const WORKER_ID = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

/** @type {{ name: string, everyMs: number, run: () => Promise<string|void> | string | void }[]} */
const JOBS = [
  {
    name: 'expire-claims',
    everyMs: 30_000,
    run: () => {
      const n = expireClaims();
      return n > 0 ? `returned ${n} expired claim(s) to New` : undefined;
    },
  },
  {
    name: 'budget-check',
    everyMs: 5 * 60_000,
    run: () => {
      const b = getBudgetStatus();
      const pct = b.cap > 0 ? Math.round((b.used / b.cap) * 100) : 100;
      if (pct >= 90) return `read budget ${pct}% used today (${b.used}/${b.cap})`;
      return undefined;
    },
  },
  // Step 1 adds: poll-starred, poll-watchlist, poll-discovered, recheck-promising
  // Step 2 adds: score-posts, send-alerts, draft-replies
  // Step 3 adds: nightly-outcomes, update-baselines, retier-accounts, daily-report
];

function log(...args) {
  console.log(new Date().toISOString(), '[worker]', ...args);
}

/**
 * Only one worker may run at a time (two would double-spend the X budget).
 * The lease lives in the database and is renewed every tick.
 */
function holdLease(db) {
  const lease = getState(db, 'worker:lease', null);
  const now = Date.now();
  if (lease && lease.id !== WORKER_ID && now - lease.at < LEASE_MS) return false;
  setState(db, 'worker:lease', { id: WORKER_ID, at: now });
  return true;
}

async function main() {
  const db = getDb();
  ensureSeedData();
  const lastRun = new Map();
  const lastResult = new Map();
  let stopping = false;
  let warnedLease = false;

  const shutdown = (sig) => {
    if (stopping) return;
    stopping = true;
    log(`${sig} received, stopping`);
    const lease = getState(db, 'worker:lease', null);
    if (lease?.id === WORKER_ID) setState(db, 'worker:lease', { id: null, at: 0 });
    closeAll();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  log(`started (id ${WORKER_ID}), ${JOBS.length} job(s): ${JOBS.map((j) => j.name).join(', ')}`);

  while (!stopping) {
    if (!holdLease(db)) {
      if (!warnedLease) {
        log('another worker is already running; waiting for it to stop');
        warnedLease = true;
      }
      await new Promise((r) => setTimeout(r, TICK_MS));
      continue;
    }
    warnedLease = false;

    for (const job of JOBS) {
      const due = (lastRun.get(job.name) || 0) + job.everyMs <= Date.now();
      if (!due) continue;
      lastRun.set(job.name, Date.now());
      const started = Date.now();
      try {
        const msg = await job.run();
        lastResult.set(job.name, { ok: true, at: nowIso(), ms: Date.now() - started, msg: msg || null });
        if (msg) log(`${job.name}: ${msg}`);
      } catch (err) {
        lastResult.set(job.name, { ok: false, at: nowIso(), ms: Date.now() - started, msg: err?.message || String(err) });
        log(`${job.name} FAILED:`, err?.message || err);
      }
    }

    setState(db, 'worker:heartbeat', {
      at: nowIso(),
      pid: process.pid,
      id: WORKER_ID,
      jobs: JOBS.map((j) => ({ name: j.name, everyMs: j.everyMs, last: lastResult.get(j.name) || null })),
    });
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}

main().catch((err) => {
  console.error('[worker] fatal:', err);
  process.exit(1);
});
