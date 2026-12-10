// Stories: news items about the same thing, grouped across sources.
//
// A story's "heat" goes up with every source that reports it (more for official
// bodies like the Fed), with community scores (Hacker News points), and fades
// with age. Hot stories are then cross-checked with X:
//   - for free, against X posts we already have;
//   - for a few X reads, with one small search, so posts about the news reach the
//     feed (and get scored) while the story is still young.
import { allowance, recordReads } from '../budget.mjs';
import { getDb, nowIso, parseJson, tx } from '../db.mjs';
import { upsertFetchedPosts } from '../posts.mjs';
import { loadEnvFile, mapTweets, runXSearch } from '../../xApi.mjs';
import { keywordHits, splitPublisher, storyTopics } from './text.mjs';

export const HOT_HEAT = 3;
const STORY_WINDOW_H = 36;
const HALF_LIFE_H = 4;
const MATCH_MIN = 0.4;
/** Sources this important make a story hot on their own (the Fed has weight 3). */
const MAJOR_OFFICIAL_WEIGHT = 3;

/** Rarer words matter more when deciding if two headlines are the same story. */
function idfTable(db) {
  const since = new Date(Date.now() - 72 * 3_600_000).toISOString();
  const rows = db.prepare('SELECT tokens FROM news_items WHERE fetched_at >= ?').all(since);
  const df = new Map();
  for (const r of rows) for (const t of parseJson(r.tokens, [])) df.set(t, (df.get(t) || 0) + 1);
  const n = Math.max(1, rows.length);
  return (t) => Math.log(1 + n / (1 + (df.get(t) || 0)));
}

function similarity(tokens, keywords, idf) {
  const kw = new Set(keywords);
  const shared = tokens.filter((t) => kw.has(t));
  if (shared.length < 2) return 0;
  const sum = (list) => list.reduce((a, t) => a + idf(t), 0);
  return sum(shared) / Math.max(1e-6, Math.min(sum(tokens.slice(0, 15)), sum(keywords)));
}

function topKeywords(itemsTokens, idf, k = 10) {
  const tf = new Map();
  for (const toks of itemsTokens) for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
  return [...tf.entries()]
    .sort((a, b) => b[1] * idf(b[0]) - a[1] * idf(a[0]))
    .slice(0, k)
    .map(([t]) => t);
}

/** Put every new, non-silent item into a story (existing or new). */
export function clusterNewItems(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const idf = idfTable(db);
  const items = db
    .prepare(
      `SELECT i.*, s.weight, s.official, s.topic FROM news_items i JOIN news_sources s ON s.id = i.source_id
       WHERE i.story_id IS NULL AND i.silent = 0 ORDER BY i.id`
    )
    .all();
  if (items.length === 0) return 0;
  const since = new Date(Date.now() - STORY_WINDOW_H * 3_600_000).toISOString();
  const stories = db
    .prepare('SELECT id, keywords FROM news_stories WHERE last_seen_at >= ?')
    .all(since)
    .map((s) => ({ id: s.id, keywords: parseJson(s.keywords, []) }));

  tx(db, () => {
    for (const it of items) {
      const tokens = parseJson(it.tokens, []);
      let best = null;
      for (const s of stories) {
        const sim = similarity(tokens, s.keywords, idf);
        if (sim >= MATCH_MIN && (!best || sim > best.sim)) best = { s, sim };
      }
      let storyId;
      if (best) {
        storyId = best.s.id;
      } else {
        const at = nowIso();
        storyId = Number(
          db
            .prepare('INSERT INTO news_stories (title, keywords, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?)')
            .run(it.title, JSON.stringify(tokens.slice(0, 10)), at, at).lastInsertRowid
        );
        stories.push({ id: storyId, keywords: tokens.slice(0, 10) });
      }
      db.prepare('UPDATE news_items SET story_id = ? WHERE id = ?').run(storyId, it.id);
      // Refresh the story's keywords from all its items.
      const all = db.prepare('SELECT tokens FROM news_items WHERE story_id = ?').all(storyId).map((r) => parseJson(r.tokens, []));
      const kws = topKeywords(all, idf);
      db.prepare('UPDATE news_stories SET keywords = ?, last_seen_at = ? WHERE id = ?').run(JSON.stringify(kws), nowIso(), storyId);
      const entry = stories.find((s) => s.id === storyId);
      if (entry) entry.keywords = kws;
    }
  });
  return items.length;
}

/** Recompute heat, sources, title and topics for recent stories; count matching X posts. */
export function refreshStoryHeat(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const since = new Date(Date.now() - STORY_WINDOW_H * 3_600_000).toISOString();
  const stories = db.prepare('SELECT * FROM news_stories WHERE last_seen_at >= ? OR heat > 0.05').all(since);
  const postsSince = new Date(Date.now() - 6 * 3_600_000).toISOString();
  const recentPosts = db.prepare('SELECT text FROM posts WHERE posted_at >= ?').all(postsSince);
  const now = Date.now();

  tx(db, () => {
    for (const st of stories) {
      const items = db
        .prepare(
          `SELECT i.*, s.weight, s.official, s.topic, s.kind, s.name AS source_name FROM news_items i
           JOIN news_sources s ON s.id = i.source_id WHERE i.story_id = ?`
        )
        .all(st.id);
      if (items.length === 0) continue;
      let heat = 0;
      let officialFresh = false;
      for (const it of items) {
        const t = new Date(it.published_at || it.fetched_at).getTime();
        const ageH = Math.max(0, (now - Math.min(t, now)) / 3_600_000);
        const decay = Math.pow(0.5, ageH / HALF_LIFE_H);
        heat += it.weight * decay * (1 + Math.log1p(Math.max(0, it.native_score || 0)) / 4);
        if (it.official && it.weight >= MAJOR_OFFICIAL_WEIGHT && ageH <= 6) officialFresh = true;
      }
      // Distinct outlets: each Google News publisher counts as its own outlet.
      const outlets = new Set(
        items.map((i) => (i.kind === 'gnews' ? `g:${splitPublisher(i.title).publisher || i.id}` : `s:${i.source_id}`))
      ).size;
      heat *= Math.sqrt(outlets);
      // A major official statement (e.g. the Fed) is news on its own for its first 6 hours.
      if (officialFresh) heat = Math.max(heat, HOT_HEAT) + 1;
      // Title: from the most important source.
      const lead = [...items].sort((a, b) => b.official - a.official || b.weight - a.weight || a.id - b.id)[0];
      const leadTitle = lead.kind === 'gnews' ? splitPublisher(lead.title).title : lead.title;
      const keywords = parseJson(st.keywords, []);
      const top = keywords.slice(0, 6);
      const xLocal = top.length >= 2 ? recentPosts.filter((p) => keywordHits(p.text, top) >= 2).length : 0;
      const topics = storyTopics(`${leadTitle} ${keywords.join(' ')}`, lead.topic);
      db.prepare(
        `UPDATE news_stories SET heat = ?, items = ?, sources = ?, official = ?, title = ?, topics = ?, x_posts_local = ?
         WHERE id = ?`
      ).run(Number(heat.toFixed(3)), items.length, outlets, items.some((i) => i.official) ? 1 : 0, leadTitle, JSON.stringify(topics), xLocal, st.id);
    }
  });
  return stories.length;
}

/**
 * One small X search per hot story (top 3 keywords, 10 posts), at most once an
 * hour per story and a few stories per run, paid from the discovery budget.
 * Found posts are stored and scored like any other post.
 */
export async function crossCheckX({ limit = 3, storyId = null, userId = null } = {}, rootDir = process.cwd()) {
  const token = loadEnvFile(rootDir).X_API_BEARER_TOKEN;
  if (!token) return { checked: 0, reason: 'no X_API_BEARER_TOKEN in .env' };
  const db = getDb(rootDir);
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const stories = storyId
    ? db.prepare('SELECT * FROM news_stories WHERE id = ?').all(Number(storyId))
    : db
        .prepare(
          `SELECT * FROM news_stories WHERE heat >= ? AND dismissed = 0 AND (x_checked_at IS NULL OR x_checked_at < ?)
           ORDER BY official DESC, heat DESC LIMIT ?`
        )
        .all(HOT_HEAT, hourAgo, limit);
  let checked = 0;
  let found = 0;
  for (const st of stories) {
    const kws = parseJson(st.keywords, []).filter((k) => /^[a-z0-9$#]/.test(k)).slice(0, 3);
    if (kws.length < 2) continue;
    if (allowance('discovery', 10, rootDir) < 10) break;
    const query = `${kws.map((k) => (/[^a-z0-9]/.test(k) ? `"${k}"` : k)).join(' ')} -is:retweet -is:reply lang:en`;
    const res = await runXSearch({ bearerToken: token, searchQuery: query, maxResults: 10, sortOrder: 'relevancy' });
    recordReads({ category: 'discovery', reads: res.tweets.length, endpoint: 'search/recent', note: `news cross-check · ${st.title.slice(0, 60)}`, userId }, rootDir);
    const mapped = mapTweets({
      tweets: res.tweets,
      users: res.users,
      source: 'Keyword Search',
      priority: st.official ? 'High' : 'Normal',
      topic: 'All',
      existingSet: new Set(),
      now: Date.now(),
    }).map((p) => ({ ...p, why: `Matches news: ${st.title.slice(0, 120)}` }));
    if (mapped.length) upsertFetchedPosts(mapped, rootDir);
    db.prepare('UPDATE news_stories SET x_checked_at = ?, x_found = ? WHERE id = ?').run(nowIso(), res.tweets.length, st.id);
    checked += 1;
    found += res.tweets.length;
  }
  return { checked, found };
}

/** Stories for the app, hottest first, with their items. */
export function listStories({ hours = 48, limit = 60 } = {}, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const since = new Date(Date.now() - hours * 3_600_000).toISOString();
  const stories = db
    .prepare('SELECT * FROM news_stories WHERE last_seen_at >= ? AND dismissed = 0 ORDER BY heat DESC LIMIT ?')
    .all(since, limit);
  return stories.map((s) => ({
    id: s.id,
    title: s.title,
    keywords: parseJson(s.keywords, []),
    topics: parseJson(s.topics, []),
    firstSeenAt: s.first_seen_at,
    lastSeenAt: s.last_seen_at,
    items: db
      .prepare(
        `SELECT i.title, i.url, i.published_at, i.fetched_at, i.native_score, s.name AS source, s.official
         FROM news_items i JOIN news_sources s ON s.id = i.source_id WHERE i.story_id = ? ORDER BY s.official DESC, i.id LIMIT 8`
      )
      .all(s.id)
      .map((i) => ({ title: i.title, url: i.url, publishedAt: i.published_at || i.fetched_at, score: i.native_score, source: i.source, official: Boolean(i.official) })),
    itemCount: s.items,
    sourceCount: s.sources,
    official: Boolean(s.official),
    heat: s.heat,
    hot: s.heat >= HOT_HEAT,
    xPostsLocal: s.x_posts_local,
    xCheckedAt: s.x_checked_at,
    xFound: s.x_found,
  }));
}

export function dismissStory(id, rootDir = process.cwd()) {
  getDb(rootDir).prepare('UPDATE news_stories SET dismissed = 1 WHERE id = ?').run(Number(id));
}
