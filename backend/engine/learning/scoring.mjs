// Live scoring: every time we learn something new about a post (a new snapshot,
// a new model, a new day's topic heat) its viral chance is recalculated.
import { getDb, getState, nowIso, parseJson } from '../db.mjs';
import { getSettings } from '../settings.mjs';
import { buildFeatures, DEFAULT_GROWTH_CURVE } from './features.mjs';
import { heuristicModel, predict } from './model.mjs';

/** Minutes after posting when promising posts get fresh numbers. */
export const CHECKPOINTS_MIN = [5, 15, 30, 60, 120];

let cached = { id: null, model: null, loadedAt: 0 };

/** The model currently in use (falls back to the hand-tuned starting model). */
export function getActiveModel(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const row = db.prepare('SELECT id, kind, params FROM model_versions WHERE active = 1 ORDER BY id DESC LIMIT 1').get();
  if (!row) return { id: null, model: heuristicModel() };
  if (cached.id === row.id && Date.now() - cached.loadedAt < 60_000) return cached;
  const params = parseJson(row.params, null);
  cached = { id: row.id, model: params || heuristicModel(), loadedAt: Date.now() };
  return cached;
}

export function resetModelCache() {
  cached = { id: null, model: null, loadedAt: 0 };
}

/** Everything scoring needs besides the post itself. */
export function loadContext(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const accounts = new Map(db.prepare('SELECT * FROM watch_accounts').all().map((a) => [a.id, a]));
  const heat = getState(db, 'learning:topicHeat', {});
  const curve = getState(db, 'learning:growthCurve', null) || DEFAULT_GROWTH_CURVE;
  // Hot outside-news stories from the last 12 hours (see news/stories.mjs).
  const since = new Date(Date.now() - 12 * 3_600_000).toISOString();
  const hotStories = db
    .prepare('SELECT heat, keywords FROM news_stories WHERE heat >= 1 AND last_seen_at >= ? AND dismissed = 0')
    .all(since)
    .map((s) => ({ heat: s.heat, keywords: parseJson(s.keywords, []).slice(0, 6) }));
  return { accounts, topicHeat: new Map(Object.entries(heat || {})), curve, hotStories };
}

function snapshotsFor(db, postId) {
  return db
    .prepare('SELECT * FROM post_snapshots WHERE post_id = ? ORDER BY age_min DESC LIMIT 2')
    .all(postId);
}

/**
 * Decide when (if ever) to look at this post again.
 * Starred posts are always followed through every checkpoint; others only while
 * they look promising. Posts older than 2 hours are left to the daily outcome check.
 */
function nextCheckAt(post, score, starred, ageMin) {
  if (!/^\d+$/.test(String(post.x_post_id))) return null;
  if (ageMin > CHECKPOINTS_MIN[CHECKPOINTS_MIN.length - 1] + 10) return null;
  if (!starred) {
    if (ageMin > 30 && score < 0.08) return null; // clearly not taking off
    if (score < 0.2 && !post.account_id) return null; // unknown account, weak start
  }
  const next = CHECKPOINTS_MIN.find((c) => c > ageMin + 1);
  if (!next) return null;
  return new Date(post.posted_at).getTime() + next * 60_000;
}

/**
 * Re-score the given posts from their newest snapshots.
 * Writes posts.viral_score / score_reasons / next_check_at, and a prediction row
 * whenever there is a snapshot we have not scored yet (used to measure accuracy).
 */
export function scorePosts(postIds, rootDir = process.cwd(), ctx = null) {
  if (!postIds || postIds.length === 0) return [];
  const db = getDb(rootDir);
  const context = ctx || loadContext(rootDir);
  const { id: modelId, model } = getActiveModel(rootDir);
  const threshold = getSettings(rootDir).viralThreshold;
  const results = [];
  const now = nowIso();

  for (const id of postIds) {
    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(Number(id));
    if (!post) continue;
    const [snap, prev] = snapshotsFor(db, post.id);
    if (!snap) continue;
    const account = post.account_id ? context.accounts.get(post.account_id) : null;
    const x = buildFeatures({ ...post, categories: parseJson(post.categories, []) }, snap, prev, {
      account,
      topicHeat: context.topicHeat,
      curve: context.curve,
    });
    const { p, reasons } = predict(model, x);
    const ageMin = (Date.now() - new Date(post.posted_at).getTime()) / 60_000;
    const starred = Boolean(account?.starred);
    // When did we first have enough evidence? (the moment this snapshot was taken)
    const evidenceAt = new Date(new Date(post.posted_at).getTime() + snap.age_min * 60_000).toISOString();
    const firstAlert = !post.first_alert_at && p >= threshold ? evidenceAt : post.first_alert_at;

    db.prepare(
      `UPDATE posts SET viral_score = ?, score_at = ?, score_reasons = ?, first_alert_at = ?, next_check_at = ?
       WHERE id = ?`
    ).run(p, now, JSON.stringify(reasons), firstAlert, nextCheckAt(post, p, starred, ageMin), post.id);

    const already = db
      .prepare('SELECT 1 FROM predictions WHERE post_id = ? AND ABS(age_min - ?) < 0.01')
      .get(post.id, snap.age_min);
    if (!already) {
      db.prepare('INSERT INTO predictions (post_id, age_min, model, score) VALUES (?, ?, ?, ?)').run(
        post.id,
        snap.age_min,
        modelId ? `model-${modelId}` : 'heuristic',
        p
      );
    }
    results.push({ id: post.id, p, reasons, crossed: !post.first_alert_at && p >= threshold });
  }
  return results;
}

/** Re-score every post from the last `hours` hours (no X reads). */
export function rescoreRecent(hours = 6, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const since = new Date(Date.now() - hours * 3_600_000).toISOString();
  const ids = db.prepare('SELECT id FROM posts WHERE posted_at >= ?').all(since).map((r) => r.id);
  return scorePosts(ids, rootDir);
}
