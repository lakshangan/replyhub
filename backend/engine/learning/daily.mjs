// The daily learning loop. Runs once per UTC day (worker) or on demand (Admin).
//
//  1. Label outcomes: did yesterday's posts really go viral?
//  2. Grade ourselves: how good were the predictions we made in their first minutes?
//  3. Update every account's baseline (usual engagement, hit rate, active hours).
//  4. Measure how posts grow over time (the growth curve used for "ahead of pace").
//  5. Compare the latest day with the 7 days before it: which topics, hooks, formats,
//     hours and follower tiers are rising or falling. Hot topics feed back into scoring.
//  6. Retrain the model on everything labelled so far; keep it only if it beats the
//     current one on the newest data.
//  7. Write the daily report (one row per day = the learning curve).
import { getDb, getState, nowIso, parseJson, setState, tx, utcDay } from '../db.mjs';
import { writeAudit } from '../audit.mjs';
import { getSettings } from '../settings.mjs';
import {
  buildFeatures,
  DEFAULT_GROWTH_CURVE,
  engagement,
  followerTier,
  hourBucket,
} from './features.mjs';
import { evaluate, heuristicModel, MIN_POSITIVES, MIN_SAMPLES, predict, trainLogistic } from './model.mjs';
import { loadContext, rescoreRecent, resetModelCache } from './scoring.mjs';

const DAY_MS = 86_400_000;
/** A post's numbers are treated as final once a snapshot is at least this old. */
const FINAL_AGE_MIN = 20 * 60;

function median(values) {
  const a = values.filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
  if (a.length === 0) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

function percentile(values, q) {
  const a = values.filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
  if (a.length === 0) return null;
  return a[Math.min(a.length - 1, Math.floor(q * a.length))];
}

// ---------------------------------------------------------------- 1. outcomes

/**
 * Decide whether a post went viral, relative to what is normal for it:
 *  - huge in absolute terms (1M+ views or 10K+ likes), or
 *  - a breakout: small account reaching 10x its followers (and 50K+ views), or
 *  - 3x+ the account's usual engagement (when we know the account), or
 *  - top 10% for its follower tier over the last 30 days.
 */
export function judgeOutcome(post, finalSnap, account, tierP90) {
  const eng = engagement(finalSnap);
  const views = Number(finalSnap.views) || 0;
  const likes = Number(finalSnap.likes) || 0;
  const followers = Number(post.author_followers) || 0;
  if (views >= 1_000_000) return { viral: true, reason: '1M+ views', eng };
  if (likes >= 10_000) return { viral: true, reason: '10K+ likes', eng };
  if (followers > 0 && followers < 50_000 && views >= Math.max(50_000, 10 * followers)) {
    return { viral: true, reason: 'Breakout: 10x its follower count in views', eng };
  }
  if (account && account.labeled_posts >= 8 && account.median_engagement > 0) {
    if (eng >= 3 * account.median_engagement && eng >= 50) {
      return { viral: true, reason: `${(eng / account.median_engagement).toFixed(1)}x this account’s usual engagement`, eng };
    }
    return { viral: false, reason: 'Normal for this account', eng };
  }
  if (tierP90 !== null && tierP90 !== undefined && eng >= tierP90 && eng >= 50) {
    return { viral: true, reason: 'Top 10% for its follower tier', eng };
  }
  return { viral: false, reason: tierP90 === null ? 'Below absolute thresholds' : 'Below its tier’s top 10%', eng };
}

/** Median without one value (so a post is never compared with itself). */
function medianWithout(values, skipIndex) {
  return median(values.filter((_, i) => i !== skipIndex));
}

/**
 * Label every post whose numbers are final. Returns the ids labelled now.
 *
 * Two passes, so even the very first batch can be judged: first every final
 * engagement is recorded, then each post is compared with the account's other
 * posts and with its follower tier (always leaving the post itself out).
 */
export function labelOutcomes(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const candidates = db
    .prepare(
      `SELECT p.*, (SELECT MAX(s.age_min) FROM post_snapshots s WHERE s.post_id = p.id) AS max_age
       FROM posts p WHERE p.is_viral IS NULL`
    )
    .all()
    .filter((p) => p.max_age >= FINAL_AGE_MIN);
  if (candidates.length === 0) return [];

  // Pass 1: final engagement for every candidate.
  const finals = new Map();
  tx(db, () => {
    for (const post of candidates) {
      const finalSnap = db
        .prepare('SELECT * FROM post_snapshots WHERE post_id = ? ORDER BY age_min DESC LIMIT 1')
        .get(post.id);
      finals.set(post.id, finalSnap);
      db.prepare('UPDATE posts SET outcome_engagement = ? WHERE id = ?').run(engagement(finalSnap), post.id);
    }
  });

  // Pass 2: compare with the account's other posts (60 days) and the tier's (30 days).
  const since60 = new Date(Date.now() - 60 * DAY_MS).toISOString();
  const since30 = new Date(Date.now() - 30 * DAY_MS).toISOString();
  const pool = db
    .prepare('SELECT id, account_id, author_followers, outcome_engagement, posted_at FROM posts WHERE outcome_engagement IS NOT NULL AND posted_at >= ?')
    .all(since60);
  const byAccount = new Map();
  const byTier = new Map();
  for (const r of pool) {
    if (r.account_id) {
      if (!byAccount.has(r.account_id)) byAccount.set(r.account_id, []);
      byAccount.get(r.account_id).push(r);
    }
    if (r.posted_at >= since30) {
      const t = followerTier(r.author_followers);
      if (!byTier.has(t)) byTier.set(t, []);
      byTier.get(t).push(r.outcome_engagement);
    }
  }
  const tierP90 = new Map([...byTier].map(([t, v]) => [t, v.length >= 30 ? percentile(v, 0.9) : null]));

  const labelled = [];
  tx(db, () => {
    for (const post of candidates) {
      let baseline = null;
      const mine = post.account_id ? byAccount.get(post.account_id) || [] : [];
      if (mine.length > 1) {
        const values = mine.map((r) => r.outcome_engagement);
        const self = mine.findIndex((r) => r.id === post.id);
        baseline = { labeled_posts: mine.length - (self >= 0 ? 1 : 0), median_engagement: medianWithout(values, self) };
      }
      const verdict = judgeOutcome(post, finals.get(post.id), baseline, tierP90.get(followerTier(post.author_followers)) ?? null);
      db.prepare(
        'UPDATE posts SET outcome_engagement = ?, outcome_at = ?, is_viral = ?, viral_reason = ?, next_check_at = NULL WHERE id = ?'
      ).run(verdict.eng, nowIso(), verdict.viral ? 1 : 0, verdict.reason, post.id);
      labelled.push({ id: post.id, viral: verdict.viral, handle: post.author_handle, accountId: post.account_id });
    }
  });
  return labelled;
}

/** Authors we do not watch whose posts went viral become "Discovered" suggestions. */
function suggestDiscoveredAccounts(db, labelled) {
  let added = 0;
  for (const l of labelled) {
    if (!l.viral || l.accountId) continue;
    const handle = String(l.handle || '').replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) continue;
    const res = db
      .prepare(
        `INSERT OR IGNORE INTO watch_accounts (handle, name, source, tier, enabled) VALUES (?, ?, 'discovered', 'C', 1)`
      )
      .run(handle, handle);
    if (res.changes > 0) added += 1;
    const acc = db.prepare('SELECT id FROM watch_accounts WHERE handle = ?').get(handle);
    if (acc) db.prepare('UPDATE posts SET account_id = ? WHERE account_id IS NULL AND lower(author_handle) = lower(?)').run(acc.id, `@${handle}`);
  }
  return added;
}

// ---------------------------------------------------------------- 3. baselines

export function updateBaselines(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const since = new Date(Date.now() - 60 * DAY_MS).toISOString();
  const accounts = db.prepare('SELECT id FROM watch_accounts').all();
  tx(db, () => {
    for (const a of accounts) {
      const posts = db
        .prepare(
          'SELECT likes, views, outcome_engagement, is_viral, posted_at FROM posts WHERE account_id = ? AND posted_at >= ?'
        )
        .all(a.id, since);
      const labelled = posts.filter((p) => p.is_viral !== null);
      const hours = new Array(24).fill(0);
      for (const p of posts) hours[new Date(p.posted_at).getUTCHours()] += 1;
      db.prepare(
        `UPDATE watch_accounts SET median_engagement = ?, labeled_posts = ?, viral_hits = ?,
           median_likes = ?, median_views = ?, active_hours = ?, updated_at = ? WHERE id = ?`
      ).run(
        median(labelled.map((p) => p.outcome_engagement)),
        labelled.length,
        labelled.filter((p) => p.is_viral === 1).length,
        median(labelled.map((p) => p.likes)),
        median(labelled.map((p) => p.views)),
        JSON.stringify(hours),
        nowIso(),
        a.id
      );
    }
  });
}

/**
 * Move watchlist accounts between tier A (checked every 5 min) and B (every 15 min).
 * The top quarter by viral hit rate goes to A, the rest to B. Needs 5+ posts with
 * known outcomes; starred accounts
 * stay in S and discovered ones in C, because those are the team's choice.
 */
export function retierAccounts(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const rows = db
    .prepare(`SELECT id, handle, tier, labeled_posts, viral_hits FROM watch_accounts WHERE starred = 0 AND source != 'discovered'`)
    .all();
  const rated = rows
    .filter((r) => r.labeled_posts >= 5)
    .map((r) => ({ ...r, rate: (r.viral_hits + 0.5) / (r.labeled_posts + 5) }));
  const sorted = [...rated].sort((a, b) => b.rate - a.rate);
  const topQuarter = new Set(sorted.slice(0, Math.ceil(sorted.length / 4)).map((r) => r.id));
  const changes = [];
  tx(db, () => {
    for (const r of rows) {
      const rr = rated.find((x) => x.id === r.id);
      // Not enough history yet: leave the tier alone (S from an old star falls back to B).
      const next = rr ? (topQuarter.has(r.id) ? 'A' : 'B') : r.tier === 'A' ? 'A' : 'B';
      if (next !== r.tier) {
        db.prepare('UPDATE watch_accounts SET tier = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), r.id);
        changes.push({ handle: `@${r.handle}`, from: r.tier, to: next });
      }
    }
  });
  return changes;
}

// ---------------------------------------------------------------- 4. growth curve

export function learnGrowthCurve(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const rows = db
    .prepare(
      `SELECT s.age_min, s.likes, s.reposts, s.replies, s.quotes, s.bookmarks, p.outcome_engagement
       FROM post_snapshots s JOIN posts p ON p.id = s.post_id
       WHERE p.outcome_engagement > 20 AND s.age_min < ?`
    )
    .all(FINAL_AGE_MIN);
  const curve = DEFAULT_GROWTH_CURVE.map(([age, share]) => {
    const lo = age * 0.6;
    const hi = age * 1.4;
    const shares = rows
      .filter((r) => r.age_min >= lo && r.age_min <= hi)
      .map((r) => Math.min(1, engagement(r) / r.outcome_engagement));
    const m = shares.length >= 30 ? median(shares) : null;
    return [age, m ?? share];
  });
  // Keep it increasing.
  for (let i = 1; i < curve.length; i += 1) curve[i][1] = Math.max(curve[i][1], curve[i - 1][1]);
  curve[curve.length - 1][1] = 1;
  setState(db, 'learning:growthCurve', curve);
  return curve;
}

// ---------------------------------------------------------------- 5. patterns

const DIMENSIONS = {
  topic: (p) => parseJson(p.categories, []),
  hook: (p) => (p.hook ? [p.hook] : []),
  format: (p) => (p.format ? [p.format] : []),
  hour: (p) => [hourBucket(new Date(p.posted_at).getUTCHours())],
  tier: (p) => [followerTier(p.author_followers)],
};

function groupStats(posts, keyFn) {
  const groups = new Map();
  for (const p of posts) {
    for (const k of keyFn(p)) {
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(p);
    }
  }
  const out = {};
  for (const [k, list] of groups) {
    out[k] = {
      n: list.length,
      viral: list.filter((p) => p.is_viral === 1).length,
      rate: list.filter((p) => p.is_viral === 1).length / list.length,
      medianEngagement: median(list.map((p) => p.outcome_engagement)),
    };
  }
  return out;
}

/**
 * Latest labelled day vs the 7 days before it, for every dimension.
 * lift = how much more often this value went viral than average (1 = average).
 * change = latest day's viral rate vs the previous 7 days (positive = rising).
 */
export function comparePatterns(rootDir = process.cwd(), now = Date.now()) {
  const db = getDb(rootDir);
  const latestStart = new Date(now - 2 * DAY_MS).toISOString();
  const latestEnd = new Date(now - DAY_MS).toISOString();
  const prevStart = new Date(now - 9 * DAY_MS).toISOString();
  const all = db
    .prepare('SELECT * FROM posts WHERE is_viral IS NOT NULL AND posted_at >= ? AND posted_at < ?')
    .all(prevStart, latestEnd);
  const latest = all.filter((p) => p.posted_at >= latestStart);
  const previous = all.filter((p) => p.posted_at < latestStart);
  const latestViral = latest.filter((p) => p.is_viral === 1).length;
  const overall = latest.length ? latestViral / latest.length : 0;
  const overallSmoothed = (latestViral + 0.5) / (latest.length + 5);

  const result = { window: { latestStart, latestEnd, previousStart: prevStart }, overallRate: overall, latestCount: latest.length, previousCount: previous.length, dimensions: {} };
  const heat = {};
  for (const [dim, fn] of Object.entries(DIMENSIONS)) {
    const now7 = groupStats(latest, fn);
    const before = groupStats(previous, fn);
    const keys = new Set([...Object.keys(now7), ...Object.keys(before)]);
    const rows = [];
    for (const k of keys) {
      const a = now7[k] || { n: 0, viral: 0, rate: 0, medianEngagement: null };
      const b = before[k] || { n: 0, viral: 0, rate: 0, medianEngagement: null };
      // Smoothed rates so a single post does not swing everything.
      const ra = (a.viral + 0.5) / (a.n + 5);
      const rb = (b.viral + 0.5) / (b.n + 5);
      const row = {
        value: k,
        latest: a,
        previous: b,
        lift: a.n > 0 ? Number((ra / overallSmoothed).toFixed(2)) : null,
        change: Number(Math.log(ra / rb).toFixed(2)),
      };
      rows.push(row);
      if (dim === 'topic') heat[k] = row.change;
    }
    rows.sort((x, y) => y.latest.n - x.latest.n);
    result.dimensions[dim] = rows;
  }
  setState(db, 'learning:topicHeat', heat);
  return result;
}

function accountMovers(db) {
  return db
    .prepare(
      `SELECT handle, name, starred, labeled_posts, viral_hits, median_engagement
       FROM watch_accounts WHERE labeled_posts > 0
       ORDER BY (viral_hits + 0.5) * 1.0 / (labeled_posts + 5) DESC LIMIT 15`
    )
    .all()
    .map((a) => ({
      handle: `@${a.handle}`,
      name: a.name,
      starred: Boolean(a.starred),
      labeledPosts: a.labeled_posts,
      viralHits: a.viral_hits,
      hitRate: Number(((a.viral_hits + 0.5) / (a.labeled_posts + 5)).toFixed(3)),
      medianEngagement: a.median_engagement,
    }));
}

// ---------------------------------------------------------------- 6. training

/** Training examples: labelled posts at each early look (first 3 hours). */
function buildTrainingSet(db, ctx, days = 45) {
  const since = new Date(Date.now() - days * DAY_MS).toISOString();
  const posts = db.prepare('SELECT * FROM posts WHERE is_viral IS NOT NULL AND posted_at >= ?').all(since);
  const samples = [];
  for (const post of posts) {
    const snaps = db
      .prepare('SELECT * FROM post_snapshots WHERE post_id = ? AND age_min <= 180 ORDER BY age_min')
      .all(post.id);
    const account = post.account_id ? ctx.accounts.get(post.account_id) : null;
    const ageDays = (Date.now() - new Date(post.posted_at).getTime()) / DAY_MS;
    const w = Math.pow(0.5, ageDays / 14); // newer days count more (14-day half-life)
    const picked = snaps.slice(0, 4);
    picked.forEach((snap, i) => {
      samples.push({
        x: buildFeatures({ ...post, categories: parseJson(post.categories, []) }, snap, i > 0 ? picked[i - 1] : null, {
          account,
          topicHeat: ctx.topicHeat,
          curve: ctx.curve,
        }),
        y: post.is_viral,
        w,
        t: post.posted_at,
      });
    });
  }
  return samples;
}

function scoreWith(model, samples) {
  return samples.map((s) => ({ p: predict(model, s.x).p, y: s.y }));
}

export function retrain(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const ctx = loadContext(rootDir);
  const samples = buildTrainingSet(db, ctx);
  const positives = samples.filter((s) => s.y === 1).length;
  const threshold = getSettings(rootDir).viralThreshold;
  const activeRow = db.prepare('SELECT * FROM model_versions WHERE active = 1 ORDER BY id DESC LIMIT 1').get();
  const current = activeRow ? parseJson(activeRow.params, heuristicModel()) : heuristicModel();

  if (samples.length < MIN_SAMPLES || positives < MIN_POSITIVES) {
    return {
      trained: false,
      reason: `Learning from history starts at ${MIN_SAMPLES} examples with ${MIN_POSITIVES} viral ones (have ${samples.length} / ${positives}). Using the starting model until then.`,
      samples: samples.length,
      positives,
    };
  }

  // Validate on the newest 20% (by time), the way it will be used: on posts it has not seen.
  const sorted = [...samples].sort((a, b) => (a.t < b.t ? -1 : 1));
  const cut = Math.floor(sorted.length * 0.8);
  const train = sorted.slice(0, cut);
  const valid = sorted.slice(cut);
  const candidate = trainLogistic(train);
  const candMetrics = evaluate(scoreWith(candidate, valid), threshold);
  const currMetrics = evaluate(scoreWith(current, valid), threshold);

  const better = candMetrics.auc !== null && (currMetrics.auc === null || candMetrics.auc >= currMetrics.auc - 0.005);
  if (!better) {
    return { trained: false, reason: 'New model did not beat the current one on the newest data; kept the current model.', candidate: candMetrics, current: currMetrics, samples: samples.length, positives };
  }

  const finalModel = trainLogistic(sorted);
  let modelId;
  tx(db, () => {
    db.prepare('UPDATE model_versions SET active = 0').run();
    modelId = Number(
      db
        .prepare('INSERT INTO model_versions (kind, n_samples, n_positive, params, metrics, active) VALUES (?, ?, ?, ?, ?, 1)')
        .run('logistic', samples.length, positives, JSON.stringify(finalModel), JSON.stringify({ validation: candMetrics, previous: currMetrics }))
        .lastInsertRowid
    );
  });
  resetModelCache();
  return { trained: true, modelId, validation: candMetrics, previous: currMetrics, samples: samples.length, positives };
}

// ---------------------------------------------------------------- 2. grading

/**
 * How did the predictions do on the posts we just labelled?
 * Uses the prediction made at the earliest look within the first 30 minutes,
 * because being early is the whole point.
 */
function gradePredictions(db, labelledIds, threshold) {
  if (labelledIds.length === 0) return { n: 0 };
  const scored = [];
  const leadTimes = [];
  let viralCaughtEarly = 0;
  let viralTotal = 0;
  for (const id of labelledIds) {
    const post = db.prepare('SELECT posted_at, is_viral, first_alert_at FROM posts WHERE id = ?').get(id);
    const pred = db
      .prepare('SELECT score FROM predictions WHERE post_id = ? AND age_min <= 30 ORDER BY age_min LIMIT 1')
      .get(id);
    if (pred) scored.push({ p: pred.score, y: post.is_viral });
    if (post.is_viral === 1) {
      viralTotal += 1;
      if (post.first_alert_at) {
        const lead = (new Date(post.first_alert_at).getTime() - new Date(post.posted_at).getTime()) / 60_000;
        leadTimes.push(lead);
        if (lead <= 30) viralCaughtEarly += 1;
      }
    }
  }
  return {
    ...evaluate(scored, threshold),
    viralTotal,
    caughtWithin30Min: viralCaughtEarly,
    earlyCatchRate: viralTotal ? Number((viralCaughtEarly / viralTotal).toFixed(3)) : null,
    medianMinutesToAlert: median(leadTimes) === null ? null : Math.round(median(leadTimes)),
  };
}

// ---------------------------------------------------------------- 7. the loop

function summarize(report) {
  const parts = [];
  const a = report.accuracy;
  if (a.n > 0) {
    parts.push(
      `Graded ${a.n} predictions: ${a.auc !== null ? `ranking accuracy (AUC) ${a.auc}` : 'not enough viral posts to rank'}` +
        (a.earlyCatchRate !== null ? `, caught ${Math.round(a.earlyCatchRate * 100)}% of viral posts within 30 min` : '') +
        '.'
    );
  } else {
    parts.push('No predictions to grade yet.');
  }
  const topics = report.patterns?.dimensions?.topic || [];
  const rising = topics.filter((t) => t.change > 0.3 && t.latest.n >= 3).map((t) => t.value);
  const falling = topics.filter((t) => t.change < -0.3 && t.latest.n >= 3).map((t) => t.value);
  if (rising.length) parts.push(`Rising: ${rising.join(', ')}.`);
  if (falling.length) parts.push(`Cooling: ${falling.join(', ')}.`);
  const up = (report.retiered || []).filter((c) => c.to === 'A').map((c) => c.handle);
  const down = (report.retiered || []).filter((c) => c.from === 'A' && c.to === 'B').map((c) => c.handle);
  if (up.length) parts.push(`Now checked every 5 min: ${up.join(', ')}.`);
  if (down.length) parts.push(`Moved to every 15 min: ${down.join(', ')}.`);
  if (report.discovered) parts.push(`${report.discovered} new account(s) suggested in Discovered.`);
  parts.push(report.training.trained ? `Retrained model #${report.training.modelId} on ${report.training.samples} examples.` : report.training.reason);
  return parts.join(' ');
}

/** Run the whole daily loop. Skips if today's report exists, unless force. */
export function runDailyLearning({ force = false, actor = null } = {}, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const day = utcDay();
  if (!force && db.prepare('SELECT 1 FROM daily_reports WHERE day = ?').get(day)) {
    return { skipped: true, day };
  }
  const started = Date.now();
  const settings = getSettings(rootDir);

  const labelled = labelOutcomes(rootDir);
  const discovered = suggestDiscoveredAccounts(db, labelled);
  const accuracy = gradePredictions(db, labelled.map((l) => l.id), settings.viralThreshold);
  updateBaselines(rootDir);
  const retiered = retierAccounts(rootDir);
  const curve = learnGrowthCurve(rootDir);
  const patterns = comparePatterns(rootDir);
  const training = retrain(rootDir);
  const rescored = rescoreRecent(6, rootDir).length;

  const since = new Date(Date.now() - DAY_MS).toISOString();
  const collected = db.prepare('SELECT COUNT(*) AS n FROM posts WHERE first_seen_at >= ?').get(since).n;
  const activeModel = db.prepare('SELECT id FROM model_versions WHERE active = 1 ORDER BY id DESC LIMIT 1').get();
  const report = {
    day,
    accuracy,
    patterns,
    training,
    curve,
    discovered,
    retiered,
    accounts: accountMovers(db),
    labelled: labelled.length,
    viral: labelled.filter((l) => l.viral).length,
    rescored,
  };
  const summary = summarize(report);

  db.prepare(
    `INSERT INTO daily_reports (day, posts_collected, posts_labeled, viral_count, model_id, accuracy, patterns, accounts, summary)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(day) DO UPDATE SET created_at = excluded.created_at, posts_collected = excluded.posts_collected,
       posts_labeled = posts_labeled + excluded.posts_labeled, viral_count = viral_count + excluded.viral_count,
       model_id = excluded.model_id, accuracy = excluded.accuracy, patterns = excluded.patterns,
       accounts = excluded.accounts, summary = excluded.summary`
  ).run(
    day,
    collected,
    labelled.length,
    report.viral,
    activeModel?.id ?? null,
    JSON.stringify({ ...accuracy, training, discovered, retiered, curve }),
    JSON.stringify(patterns),
    JSON.stringify(report.accounts),
    summary
  );
  setState(db, 'learning:lastRun', { day, at: nowIso(), ms: Date.now() - started });
  writeAudit({ actor: actor || undefined, action: 'Daily learning run', target: summary.slice(0, 240) }, rootDir);
  return { skipped: false, ...report, summary };
}

// ---------------------------------------------------------------- read side

export function getInsights(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const reports = db
    .prepare('SELECT * FROM daily_reports ORDER BY day DESC LIMIT 60')
    .all()
    .map((r) => ({
      day: r.day,
      postsCollected: r.posts_collected,
      postsLabeled: r.posts_labeled,
      viralCount: r.viral_count,
      modelId: r.model_id,
      accuracy: parseJson(r.accuracy, {}),
      summary: r.summary,
    }))
    .reverse();
  const latest = db.prepare('SELECT * FROM daily_reports ORDER BY day DESC LIMIT 1').get();
  const model = db.prepare('SELECT id, kind, trained_at, n_samples, n_positive, metrics FROM model_versions WHERE active = 1 ORDER BY id DESC LIMIT 1').get();
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS posts, SUM(CASE WHEN is_viral IS NOT NULL THEN 1 ELSE 0 END) AS labelled,
         SUM(CASE WHEN is_viral = 1 THEN 1 ELSE 0 END) AS viral,
         (SELECT COUNT(*) FROM post_snapshots) AS snapshots
       FROM posts`
    )
    .get();
  return {
    learningCurve: reports,
    latest: latest
      ? {
          day: latest.day,
          summary: latest.summary,
          patterns: parseJson(latest.patterns, {}),
          accounts: parseJson(latest.accounts, []),
          accuracy: parseJson(latest.accuracy, {}),
        }
      : null,
    model: model
      ? { id: model.id, kind: model.kind, trainedAt: model.trained_at, samples: model.n_samples, positives: model.n_positive, metrics: parseJson(model.metrics, {}) }
      : { id: null, kind: 'heuristic', trainedAt: null, samples: 0, positives: 0, metrics: {} },
    totals,
    growthCurve: getState(db, 'learning:growthCurve', null) || DEFAULT_GROWTH_CURVE,
    topicHeat: getState(db, 'learning:topicHeat', {}),
    lastRun: getState(db, 'learning:lastRun', null),
    minSamples: MIN_SAMPLES,
    minPositives: MIN_POSITIVES,
  };
}
