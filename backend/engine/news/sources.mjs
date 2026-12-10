// News sources: defaults, team-managed list, and polling.
import { getDb, nowIso, tx } from '../db.mjs';
import { fetchSource } from './fetchers.mjs';
import { splitPublisher, tokenize } from './text.mjs';

/** Words to match stories on: headline (twice, it matters most) plus a real summary. */
function tokensFor(source, it) {
  if (source.kind === 'gnews') return tokenize(splitPublisher(it.title).title); // summary is just related links
  if (source.kind === 'hn' || source.kind === 'page') return tokenize(it.title);
  return tokenize(`${it.title} ${it.title} ${(it.summary || '').slice(0, 300)}`);
}

/**
 * Starting set. Official bodies count more (weight) and are read more often,
 * because a statement from them can set off a wave of posts within minutes.
 */
export const DEFAULT_SOURCES = [
  // Official: policy & markets
  { name: 'Federal Reserve – press releases', kind: 'rss', url: 'https://www.federalreserve.gov/feeds/press_all.xml', official: 1, weight: 3, every_min: 5, topic: 'Macro & policy' },
  { name: 'SEC – press releases', kind: 'rss', url: 'https://www.sec.gov/news/pressreleases.rss', official: 1, weight: 2.5, every_min: 10, topic: 'Macro & policy' },
  { name: 'White House – news', kind: 'rss', url: 'https://www.whitehouse.gov/news/feed/', official: 1, weight: 2.5, every_min: 10, topic: 'Macro & policy' },
  // Official: AI labs
  { name: 'OpenAI – news', kind: 'rss', url: 'https://openai.com/news/rss.xml', official: 1, weight: 2.5, every_min: 10, topic: 'AI & data' },
  { name: 'Anthropic – news', kind: 'page', url: 'https://www.anthropic.com/news', link_prefix: '/news', official: 1, weight: 2.5, every_min: 15, topic: 'AI & data' },
  { name: 'Google AI blog', kind: 'rss', url: 'https://blog.google/technology/ai/rss/', official: 1, weight: 2, every_min: 15, topic: 'AI & data' },
  { name: 'Hugging Face blog', kind: 'rss', url: 'https://huggingface.co/blog/feed.xml', official: 1, weight: 1.5, every_min: 30, topic: 'AI & data' },
  // Communities
  { name: 'Hacker News – front page', kind: 'hn', url: 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=40', official: 0, weight: 1.5, every_min: 10 },
  // News sites
  { name: 'TechCrunch – AI', kind: 'rss', url: 'https://techcrunch.com/category/artificial-intelligence/feed/', official: 0, weight: 1, every_min: 15, topic: 'AI & data' },
  { name: 'The Verge – AI', kind: 'rss', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml', official: 0, weight: 1, every_min: 15, topic: 'AI & data' },
  { name: 'CoinDesk', kind: 'rss', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/', official: 0, weight: 1, every_min: 15, topic: 'Web3' },
  { name: 'Cointelegraph', kind: 'rss', url: 'https://cointelegraph.com/rss', official: 0, weight: 1, every_min: 15, topic: 'Web3' },
  // Google News searches (any topic you care about)
  { name: 'Google News: Fed / rates', kind: 'gnews', url: 'Federal Reserve OR FOMC OR "interest rates" OR Powell', official: 0, weight: 1, every_min: 15, topic: 'Macro & policy' },
  { name: 'Google News: AI launches', kind: 'gnews', url: 'OpenAI OR Anthropic OR Gemini OR "new AI model" OR DeepSeek', official: 0, weight: 1, every_min: 15, topic: 'AI & data' },
  { name: 'Google News: crypto', kind: 'gnews', url: 'bitcoin OR ethereum OR "crypto ETF" OR stablecoin', official: 0, weight: 1, every_min: 15, topic: 'Web3' },
];

export const SOURCE_KINDS = ['rss', 'hn', 'gnews', 'page'];

export function ensureDefaultSources(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  if (db.prepare('SELECT COUNT(*) AS n FROM news_sources').get().n > 0) return;
  tx(db, () => {
    for (const s of DEFAULT_SOURCES) {
      db.prepare(
        `INSERT OR IGNORE INTO news_sources (name, kind, url, link_prefix, topic, official, weight, every_min)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(s.name, s.kind, s.url, s.link_prefix || null, s.topic || null, s.official, s.weight, s.every_min);
    }
  });
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** Only public http(s) URLs: never the server's own network. */
function assertPublicUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw httpError(400, 'That is not a valid URL.');
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw httpError(400, 'Only http and https URLs are allowed.');
  const h = u.hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    h === '[::1]' ||
    h.startsWith('[fc') ||
    h.startsWith('[fd') ||
    h.startsWith('[fe80')
  ) {
    throw httpError(400, 'Private and local addresses cannot be used as sources.');
  }
  return u.toString();
}

function mapSource(s) {
  return {
    id: s.id,
    name: s.name,
    kind: s.kind,
    url: s.url,
    linkPrefix: s.link_prefix,
    topic: s.topic,
    official: Boolean(s.official),
    weight: s.weight,
    everyMin: s.every_min,
    enabled: Boolean(s.enabled),
    lastCheckedAt: s.last_checked_at,
    lastOkAt: s.last_ok_at,
    lastError: s.last_error,
    itemsSeen: s.items_seen,
  };
}

export function listSources(rootDir = process.cwd()) {
  ensureDefaultSources(rootDir);
  return getDb(rootDir)
    .prepare('SELECT * FROM news_sources ORDER BY official DESC, weight DESC, name')
    .all()
    .map(mapSource);
}

export function addSource(body, rootDir = process.cwd()) {
  const kind = String(body.kind || '');
  if (!SOURCE_KINDS.includes(kind)) throw httpError(400, `Kind must be one of: ${SOURCE_KINDS.join(', ')}.`);
  const name = String(body.name || '').trim().slice(0, 120);
  let url = String(body.url || '').trim();
  if (!url) throw httpError(400, kind === 'gnews' ? 'Enter a search query.' : 'Enter a URL.');
  if (kind !== 'gnews') url = assertPublicUrl(url);
  else url = url.slice(0, 300);
  const db = getDb(rootDir);
  if (db.prepare('SELECT 1 FROM news_sources WHERE kind = ? AND url = ?').get(kind, url)) {
    throw httpError(409, 'That source is already on the list.');
  }
  const weight = Math.min(5, Math.max(0.2, Number(body.weight) || (body.official ? 2.5 : 1)));
  const every = Math.min(1440, Math.max(5, Math.round(Number(body.everyMin) || 15)));
  const res = db
    .prepare(
      `INSERT INTO news_sources (name, kind, url, link_prefix, topic, official, weight, every_min)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      name || (kind === 'gnews' ? `Google News: ${url}` : new URL(url).host),
      kind,
      url,
      kind === 'page' ? String(body.linkPrefix || '').trim() || null : null,
      body.topic ? String(body.topic).slice(0, 60) : null,
      body.official ? 1 : 0,
      weight,
      every
    );
  return Number(res.lastInsertRowid);
}

export function updateSource(id, patch, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const s = db.prepare('SELECT * FROM news_sources WHERE id = ?').get(Number(id));
  if (!s) throw httpError(404, 'Source not found.');
  const enabled = typeof patch.enabled === 'boolean' ? (patch.enabled ? 1 : 0) : s.enabled;
  const official = typeof patch.official === 'boolean' ? (patch.official ? 1 : 0) : s.official;
  const weight = patch.weight !== undefined ? Math.min(5, Math.max(0.2, Number(patch.weight) || s.weight)) : s.weight;
  const every = patch.everyMin !== undefined ? Math.min(1440, Math.max(5, Math.round(Number(patch.everyMin) || s.every_min))) : s.every_min;
  db.prepare('UPDATE news_sources SET enabled = ?, official = ?, weight = ?, every_min = ? WHERE id = ?').run(enabled, official, weight, every, s.id);
  return s;
}

export function removeSource(id, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const s = db.prepare('SELECT * FROM news_sources WHERE id = ?').get(Number(id));
  if (!s) throw httpError(404, 'Source not found.');
  db.prepare('DELETE FROM news_sources WHERE id = ?').run(s.id);
  return s;
}

/** Read one source now and store new items. Returns how many new items it found. */
export async function pollSource(source, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const at = nowIso();
  try {
    const r = await fetchSource(source);
    // A page's first look (or a feed we have never read) only records what is there,
    // so old articles are not reported as news.
    const silent = source.kind === 'page' ? !source.baseline_done : source.items_seen === 0;
    let added = 0;
    tx(db, () => {
      for (const it of r.items) {
        const guid = String(it.guid).slice(0, 500);
        const existing = db.prepare('SELECT id FROM news_items WHERE source_id = ? AND guid = ?').get(source.id, guid);
        if (existing) {
          // Known item: only its score can change (e.g. Hacker News points climbing).
          if (it.nativeScore !== undefined && it.nativeScore !== null) {
            db.prepare('UPDATE news_items SET native_score = ? WHERE id = ?').run(it.nativeScore, existing.id);
          }
          continue;
        }
        db.prepare(
          `INSERT INTO news_items (source_id, guid, title, url, summary, published_at, native_score, tokens, silent)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          source.id,
          guid,
          it.title.slice(0, 300),
          safeUrl(it.url),
          it.summary || '',
          it.published,
          it.nativeScore ?? null,
          JSON.stringify(tokensFor(source, it)),
          silent && !isFresh(it.published) ? 1 : 0
        );
        added += 1;
      }
      db.prepare(
        `UPDATE news_sources SET last_checked_at = ?, last_ok_at = ?, last_error = NULL, etag = ?, last_modified = ?,
           items_seen = items_seen + ?, baseline_done = 1 WHERE id = ?`
      ).run(at, at, r.etag, r.lastModified, added, source.id);
    });
    return { added, notModified: r.notModified };
  } catch (err) {
    db.prepare('UPDATE news_sources SET last_checked_at = ?, last_error = ? WHERE id = ?').run(
      at,
      String(err?.message || err).slice(0, 300),
      source.id
    );
    return { added: 0, error: err?.message || String(err) };
  }
}

/** Only http(s) links are kept (a feed could carry javascript: or data: links). */
function safeUrl(u) {
  return typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim().slice(0, 1000) : null;
}

/** On a first read, items from the last 6 hours still count as news. */
function isFresh(iso) {
  return Boolean(iso) && Date.now() - new Date(iso).getTime() < 6 * 3_600_000;
}

/** Read every source that is due. */
export async function pollDueSources(rootDir = process.cwd()) {
  ensureDefaultSources(rootDir);
  const db = getDb(rootDir);
  const now = Date.now();
  const due = db
    .prepare('SELECT * FROM news_sources WHERE enabled = 1')
    .all()
    .filter((s) => !s.last_checked_at || new Date(s.last_checked_at).getTime() + s.every_min * 60_000 <= now)
    .sort((a, b) => b.official - a.official || b.weight - a.weight);
  const results = [];
  // A few at a time, so one slow site does not hold up the rest.
  for (let i = 0; i < due.length; i += 4) {
    const batch = due.slice(i, i + 4);
    const out = await Promise.all(batch.map((s) => pollSource(s, rootDir).then((r) => ({ name: s.name, ...r }))));
    results.push(...out);
  }
  return results;
}
