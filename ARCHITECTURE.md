# Signal — Architecture

## 0. What runs today (engine step 0)

```
Browser (React, src/)  ──/api/*──▶  Vite dev server + backend/server.mjs (one process: npm run dev)
                                     ├─ backend/auth.mjs        users & sessions (backend/auth-db.json)
                                     ├─ backend/xApi.mjs        all X API calls
                                     └─ backend/engine/*        shared team data ─┐
backend/worker.mjs (npm run worker) ── always-on jobs ────────────────────────────┤
                                                                                  ▼
                                                        backend/data/engine.db (SQLite, gitignored)
```

- **One shared database.** `backend/engine/db.mjs` opens `backend/data/engine.db` with Node's built-in
  `node:sqlite` (Node 22.13+, no install). Web server and worker share it (WAL mode). Schema changes go in
  `MIGRATIONS` as a new numbered entry; never edit one that has shipped.
- **Everything the team works on is on the server:** posts (stored once per X id, with engagement
  snapshots), claims/drafts/approvals, watchlists + stars, settings and the audit log. The browser polls
  `GET /api/engine/sync` every 15 s; that call never reads from X.
- **Read budget.** Every billed X read is written to `read_ledger` by category
  (`starred`, `watchlist`, `recheck`, `discovery`, `ops`). `budget.allowance()` must be asked before any X
  read; a category stops when its share of the daily cap is used, and the whole engine stops at the cap.
  Starred may borrow capacity the others leave unused.
- **Priority:** starred (tier S) > watchlist accounts (A/B) > discovered (C) > keyword search.
- **Posting rules are enforced on the server** (`POST /api/engine/posts/:id/approve`): Admin only,
  emergency pause, daily/hourly caps, minimum delay, no duplicate text within 7 days.
- **Worker** (`backend/worker.mjs`): a job loop with a single-instance lease and a heartbeat (shown on the
  API Cost page). Step 0 only expires claims and watches the budget; later steps add polling, scoring,
  alerts and nightly learning as new jobs.

### Watcher (`backend/engine/watcher.mjs`) — the main X reader
Worker job `watch-accounts` (every 30 s) checks accounts that are due:
| Tier | Who | Every | Budget |
|---|---|---|---|
| S | starred | 2 min (never slowed) | starred |
| A | watchlist accounts that often go viral (set nightly) | 5 min | watchlist |
| B | other watchlist accounts | 15 min | watchlist |
| C | top 30 discovered suggestions | 60 min | discovery |

Non-starred accounts are checked 3x less often in hours they almost never post in (once 20+ posts are known).
Up to ~20 accounts share one search (`from:a OR from:b … -is:retweet -is:reply`, ≤ 512 chars), with
`start_time` = the group's last check minus 1 minute, so only new posts are returned (X bills per post).
429s pause the watcher until X's reset time. While the worker is running, the app does not read
watched accounts itself; posts reach the browser through the free 15 s sync.

### Outside news (`backend/engine/news/`) — free, no X reads
| File | Job |
|---|---|
| `fetchers.mjs` | RSS/Atom, Hacker News (Algolia API), Google News searches, and web pages watched for new links. Conditional GETs (ETag), timeouts, size limit, clear User-Agent. |
| `sources.mjs` | Default sources (Fed, SEC, White House, OpenAI, Anthropic, Google AI, Hugging Face, HN, TechCrunch, The Verge, CoinDesk, Cointelegraph, three Google News searches) plus Admin-managed ones. Private/local URLs are refused; only http(s) links are stored. A source's first read is recorded silently so old articles are not reported as news. |
| `stories.mjs` | Groups items from different outlets into stories (keyword overlap weighted by rarity), computes heat (outlets × source weight × community score, half-life 4 h; a major official statement such as the Fed is hot on its own), counts matching X posts we already have, and for hot stories runs one small X search (10 posts, discovery budget, at most hourly per story). |
| `cycle.mjs` | One pass: read due sources → group → heat; when a story turns hot, recent posts are re-scored. |

Scoring uses `news_heat` (the hottest story a post matches by 2+ keywords) as a feature, shown as "Matches breaking news".
Worker jobs: `news-sources` (every minute; each source has its own interval), `news-xcheck` (every 10 min).

### Claude reply suggestions (`backend/engine/ai/replies.mjs`)
The three suggestions in the post drawer are written by Claude per post, from the brand voice (Admin
settings), the post and its numbers, any hot news story it matches, and the team's last 5 posted replies.
Each has a style (Insight, Question, Contrarian, Data point, Witty), is at most 280 characters, and the
rules forbid invented numbers or claimed experience.

Two providers (Admin setting `aiProvider`, or `AI_PROVIDER` in `.env`):
- **`cli` (default)**: the local Claude Code CLI, run as `claude -p --output-format json --json-schema …
  --tools "" --strict-mcp-config --no-session-persistence --effort low` from a temp folder, post on stdin,
  using whatever account is logged in to `claude` on the machine running the app/worker. Found
  automatically (npm global install or PATH) or via `CLAUDE_CLI_PATH`. Optional model: `aiCliModel`.
  At most 2 CLI runs at once.
- **`api`**: Anthropic SDK, `claude-opus-5-5`, effort low, JSON-schema output, `fallbacks: "default"`,
  cached brand-voice prefix; `ANTHROPIC_API_KEY` or `ant auth login`.

When: automatically (worker job `draft-replies`) for likely-viral or starred posts under 3 hours old;
the first time anyone opens a post; and the "New suggestions" button. Daily cap `aiDailyLimit`
(default 150); `aiAutoDraft` turns the automatic part off.

### Learning engine (`backend/engine/learning/`)
| File | Job |
|---|---|
| `features.mjs` | Turns a post + its snapshots into numbers: speed, pace vs the account's usual, acceleration, conversation, follower size, hour, topic heat, hook, format… Same code for training and live scoring. |
| `model.mjs` | Logistic regression trained from scratch (no deps), a hand-tuned starting model, and accuracy metrics (AUC, precision, recall, early catch). |
| `scoring.mjs` | Scores every post whenever it gets a new snapshot; plans re-checks at 5/15/30/60/120 min (starred always, others while promising). |
| `collect.mjs` | The only parts that spend X reads: early re-checks and final ~24h numbers, batched 100 per call, budget-checked. |
| `daily.mjs` | Once per UTC day: label outcomes (viral = 3x the account's usual, top 10% of its follower tier, breakout, or 1M+ views), grade yesterday's predictions, update account baselines, learn the growth curve, compare the latest day with the 7 before (topics, hooks, formats, hours, tiers), retrain and keep the new model only if it beats the current one, write the daily report. |

Worker jobs: `watch-accounts` (30 s), `recheck-early` (1 min), `rescore-recent` (10 min), `collect-outcomes` (30 min), `daily-learning` (once a day after 01:00 UTC). Admins can also run learning from the Engine Insights page.

### Engine API (all require sign-in)
| Route | What |
|---|---|
| `GET /api/engine/sync` | posts, audit, budget, settings, worker status |
| `GET/POST /api/engine/watchlists`, `PATCH/DELETE /api/engine/watchlists/:id` | lists (pause/resume, delete keeps accounts) |
| `POST /api/engine/accounts`, `PATCH/DELETE /api/engine/accounts/:id` | add, star, move, enable, remove accounts |
| `POST /api/engine/posts/:id/{claim,release,submit,reject,approve}` | team workflow |
| `GET /api/engine/budget`, `GET/PATCH /api/engine/settings` | read budget and settings (PATCH: Admin) |
| `GET /api/engine/insights`, `POST /api/engine/learning/run` | learning curve, patterns, model; run learning now (Admin) |
| `GET /api/engine/news`, `POST /api/engine/news/refresh` | stories + sources; read sources now |
| `POST/PATCH/DELETE /api/engine/news/sources[/:id]` | manage sources (Admin) |
| `POST /api/engine/news/stories/:id/{xcheck,dismiss}` | search X for a story (discovery budget); hide a story |
| `POST /api/engine/posts/:id/suggestions` | ask Claude for 3 new reply suggestions (daily cap) |

---

The sections below are the original plan for a production setup.

# Original plan: Backend Architecture & Office Setup Guide

## 1. Recommended Stack
- **Frontend**: React + TypeScript + Vite (already built in `src/`).
- **Backend API**: FastAPI (Python) or Node/Express + TypeScript.
- **Database**: PostgreSQL (`backend/schema.sql`).
- **Background Workers**: Cron / BullMQ / Celery for X Keyword Search, Watchlist polling, and 1h/24h reply check-ins.

## 2. Keys & Accounts to Set Up Tomorrow
1. **X Developer Portal (Pay-Per-Use)**:
   - Create a Project & App, enable **OAuth 2.0** (with `tweet.read`, `tweet.write`, `users.read`, `offline.access`).
   - Copy `X_API_BEARER_TOKEN`, `X_OAUTH_CLIENT_ID`, and `X_OAUTH_CLIENT_SECRET` into `.env`.
   - Authorize the official `@company_official` account once via `/api/auth/x/connect` (stored encrypted in `x_accounts`).
2. **Google Cloud Console (Google Login)**:
   - Create OAuth 2.0 Client ID (Web application).
   - Add `http://localhost:5174` as Authorized JavaScript Origin and your backend callback URL.
   - Copy `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` into `.env`.
3. **AI Provider (Claude or Grok)**:
   - Add `ANTHROPIC_API_KEY` or `XAI_API_KEY` for topic tagging, spam filtering, and generating 3 brand-voice suggestions.

## 3. Core Backend Endpoints to Implement
- **Auth**: `POST /api/auth/login`, `POST /api/auth/google`, `POST /api/auth/2fa/verify`, `POST /api/auth/logout` (HTTP-only secure cookies).
- **Feed & Claims**: `GET /api/posts`, `POST /api/posts/:id/claim` (15m lock), `POST /api/posts/:id/release`.
- **Drafts & Mandatory Approval**:
  - `POST /api/posts/:id/drafts` (Member submits draft).
  - `POST /api/drafts/:id/approve` (Server verifies `approver_id != author_id`, checks daily/hourly cap, min delay, duplicate text, and `pause_all_posting === false`, then posts via X API or triggers X hand-off).
  - `POST /api/drafts/:id/reject` (Returns post to `Claimed` with reason).
- **Watchlist, Cost & Admin**: `GET/POST/DELETE /api/watchlist`, `GET /api/usage`, `PATCH /api/admin/settings`, `GET /api/audit-logs`.

## 4. X API Cost Control Rules
- Deduplicate every `x_post_id` in `viral_posts` before fetching details.
- Keyword Search queries include `min_faves:` / `min_retweets:` filters and `start_time` (last 24h) to keep reads minimal (`$0.005/read`).
- Pause collectors automatically when `api_usage_daily` reaches 90% of `monthly_budget_usd`.
