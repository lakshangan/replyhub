// Watchlists, watched accounts and stars.
//
// Priority order the engine spends reads in:
//   starred (tier S)  >  watchlist accounts (tiers A/B)  >  discovered (tier C)
import { getDb, nowIso, parseJson, tx } from './db.mjs';

export const DEFAULT_LISTS = [
  {
    name: 'AI Researchers & Labs',
    description: 'Model labs, researchers and AI builders.',
    handles: ['karpathy', 'sama', 'demishassabis', 'VeniceAI', 'genspark_ai', 'ehartford'],
  },
  {
    name: 'Crypto Leaders',
    description: 'Crypto founders and protocol leads.',
    handles: ['cz_binance', 'VitalikButerin'],
  },
  {
    name: 'Big Tech & Founders',
    description: 'Founders and indie hackers with huge reach.',
    handles: ['elonmusk', 'levelsio', 'rauchg'],
  },
];

/** How often each tier is checked for new posts. */
export const TIER_INTERVAL_MIN = { S: 2, A: 5, B: 15, C: 60 };
/** Checked this many times less often during hours the account almost never posts. */
export const QUIET_HOUR_SLOWDOWN = 3;

/**
 * Minutes between checks for this account right now. Accounts we know well
 * (20+ posts seen) are checked less often in hours they rarely post in.
 * Starred accounts are never slowed down.
 */
export function checkIntervalMin(row, now = new Date()) {
  const tier = row.starred ? 'S' : row.tier || 'B';
  const base = TIER_INTERVAL_MIN[tier] ?? TIER_INTERVAL_MIN.B;
  if (row.starred) return base;
  const hours = parseJson(row.active_hours, null);
  if (Array.isArray(hours)) {
    const total = hours.reduce((a, b) => a + b, 0);
    const h = now.getUTCHours();
    // Quiet = this hour and its neighbours hold under 2% of the account's posts.
    const near = (hours[h] || 0) + (hours[(h + 1) % 24] || 0) + (hours[(h + 23) % 24] || 0);
    if (total >= 20 && near / total < 0.02) return base * QUIET_HOUR_SLOWDOWN;
  }
  return base;
}

export function normalizeHandle(raw) {
  const h = String(raw || '')
    .trim()
    .replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, '')
    .replace(/^@/, '')
    .split(/[/?#\s]/)[0];
  if (!/^[A-Za-z0-9_]{1,15}$/.test(h)) {
    const err = new Error(`"${raw}" is not a valid X handle.`);
    err.status = 400;
    throw err;
  }
  return h;
}

function tierFor({ starred, source }) {
  if (starred) return 'S';
  if (source === 'discovered') return 'C';
  return 'B';
}

/** Seed the default lists the first time the engine runs. */
export function ensureSeedData(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const count = db.prepare('SELECT COUNT(*) AS n FROM watchlists').get().n;
  if (count > 0) return;
  tx(db, () => {
    DEFAULT_LISTS.forEach((list, idx) => {
      const { lastInsertRowid } = db
        .prepare('INSERT INTO watchlists (name, description, sort_order) VALUES (?, ?, ?)')
        .run(list.name, list.description, idx);
      for (const handle of list.handles) {
        db.prepare(
          `INSERT OR IGNORE INTO watch_accounts (handle, name, watchlist_id, source, tier)
           VALUES (?, ?, ?, 'seed', 'B')`
        ).run(handle, handle, Number(lastInsertRowid));
      }
    });
  });
}

function mapAccount(r) {
  return {
    id: r.id,
    handle: `@${r.handle}`,
    name: r.name || r.handle,
    watchlistId: r.watchlist_id,
    watchlistName: r.watchlist_name || null,
    source: r.source,
    starred: Boolean(r.starred),
    enabled: Boolean(r.enabled),
    listEnabled: r.list_enabled === null || r.list_enabled === undefined ? true : Boolean(r.list_enabled),
    tier: r.tier,
    followers: r.followers,
    lastCheckedAt: r.last_checked_at,
    lastPostAt: r.last_post_at,
    postsSeen: r.posts_seen,
    viralHits: r.viral_hits,
    medianLikes: r.median_likes,
    medianViews: r.median_views,
    activeHours: parseJson(r.active_hours, null),
    readsSpent: r.reads_spent,
    checkEveryMin: checkIntervalMin(r),
    nextCheckAt: r.last_checked_at
      ? new Date(new Date(r.last_checked_at).getTime() + checkIntervalMin(r) * 60_000).toISOString()
      : null,
    postsToday: r.posts_today ?? 0,
    notes: r.notes,
    createdAt: r.created_at,
  };
}

const ACCOUNT_SELECT = `
  SELECT a.*, w.name AS watchlist_name, w.enabled AS list_enabled,
    (SELECT COUNT(*) FROM posts p WHERE p.account_id = a.id
       AND p.posted_at >= strftime('%Y-%m-%dT00:00:00Z','now')) AS posts_today
  FROM watch_accounts a
  LEFT JOIN watchlists w ON w.id = a.watchlist_id`;

export function getAccount(id, rootDir = process.cwd()) {
  const r = getDb(rootDir).prepare(`${ACCOUNT_SELECT} WHERE a.id = ?`).get(Number(id));
  return r ? mapAccount(r) : null;
}

export function listWatchlists(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const lists = db
    .prepare('SELECT * FROM watchlists ORDER BY sort_order, name')
    .all()
    .map((w) => ({
      id: w.id,
      name: w.name,
      description: w.description,
      enabled: Boolean(w.enabled),
    }));
  const accounts = db
    .prepare(`${ACCOUNT_SELECT} ORDER BY a.starred DESC, a.name COLLATE NOCASE`)
    .all()
    .map(mapAccount);
  return { lists, accounts };
}

/**
 * Accounts the engine should watch right now, highest priority first.
 * Disabled accounts and accounts in disabled lists are skipped; starred
 * accounts are always included even if their list is paused.
 */
export function getActiveWatchAccounts(rootDir = process.cwd()) {
  return getDb(rootDir)
    .prepare(
      `${ACCOUNT_SELECT}
       WHERE a.enabled = 1 AND (a.starred = 1 OR w.enabled IS NULL OR w.enabled = 1)
         AND a.source != 'discovered'
       ORDER BY a.starred DESC, a.viral_hits DESC, a.name COLLATE NOCASE`
    )
    .all()
    .map(mapAccount);
}

export function createWatchlist({ name, description = '' }, actor, rootDir = process.cwd()) {
  const clean = String(name || '').trim().slice(0, 80);
  if (!clean) {
    const err = new Error('List name is required.');
    err.status = 400;
    throw err;
  }
  const db = getDb(rootDir);
  if (db.prepare('SELECT 1 FROM watchlists WHERE name = ?').get(clean)) {
    const err = new Error(`A list called "${clean}" already exists.`);
    err.status = 409;
    throw err;
  }
  const order = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM watchlists').get().n;
  const { lastInsertRowid } = db
    .prepare('INSERT INTO watchlists (name, description, sort_order, created_by) VALUES (?, ?, ?, ?)')
    .run(clean, String(description).slice(0, 300), order, actor?.id ?? null);
  return Number(lastInsertRowid);
}

export function updateWatchlist(id, patch, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const row = db.prepare('SELECT * FROM watchlists WHERE id = ?').get(Number(id));
  if (!row) {
    const err = new Error('List not found.');
    err.status = 404;
    throw err;
  }
  const name = typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim().slice(0, 80) : row.name;
  const description =
    typeof patch.description === 'string' ? patch.description.slice(0, 300) : row.description;
  const enabled = typeof patch.enabled === 'boolean' ? (patch.enabled ? 1 : 0) : row.enabled;
  db.prepare('UPDATE watchlists SET name = ?, description = ?, enabled = ? WHERE id = ?').run(
    name,
    description,
    enabled,
    row.id
  );
  return row;
}

/** Deleting a list keeps its accounts; they become "Unsorted". */
export function deleteWatchlist(id, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const row = db.prepare('SELECT * FROM watchlists WHERE id = ?').get(Number(id));
  if (!row) {
    const err = new Error('List not found.');
    err.status = 404;
    throw err;
  }
  db.prepare('DELETE FROM watchlists WHERE id = ?').run(row.id);
  return row;
}

function assertList(db, watchlistId) {
  if (watchlistId === null || watchlistId === undefined || watchlistId === '') return null;
  const id = Number(watchlistId);
  if (!db.prepare('SELECT 1 FROM watchlists WHERE id = ?').get(id)) {
    const err = new Error('That list does not exist.');
    err.status = 400;
    throw err;
  }
  return id;
}

export function addAccount({ handle, name, watchlistId, starred = false }, actor, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const h = normalizeHandle(handle);
  const listId = assertList(db, watchlistId);
  const existing = db.prepare('SELECT * FROM watch_accounts WHERE handle = ?').get(h);
  if (existing) {
    if (existing.source !== 'discovered') {
      const err = new Error(`@${h} is already being watched.`);
      err.status = 409;
      throw err;
    }
    // Promote a discovered suggestion into a real watchlist account.
    const star = starred ? 1 : 0;
    db.prepare(
      `UPDATE watch_accounts SET source = 'manual', watchlist_id = ?, starred = ?, enabled = 1,
         tier = ?, name = COALESCE(NULLIF(?, ''), name), added_by = ?, updated_at = ? WHERE id = ?`
    ).run(listId, star, tierFor({ starred, source: 'manual' }), name || '', actor?.id ?? null, nowIso(), existing.id);
    return existing.id;
  }
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO watch_accounts (handle, name, watchlist_id, source, starred, tier, added_by)
       VALUES (?, ?, ?, 'manual', ?, ?, ?)`
    )
    .run(h, String(name || h).trim().slice(0, 80), listId, starred ? 1 : 0, tierFor({ starred, source: 'manual' }), actor?.id ?? null);
  return Number(lastInsertRowid);
}

export function updateAccount(id, patch, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const row = db.prepare('SELECT * FROM watch_accounts WHERE id = ?').get(Number(id));
  if (!row) {
    const err = new Error('Account not found.');
    err.status = 404;
    throw err;
  }
  const starred = typeof patch.starred === 'boolean' ? patch.starred : Boolean(row.starred);
  const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : Boolean(row.enabled);
  const watchlistId =
    patch.watchlistId !== undefined ? assertList(db, patch.watchlistId) : row.watchlist_id;
  const name = typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim().slice(0, 80) : row.name;
  const notes = typeof patch.notes === 'string' ? patch.notes.slice(0, 1000) : row.notes;
  // Moving a discovered account into a list makes it a real watchlist account.
  const source = row.source === 'discovered' && watchlistId ? 'manual' : row.source;
  const tier = starred ? 'S' : row.tier === 'S' ? tierFor({ starred: false, source }) : row.tier;
  db.prepare(
    `UPDATE watch_accounts SET starred = ?, enabled = ?, watchlist_id = ?, name = ?, notes = ?,
       source = ?, tier = ?, updated_at = ? WHERE id = ?`
  ).run(starred ? 1 : 0, enabled ? 1 : 0, watchlistId, name, notes, source, tier, nowIso(), row.id);
  return { before: row, after: getAccount(row.id, rootDir) };
}

export function removeAccount(id, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const row = db.prepare('SELECT * FROM watch_accounts WHERE id = ?').get(Number(id));
  if (!row) {
    const err = new Error('Account not found.');
    err.status = 404;
    throw err;
  }
  db.prepare('DELETE FROM watch_accounts WHERE id = ?').run(row.id);
  return row;
}

/** One-time import of a browser's old localStorage watchlist. */
export function importAccounts(items, actor, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  let added = 0;
  tx(db, () => {
    for (const item of Array.isArray(items) ? items.slice(0, 500) : []) {
      let h;
      try {
        h = normalizeHandle(item?.handle);
      } catch {
        continue;
      }
      if (db.prepare('SELECT 1 FROM watch_accounts WHERE handle = ?').get(h)) continue;
      let listId = null;
      const cat = String(item?.category || '').trim();
      if (cat) {
        const list = db.prepare('SELECT id FROM watchlists WHERE name = ?').get(cat);
        listId = list ? list.id : Number(
          db.prepare('INSERT INTO watchlists (name, sort_order, created_by) VALUES (?, 99, ?)').run(cat, actor?.id ?? null).lastInsertRowid
        );
      }
      db.prepare(
        `INSERT INTO watch_accounts (handle, name, watchlist_id, source, enabled, tier, added_by)
         VALUES (?, ?, ?, 'manual', ?, 'B', ?)`
      ).run(h, String(item?.name || h).slice(0, 80), listId, item?.enabled === false ? 0 : 1, actor?.id ?? null);
      added += 1;
    }
  });
  return added;
}

/** Map lowercase handle -> account row, for tagging fetched posts. */
export function accountsByHandle(rootDir = process.cwd()) {
  const rows = getDb(rootDir).prepare('SELECT id, handle, starred, source FROM watch_accounts').all();
  return new Map(rows.map((r) => [r.handle.toLowerCase(), r]));
}

/**
 * After a watchlist read: stamp each queried account as checked and charge it
 * for the posts it returned, so the API Cost page can show reads per account.
 */
export function markAccountsChecked(handles, postCountsByHandle = new Map(), rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const at = nowIso();
  tx(db, () => {
    for (const raw of handles || []) {
      const h = String(raw).replace(/^@/, '');
      const n = postCountsByHandle.get(h.toLowerCase()) || 0;
      db.prepare(
        'UPDATE watch_accounts SET last_checked_at = ?, reads_spent = reads_spent + ?, updated_at = ? WHERE handle = ?'
      ).run(at, n, at, h);
    }
  });
}
