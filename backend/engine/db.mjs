// Engine database: one SQLite file shared by the web server and the worker.
// Uses Node's built-in `node:sqlite` (Node 22.13+), so there is nothing to install.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadEnvFile } from '../xApi.mjs';

const handles = new Map();

export function getDbPath(rootDir = process.cwd()) {
  // Read .env too, so the web server and the worker always agree on the file.
  const fromEnv = loadEnvFile(rootDir).ENGINE_DB_PATH;
  if (fromEnv) return path.isAbsolute(fromEnv) ? fromEnv : path.join(rootDir, fromEnv);
  return path.join(rootDir, 'backend', 'data', 'engine.db');
}

/**
 * Migrations run in order, once each. Never edit a migration that has shipped;
 * add a new one instead.
 */
const MIGRATIONS = [
  {
    version: 1,
    name: 'engine foundations',
    sql: `
      CREATE TABLE watchlists (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      -- Every account the engine knows about. watchlist_id NULL + source 'discovered'
      -- means the engine found it on its own and it is only a suggestion.
      CREATE TABLE watch_accounts (
        id INTEGER PRIMARY KEY,
        handle TEXT NOT NULL UNIQUE COLLATE NOCASE,      -- without the @
        name TEXT NOT NULL DEFAULT '',
        x_user_id TEXT,
        watchlist_id INTEGER REFERENCES watchlists(id) ON DELETE SET NULL,
        source TEXT NOT NULL DEFAULT 'manual',          -- manual | seed | discovered
        starred INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        tier TEXT NOT NULL DEFAULT 'B',                 -- S (starred) | A | B | C
        followers INTEGER,
        -- polling state
        since_id TEXT,                                  -- newest post id already read
        last_checked_at TEXT,
        last_post_at TEXT,
        -- learned habits (filled by the nightly learning job)
        posts_seen INTEGER NOT NULL DEFAULT 0,
        viral_hits INTEGER NOT NULL DEFAULT 0,
        median_likes REAL,
        median_views REAL,
        active_hours TEXT,                              -- JSON array[24] of post counts by UTC hour
        reads_spent INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        added_by INTEGER,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE INDEX idx_watch_accounts_list ON watch_accounts(watchlist_id);

      -- Every post we have paid to read is stored once, keyed by its X id.
      CREATE TABLE posts (
        id INTEGER PRIMARY KEY,
        x_post_id TEXT NOT NULL UNIQUE,
        account_id INTEGER REFERENCES watch_accounts(id) ON DELETE SET NULL,
        author_handle TEXT NOT NULL,
        author_name TEXT NOT NULL,
        author_followers INTEGER,
        text TEXT NOT NULL,
        tweet_url TEXT NOT NULL,
        source TEXT NOT NULL,                           -- Starred | Watchlist | Keyword Search | Trend | Manual
        priority TEXT NOT NULL DEFAULT 'Normal',
        categories TEXT NOT NULL DEFAULT '[]',
        posted_at TEXT NOT NULL,
        first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        likes INTEGER NOT NULL DEFAULT 0,
        reposts INTEGER NOT NULL DEFAULT 0,
        replies INTEGER NOT NULL DEFAULT 0,
        quotes INTEGER NOT NULL DEFAULT 0,
        views INTEGER NOT NULL DEFAULT 0,
        metrics_at TEXT,
        why TEXT NOT NULL DEFAULT '',
        ai_suggestions TEXT NOT NULL DEFAULT '[]',
        eligible_for_api INTEGER NOT NULL DEFAULT 1,
        -- team workflow (shared by everyone, enforced on the server)
        status TEXT NOT NULL DEFAULT 'New',
        owner_id INTEGER,
        lock_until INTEGER NOT NULL DEFAULT 0,          -- epoch ms
        draft_text TEXT,
        reply_account TEXT NOT NULL DEFAULT '@company_official',
        approver_id INTEGER,
        rejection_reason TEXT,
        intent_url TEXT,
        proof_url TEXT,
        reply_x_post_id TEXT,
        lane TEXT,
        verified INTEGER NOT NULL DEFAULT 0,
        submitted_at TEXT,
        done_at TEXT,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE INDEX idx_posts_posted_at ON posts(posted_at);
      CREATE INDEX idx_posts_status ON posts(status);
      CREATE INDEX idx_posts_account ON posts(account_id);

      -- Engagement over time; the raw material for virality prediction.
      CREATE TABLE post_snapshots (
        id INTEGER PRIMARY KEY,
        post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        taken_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        age_min REAL NOT NULL,
        likes INTEGER NOT NULL,
        reposts INTEGER NOT NULL,
        replies INTEGER NOT NULL,
        quotes INTEGER NOT NULL DEFAULT 0,
        views INTEGER NOT NULL
      );
      CREATE INDEX idx_snapshots_post ON post_snapshots(post_id, taken_at);

      -- What the engine predicted and what actually happened (filled from step 2 on).
      CREATE TABLE predictions (
        id INTEGER PRIMARY KEY,
        post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        made_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        age_min REAL NOT NULL,
        model TEXT NOT NULL,
        score REAL NOT NULL,
        features TEXT NOT NULL DEFAULT '{}',
        outcome_at TEXT,
        outcome_likes INTEGER,
        outcome_views INTEGER,
        outcome_label TEXT
      );
      CREATE INDEX idx_predictions_post ON predictions(post_id);

      -- Every billed X read, by budget category. The daily cap is enforced from this.
      CREATE TABLE read_ledger (
        id INTEGER PRIMARY KEY,
        at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        day TEXT NOT NULL,                              -- UTC YYYY-MM-DD
        category TEXT NOT NULL,                         -- starred | watchlist | recheck | discovery | ops
        endpoint TEXT NOT NULL,
        reads INTEGER NOT NULL,
        cost_usd REAL NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        user_id INTEGER
      );
      CREATE INDEX idx_ledger_day ON read_ledger(day, category);

      CREATE TABLE audit_log (
        id INTEGER PRIMARY KEY,
        at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        user_id INTEGER,
        actor_name TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL DEFAULT '',
        x_account TEXT NOT NULL DEFAULT '—',
        ip TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_audit_at ON audit_log(at);

      CREATE TABLE engine_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );

      -- Small runtime values: worker heartbeat, since_ids, job last-run times.
      CREATE TABLE engine_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
    `,
  },
  {
    version: 2,
    name: 'learning engine',
    sql: `
      -- Content features (computed once when a post is first stored)
      ALTER TABLE posts ADD COLUMN format TEXT;
      ALTER TABLE posts ADD COLUMN hook TEXT;
      ALTER TABLE posts ADD COLUMN text_len INTEGER;
      ALTER TABLE posts ADD COLUMN has_link INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE posts ADD COLUMN hashtags INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE posts ADD COLUMN cashtags INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE posts ADD COLUMN bookmarks INTEGER NOT NULL DEFAULT 0;
      -- Live prediction (refreshed every time we learn something new about the post)
      ALTER TABLE posts ADD COLUMN viral_score REAL;          -- 0..1 chance of going viral
      ALTER TABLE posts ADD COLUMN score_at TEXT;
      ALTER TABLE posts ADD COLUMN score_reasons TEXT;         -- JSON [{label, impact}]
      ALTER TABLE posts ADD COLUMN first_alert_at TEXT;        -- first time the score crossed the threshold
      ALTER TABLE posts ADD COLUMN next_check_at INTEGER;      -- epoch ms of the next planned re-check
      ALTER TABLE posts ADD COLUMN checks_done INTEGER NOT NULL DEFAULT 0;
      -- Outcome (filled ~24h after posting)
      ALTER TABLE posts ADD COLUMN outcome_engagement REAL;
      ALTER TABLE posts ADD COLUMN outcome_at TEXT;
      ALTER TABLE posts ADD COLUMN is_viral INTEGER;           -- NULL = not known yet
      ALTER TABLE posts ADD COLUMN viral_reason TEXT;
      CREATE INDEX idx_posts_outcome ON posts(is_viral, outcome_at);

      ALTER TABLE post_snapshots ADD COLUMN bookmarks INTEGER NOT NULL DEFAULT 0;

      ALTER TABLE watch_accounts ADD COLUMN median_engagement REAL;
      ALTER TABLE watch_accounts ADD COLUMN labeled_posts INTEGER NOT NULL DEFAULT 0;

      -- Every trained model, so we can see the learning curve and roll back.
      CREATE TABLE model_versions (
        id INTEGER PRIMARY KEY,
        trained_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        kind TEXT NOT NULL,                 -- heuristic | logistic
        n_samples INTEGER NOT NULL,
        n_positive INTEGER NOT NULL,
        params TEXT NOT NULL,               -- JSON weights, feature means/stds
        metrics TEXT NOT NULL DEFAULT '{}', -- JSON training-time validation metrics
        active INTEGER NOT NULL DEFAULT 0
      );

      -- One row per UTC day: what the engine learned and how well it predicted.
      CREATE TABLE daily_reports (
        day TEXT PRIMARY KEY,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        posts_collected INTEGER NOT NULL DEFAULT 0,
        posts_labeled INTEGER NOT NULL DEFAULT 0,
        viral_count INTEGER NOT NULL DEFAULT 0,
        model_id INTEGER,
        accuracy TEXT NOT NULL DEFAULT '{}',   -- JSON: how yesterday's predictions did
        patterns TEXT NOT NULL DEFAULT '{}',   -- JSON: today vs last 7 days, by dimension
        accounts TEXT NOT NULL DEFAULT '[]',   -- JSON: accounts over/under performing
        summary TEXT NOT NULL DEFAULT ''
      );
    `,
  },
  {
    version: 3,
    name: 'news sources and stories',
    sql: `
      -- Outside sources the engine reads (no X reads, free).
      CREATE TABLE news_sources (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,                    -- rss | hn | gnews | page
        url TEXT NOT NULL,                     -- feed URL, page URL, or Google News query for gnews
        link_prefix TEXT,                      -- page watcher: only links starting with this count
        topic TEXT,                            -- optional topic hint (e.g. 'Web3')
        official INTEGER NOT NULL DEFAULT 0,   -- official body (Fed, SEC, a lab's own blog)
        weight REAL NOT NULL DEFAULT 1,        -- how much one item from here counts
        every_min INTEGER NOT NULL DEFAULT 15,
        enabled INTEGER NOT NULL DEFAULT 1,
        etag TEXT,
        last_modified TEXT,
        last_checked_at TEXT,
        last_ok_at TEXT,
        last_error TEXT,
        items_seen INTEGER NOT NULL DEFAULT 0,
        baseline_done INTEGER NOT NULL DEFAULT 0,  -- page watcher: first look only records links
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        UNIQUE(kind, url)
      );

      CREATE TABLE news_items (
        id INTEGER PRIMARY KEY,
        source_id INTEGER NOT NULL REFERENCES news_sources(id) ON DELETE CASCADE,
        guid TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT,
        summary TEXT NOT NULL DEFAULT '',
        published_at TEXT,
        fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        native_score INTEGER,                  -- e.g. Hacker News points
        tokens TEXT NOT NULL DEFAULT '[]',
        story_id INTEGER,
        silent INTEGER NOT NULL DEFAULT 0,     -- recorded on a first look, not news
        UNIQUE(source_id, guid)
      );
      CREATE INDEX idx_news_items_story ON news_items(story_id);
      CREATE INDEX idx_news_items_fetched ON news_items(fetched_at);

      -- Items about the same thing, across sources.
      CREATE TABLE news_stories (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        keywords TEXT NOT NULL DEFAULT '[]',
        topics TEXT NOT NULL DEFAULT '[]',
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        items INTEGER NOT NULL DEFAULT 0,
        sources INTEGER NOT NULL DEFAULT 0,
        official INTEGER NOT NULL DEFAULT 0,
        heat REAL NOT NULL DEFAULT 0,
        x_posts_local INTEGER NOT NULL DEFAULT 0,  -- matching X posts we already have (free)
        x_checked_at TEXT,                          -- last X search for this story
        x_found INTEGER,                            -- posts that search returned
        dismissed INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_news_stories_heat ON news_stories(heat);
    `,
  },
  {
    version: 4,
    name: 'claude reply suggestions',
    sql: `
      ALTER TABLE posts ADD COLUMN ai_styles TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE posts ADD COLUMN ai_generated_at TEXT;
      ALTER TABLE posts ADD COLUMN ai_model TEXT;
      ALTER TABLE posts ADD COLUMN ai_status TEXT;      -- working | ready | error
      ALTER TABLE posts ADD COLUMN ai_error TEXT;
      -- The old suggestions were fixed templates; clear them so Claude writes real ones.
      UPDATE posts SET ai_suggestions = '[]';
    `,
  },
];

function migrate(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`);
  const applied = new Set(
    db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version)
  );
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(m.version, m.name);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Engine DB migration ${m.version} (${m.name}) failed: ${err.message}`);
    }
  }
}

export function getDb(rootDir = process.cwd()) {
  const dbPath = getDbPath(rootDir);
  const existing = handles.get(dbPath);
  if (existing) return existing;

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  // WAL lets the web server and the worker read and write the same file safely.
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA synchronous = NORMAL');
  migrate(db);
  handles.set(dbPath, db);
  return db;
}

/** Run fn inside a write transaction; rolls back if it throws. */
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function nowIso() {
  return new Date().toISOString();
}

export function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

export function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function getState(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM engine_state WHERE key = ?').get(key);
  return row ? parseJson(row.value, fallback) : fallback;
}

export function setState(db, key, value) {
  db.prepare(
    `INSERT INTO engine_state (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, JSON.stringify(value), nowIso());
}

export function closeAll() {
  for (const db of handles.values()) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  handles.clear();
}
