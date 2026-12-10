// The two jobs that spend X reads for learning. Both batch up to 100 posts per
// call (billed per post returned) and always ask the budget first.
//
//  - recheckDue:      fresh numbers at 5/15/30/60/120 min for starred posts and
//                     posts that look promising. This is what lets us be early.
//  - collectOutcomes: final numbers ~24h later, so the engine knows what really
//                     went viral and can grade and retrain itself.
import { allowance, recordReads } from '../budget.mjs';
import { getDb } from '../db.mjs';
import { upsertFetchedPosts } from '../posts.mjs';
import { loadEnvFile, lookupTweets, mapTweets } from '../../xApi.mjs';

let warnedNoToken = false;
function hasToken(rootDir) {
  const ok = Boolean(loadEnvFile(rootDir).X_API_BEARER_TOKEN);
  if (ok) warnedNoToken = false;
  return ok;
}
/** Say "no token" once, not every minute. */
function noTokenMessage() {
  if (warnedNoToken) return undefined;
  warnedNoToken = true;
  return 'skipped: no X_API_BEARER_TOKEN in .env (learning from existing data only)';
}

async function refresh(ids, category, note, rootDir) {
  if (ids.length === 0) return { requested: 0, returned: 0 };
  const res = await lookupTweets({ ids, rootDir });
  recordReads({ category, reads: res.tweets.length, endpoint: 'tweets lookup', note }, rootDir);
  const mapped = mapTweets({
    tweets: res.tweets,
    users: res.users,
    source: 'Watchlist',
    priority: 'Normal',
    topic: 'All',
    existingSet: new Set(),
    now: Date.now(),
  });
  upsertFetchedPosts(mapped, rootDir);
  // Posts X did not return were deleted or hidden: stop following them.
  const returned = new Set(res.tweets.map((t) => String(t.id)));
  const db = getDb(rootDir);
  for (const id of ids) {
    if (!returned.has(String(id))) {
      db.prepare('UPDATE posts SET next_check_at = NULL WHERE x_post_id = ?').run(String(id));
    }
  }
  return { requested: ids.length, returned: res.tweets.length };
}

/** Re-check posts whose next checkpoint is due. Starred first, then by viral chance. */
export async function recheckDue(rootDir = process.cwd()) {
  if (!hasToken(rootDir)) return noTokenMessage();
  const db = getDb(rootDir);
  const due = db
    .prepare(
      `SELECT p.id, p.x_post_id, COALESCE(a.starred, 0) AS starred
       FROM posts p LEFT JOIN watch_accounts a ON a.id = p.account_id
       WHERE p.next_check_at IS NOT NULL AND p.next_check_at <= ?
       ORDER BY starred DESC, p.viral_score DESC LIMIT 200`
    )
    .all(Date.now());
  if (due.length === 0) return undefined;

  // Starred posts are charged to the starred budget, everything else to re-checks.
  const starredIds = due.filter((d) => d.starred).map((d) => d.x_post_id);
  const otherIds = due.filter((d) => !d.starred).map((d) => d.x_post_id);
  const sAllowed = allowance('starred', Math.min(100, starredIds.length), rootDir);
  const oAllowed = allowance('recheck', Math.min(100, otherIds.length), rootDir);

  const s = await refresh(starredIds.slice(0, sAllowed), 'starred', 'early re-check (starred)', rootDir);
  const o = await refresh(otherIds.slice(0, oAllowed), 'recheck', 'early re-check', rootDir);
  const skipped = starredIds.length - sAllowed + (otherIds.length - oAllowed);
  if (skipped > 0) {
    // Out of budget: push the rest back 10 minutes instead of hammering the check.
    db.prepare('UPDATE posts SET next_check_at = next_check_at + 600000 WHERE next_check_at <= ?').run(Date.now());
  }
  return `re-checked ${s.returned + o.returned} post(s)${skipped ? `, ${skipped} postponed (budget)` : ''}`;
}

/**
 * Final numbers for posts that are 24–72h old and not labelled yet.
 * Watchlist posts and posts we made predictions for come first.
 */
export async function collectOutcomes(rootDir = process.cwd()) {
  if (!hasToken(rootDir)) return noTokenMessage();
  const db = getDb(rootDir);
  const from = new Date(Date.now() - 72 * 3_600_000).toISOString();
  const to = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const rows = db
    .prepare(
      `SELECT p.x_post_id FROM posts p
       WHERE p.is_viral IS NULL AND p.posted_at >= ? AND p.posted_at <= ?
         AND p.x_post_id GLOB '[0-9]*'
         AND NOT EXISTS (SELECT 1 FROM post_snapshots s WHERE s.post_id = p.id AND s.age_min >= 1200)
       ORDER BY (p.account_id IS NOT NULL) DESC, p.viral_score DESC
       LIMIT 300`
    )
    .all(from, to)
    .map((r) => r.x_post_id);
  if (rows.length === 0) return undefined;
  let done = 0;
  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i, i + 100);
    const allowed = allowance('recheck', batch.length, rootDir);
    if (allowed === 0) break;
    const r = await refresh(batch.slice(0, allowed), 'recheck', 'final 24h numbers', rootDir);
    done += r.returned;
    if (allowed < batch.length) break;
  }
  return `collected final numbers for ${done} post(s)`;
}
