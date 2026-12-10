// Shared post store + team reply workflow.
//
// Every post we pay to read is stored once (keyed by its X id) with a snapshot of
// its numbers, so we never pay for it twice and the engine can learn from it.
// Claims, drafts, approvals and posting rules all live here, on the server, so the
// whole team sees the same state and the rules cannot be skipped from a browser.
import { getDb, nowIso, parseJson, tx } from './db.mjs';
import { writeAudit, SYSTEM_ACTOR } from './audit.mjs';
import { getSettings } from './settings.mjs';
import { accountsByHandle } from './watchlists.mjs';
import { classifyCategories, formatTimeAgo, formatTimestampLabel, postTweetReply } from '../xApi.mjs';
import { contentFeatures } from './learning/features.mjs';
import { scorePosts } from './learning/scoring.mjs';

const CLAIM_LOCK_MS = 15 * 60 * 1000;
const AVATAR_TONES = ['coral', 'slate', 'emerald', 'indigo'];

function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function initialsOf(name) {
  return (
    String(name || '')
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'X'
  );
}

function shortTime(iso) {
  return iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : undefined;
}

/** DB row -> the TweetPost shape the frontend already uses. */
export function toTweetPost(r) {
  const now = Date.now();
  const postedMs = new Date(r.posted_at).getTime();
  const ageMin = Math.max(1, Math.round((now - postedMs) / 60000));
  const categories = parseJson(r.categories, []);
  const starred = Boolean(r.account_starred);
  return {
    id: r.id,
    xPostId: r.x_post_id,
    authorName: r.author_name,
    handle: r.author_handle,
    initials: initialsOf(r.author_name),
    avatarTone: starred || r.priority === 'High' ? 'coral' : AVATAR_TONES[r.id % AVATAR_TONES.length],
    categories,
    source: r.source === 'Keyword Search' ? 'Keyword Search' : 'Watchlist',
    sourceDetail: r.source,
    starred,
    watchlistName: r.watchlist_name || null,
    text: r.text,
    tweetUrl: r.tweet_url,
    timeAgo: formatTimeAgo(ageMin),
    timestampLabel: formatTimestampLabel(new Date(postedMs)),
    postedAt: r.posted_at,
    likes: r.likes,
    reposts: r.reposts,
    replies: r.replies,
    views: r.views,
    priority: starred || r.priority === 'High' ? 'High' : 'Normal',
    momentum: Math.max(1, Math.round(r.views / ageMin)),
    ageMin,
    why: r.why,
    aiSuggestions: parseJson(r.ai_suggestions, []),
    aiStyles: parseJson(r.ai_styles, []),
    aiGeneratedAt: r.ai_generated_at || null,
    aiModel: r.ai_model || null,
    aiStatus: r.ai_status || null,
    aiError: r.ai_error || null,
    status: r.status,
    ownerId: r.owner_id,
    eligibleForApi: Boolean(r.eligible_for_api),
    replyAccount: r.reply_account,
    lockUntil: r.lock_until,
    draftText: r.draft_text || undefined,
    approverId: r.approver_id ?? undefined,
    rejectionReason: r.rejection_reason || undefined,
    intentUrl: r.intent_url || undefined,
    proofUrl: r.proof_url || undefined,
    doneTime: shortTime(r.done_at),
    verified: Boolean(r.verified),
    lane: r.lane || undefined,
    checkin1h: r.done_at ? 'Scheduled in 1h' : undefined,
    checkin24h: r.done_at ? 'Scheduled in 24h' : undefined,
    // Learning engine
    score: r.viral_score === null || r.viral_score === undefined ? undefined : Math.round(r.viral_score * 100),
    viralChance: r.viral_score ?? null,
    scoreReasons: parseJson(r.score_reasons, []),
    scoredAt: r.score_at || null,
    firstAlertAt: r.first_alert_at || null,
    isViral: r.is_viral === null || r.is_viral === undefined ? null : Boolean(r.is_viral),
    viralReason: r.viral_reason || null,
    hook: r.hook || null,
    format: r.format || null,
  };
}

const POST_SELECT = `
  SELECT p.*, a.starred AS account_starred, w.name AS watchlist_name
  FROM posts p
  LEFT JOIN watch_accounts a ON a.id = p.account_id
  LEFT JOIN watchlists w ON w.id = a.watchlist_id`;

export function getPost(id, rootDir = process.cwd()) {
  const r = getDb(rootDir).prepare(`${POST_SELECT} WHERE p.id = ?`).get(Number(id));
  return r ? toTweetPost(r) : null;
}

function getRow(db, id) {
  const r = db.prepare('SELECT * FROM posts WHERE id = ?').get(Number(id));
  if (!r) throw httpError(404, 'Post not found.');
  return r;
}

/** Posts from the last `days` days, plus anything still in the team workflow. */
export function listPosts({ days = 7, limit = 400 } = {}, rootDir = process.cwd()) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  return getDb(rootDir)
    .prepare(
      `${POST_SELECT}
       WHERE p.posted_at >= ? OR p.status != 'New'
       ORDER BY p.posted_at DESC LIMIT ?`
    )
    .all(since, Math.min(2000, Number(limit) || 400))
    .map(toTweetPost);
}

/**
 * Store posts that came back from an X read (in the shape mapTweets produces).
 * New posts are inserted; known posts get fresh numbers. Every call also writes
 * an engagement snapshot, since we already paid for these numbers.
 * Returns the stored posts in TweetPost shape plus how many were new.
 */
export function upsertFetchedPosts(mapped, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const accounts = accountsByHandle(rootDir);
  const now = nowIso();
  const ids = [];
  let inserted = 0;

  tx(db, () => {
    for (const m of mapped || []) {
      if (!m?.xPostId) continue;
      const handle = String(m.handle || '').replace(/^@/, '');
      const account = accounts.get(handle.toLowerCase()) || null;
      const postedAt = m.postedAt || now;
      const ageMin = Math.max(0, (Date.now() - new Date(postedAt).getTime()) / 60000);
      const existing = db.prepare('SELECT id FROM posts WHERE x_post_id = ?').get(String(m.xPostId));
      let postId;

      if (existing) {
        postId = existing.id;
        db.prepare(
          `UPDATE posts SET likes = ?, reposts = ?, replies = ?, views = ?, quotes = ?, bookmarks = ?, metrics_at = ?,
             account_id = COALESCE(account_id, ?), author_followers = COALESCE(?, author_followers),
             updated_at = ? WHERE id = ?`
        ).run(m.likes || 0, m.reposts || 0, m.replies || 0, m.views || 0, m.quotes || 0, m.bookmarks || 0, now, account?.id ?? null, m.authorFollowers ?? null, now, postId);
      } else {
        const source = account && account.source !== 'discovered' ? 'Watchlist' : m.source || 'Keyword Search';
        const priority = account?.starred || source === 'Watchlist' ? 'High' : m.priority || 'Normal';
        const cf = contentFeatures(m);
        const res = db
          .prepare(
            `INSERT INTO posts (x_post_id, account_id, author_handle, author_name, author_followers, text,
               tweet_url, source, priority, categories, posted_at, likes, reposts, replies, views,
               metrics_at, why, ai_suggestions, eligible_for_api,
               quotes, bookmarks, format, hook, text_len, has_link, hashtags, cashtags)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            String(m.xPostId),
            account?.id ?? null,
            `@${handle}`,
            m.authorName || handle,
            m.authorFollowers ?? null,
            m.text || '',
            m.tweetUrl,
            source,
            priority,
            JSON.stringify(m.categories || []),
            postedAt,
            m.likes || 0,
            m.reposts || 0,
            m.replies || 0,
            m.views || 0,
            now,
            m.why || '',
            JSON.stringify(m.aiSuggestions || []),
            m.eligibleForApi === false ? 0 : 1,
            m.quotes || 0,
            m.bookmarks || 0,
            cf.format,
            cf.hook,
            cf.textLen,
            cf.hasLink,
            cf.hashtags,
            cf.cashtags
          );
        postId = Number(res.lastInsertRowid);
        inserted += 1;
        if (account) {
          db.prepare(
            `UPDATE watch_accounts SET posts_seen = posts_seen + 1,
               last_post_at = MAX(COALESCE(last_post_at, ''), ?), updated_at = ? WHERE id = ?`
          ).run(postedAt, now, account.id);
        }
      }

      db.prepare(
        `INSERT INTO post_snapshots (post_id, age_min, likes, reposts, replies, quotes, bookmarks, views)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(postId, Number(ageMin.toFixed(2)), m.likes || 0, m.reposts || 0, m.replies || 0, m.quotes || 0, m.bookmarks || 0, m.views || 0);
      ids.push(postId);
    }
  });

  // Every new look at a post updates its viral chance.
  const scored = scorePosts(ids, rootDir);

  const posts = ids.map((id) => getPost(id, rootDir)).filter(Boolean);
  return { posts, inserted, scored };
}

/** Return expired 15-minute claims to New. Safe to call often. */
export function expireClaims(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const now = Date.now();
  const expired = db
    .prepare(`SELECT id, author_name FROM posts WHERE status = 'Claimed' AND lock_until > 0 AND lock_until < ?`)
    .all(now);
  if (expired.length === 0) return 0;
  tx(db, () => {
    for (const p of expired) {
      db.prepare(
        `UPDATE posts SET status = 'New', owner_id = NULL, lock_until = 0, updated_at = ?
         WHERE id = ? AND status = 'Claimed' AND lock_until > 0 AND lock_until < ?`
      ).run(nowIso(), p.id, now);
    }
  });
  for (const p of expired) {
    writeAudit({ actor: SYSTEM_ACTOR, action: '15m lock expired · returned to New', target: `${p.author_name} (#${p.id})` }, rootDir);
  }
  return expired.length;
}

function label(row) {
  return `${row.author_name} (#${row.id})`;
}

export function claimPost(id, actor, ctx = {}, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  expireClaims(rootDir);
  const row = getRow(db, id);
  const res = db
    .prepare(
      `UPDATE posts SET status = 'Claimed', owner_id = ?, lock_until = ?, updated_at = ?
       WHERE id = ? AND status = 'New'`
    )
    .run(actor.id, Date.now() + CLAIM_LOCK_MS, nowIso(), row.id);
  if (res.changes === 0) throw httpError(409, 'Someone else already claimed this post.');
  writeAudit({ actor, action: 'Claimed post (15m lock)', target: label(row), ip: ctx.ip }, rootDir);
  return getPost(row.id, rootDir);
}

export function releasePost(id, actor, ctx = {}, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const row = getRow(db, id);
  if (row.owner_id !== actor.id && actor.role !== 'Admin') {
    throw httpError(403, 'Only the person who claimed this post (or an Admin) can release it.');
  }
  if (!['Claimed', 'Pending approval'].includes(row.status)) {
    throw httpError(409, `Cannot release a post that is "${row.status}".`);
  }
  db.prepare(
    `UPDATE posts SET status = 'New', owner_id = NULL, lock_until = 0, intent_url = NULL, lane = NULL,
       updated_at = ? WHERE id = ?`
  ).run(nowIso(), row.id);
  writeAudit({ actor, action: 'Released lock', target: label(row), ip: ctx.ip }, rootDir);
  return getPost(row.id, rootDir);
}

export function submitDraft(id, { draftText, replyAccount }, actor, ctx = {}, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  expireClaims(rootDir);
  const row = getRow(db, id);
  const text = String(draftText || '').trim();
  if (!text) throw httpError(400, 'Draft text is empty.');
  if (text.length > 280) throw httpError(400, `Draft is ${text.length} characters; X allows 280.`);
  if (['Replied', 'Pending approval'].includes(row.status) && row.owner_id !== actor.id) {
    throw httpError(409, `This post is already "${row.status}".`);
  }
  if (row.status === 'Claimed' && row.owner_id !== null && row.owner_id !== actor.id) {
    throw httpError(409, 'Another team member has claimed this post.');
  }
  if (row.status === 'Replied') throw httpError(409, 'This post has already been replied to.');
  const account = String(replyAccount || row.reply_account || '@company_official');
  db.prepare(
    `UPDATE posts SET status = 'Pending approval', owner_id = ?, draft_text = ?, reply_account = ?,
       lock_until = 0, rejection_reason = NULL, submitted_at = ?, updated_at = ? WHERE id = ?`
  ).run(actor.id, text, account, nowIso(), nowIso(), row.id);
  writeAudit({ actor, action: 'Submitted draft for approval', target: label(row), account, ip: ctx.ip }, rootDir);
  return getPost(row.id, rootDir);
}

export function rejectDraft(id, reason, actor, ctx = {}, rootDir = process.cwd()) {
  if (!['Admin', 'Approver'].includes(actor.role)) {
    throw httpError(403, 'Only Admins and Approvers can reject drafts.');
  }
  const db = getDb(rootDir);
  const row = getRow(db, id);
  if (row.status !== 'Pending approval') throw httpError(409, 'Only drafts waiting for approval can be rejected.');
  const why = String(reason || '').trim().slice(0, 500) || 'Needs changes';
  db.prepare(
    `UPDATE posts SET status = 'Claimed', rejection_reason = ?, lock_until = ?, updated_at = ? WHERE id = ?`
  ).run(why, Date.now() + CLAIM_LOCK_MS, nowIso(), row.id);
  writeAudit({ actor, action: `Rejected draft: ${why}`, target: label(row), ip: ctx.ip }, rootDir);
  return getPost(row.id, rootDir);
}

/** Server-side posting rules. Throws with a clear message if any rule blocks posting. */
function checkPostingRules(db, text, settings) {
  if (settings.pauseAllPosting) throw httpError(423, 'Emergency pause is on — posting is disabled.');
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const count = (since) =>
    db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE lane = 'API' AND done_at >= ?`).get(since).n;
  if (settings.dailyPostLimit > 0 && count(dayAgo) >= settings.dailyPostLimit) {
    throw httpError(429, `Daily post limit reached (${settings.dailyPostLimit} replies in 24h).`);
  }
  if (settings.hourlyPostLimit > 0 && count(hourAgo) >= settings.hourlyPostLimit) {
    throw httpError(429, `Hourly post limit reached (${settings.hourlyPostLimit} replies in the last hour).`);
  }
  if (settings.minDelayMinutes > 0) {
    const last = db.prepare(`SELECT MAX(done_at) AS t FROM posts WHERE lane = 'API'`).get().t;
    if (last) {
      const waitMs = new Date(last).getTime() + settings.minDelayMinutes * 60_000 - Date.now();
      if (waitMs > 0) {
        throw httpError(
          429,
          `Minimum delay between replies is ${settings.minDelayMinutes} min. Try again in ${Math.ceil(waitMs / 60000)} min.`
        );
      }
    }
  }
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const dup = db
    .prepare(`SELECT id FROM posts WHERE status = 'Replied' AND done_at >= ? AND lower(trim(draft_text)) = lower(trim(?))`)
    .get(weekAgo, text);
  if (dup) throw httpError(409, 'The same reply text was already posted this week. Change the wording.');
}

/**
 * Approve a draft and post it to X. Admin only (the company account rule).
 * If X refuses because the company account was not mentioned, the post stays in
 * Drafts on the "X hand-off" lane and the caller gets the intent URL.
 */
export async function approveAndPost(id, finalText, actor, ctx = {}, rootDir = process.cwd()) {
  if (actor.role !== 'Admin') {
    throw httpError(403, 'Only Admin can approve and post from the official company X account.');
  }
  const db = getDb(rootDir);
  const row = getRow(db, id);
  if (row.status === 'Replied') throw httpError(409, 'This post has already been replied to.');
  const text = String(finalText ?? row.draft_text ?? '').trim();
  if (!text) throw httpError(400, 'Reply text is empty.');
  if (text.length > 280) throw httpError(400, `Reply is ${text.length} characters; X allows 280.`);
  const settings = getSettings(rootDir);
  checkPostingRules(db, text, settings);

  try {
    const posted = await postTweetReply({ text, inReplyToTweetId: row.x_post_id, rootDir });
    const handleLabel = `@${posted.username}`;
    db.prepare(
      `UPDATE posts SET status = 'Replied', approver_id = ?, draft_text = ?, reply_account = ?, verified = 1,
         lane = 'API', done_at = ?, proof_url = ?, reply_x_post_id = ?, intent_url = NULL, lock_until = 0,
         updated_at = ? WHERE id = ?`
    ).run(actor.id, text, handleLabel, nowIso(), posted.tweetUrl, posted.tweetId, nowIso(), row.id);
    writeAudit({ actor, action: 'Approved & posted live to X', target: label(row), account: handleLabel, ip: ctx.ip }, rootDir);
    return { post: getPost(row.id, rootDir), posted };
  } catch (err) {
    if (err?.code === 'X_MENTION_REQUIRED' && err.intentUrl) {
      db.prepare(
        `UPDATE posts SET status = 'Claimed', approver_id = ?, draft_text = ?, verified = 0, lane = 'X hand-off',
           intent_url = ?, proof_url = NULL, lock_until = 0, updated_at = ? WHERE id = ?`
      ).run(actor.id, text, err.intentUrl, nowIso(), row.id);
      writeAudit({ actor, action: 'Opened X hand-off (kept in Drafts until posted)', target: label(row), ip: ctx.ip }, rootDir);
      throw httpError(409, err.message, { code: 'X_MENTION_REQUIRED', intentUrl: err.intentUrl, post: getPost(row.id, rootDir) });
    }
    throw err;
  }
}

/** Mark hand-off posts as replied once verification found the live reply on X. */
export function markVerified(results, username, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const handleLabel = username ? `@${username}` : '@company_official';
  const updated = [];
  tx(db, () => {
    for (const r of results || []) {
      if (!r?.verified || !r.tweetUrl) continue;
      const res = db
        .prepare(
          `UPDATE posts SET status = 'Replied', verified = 1, proof_url = ?, reply_x_post_id = ?, reply_account = ?,
             done_at = COALESCE(done_at, ?), intent_url = NULL, updated_at = ?
           WHERE id = ? AND status != 'Replied'`
        )
        .run(r.tweetUrl, r.tweetId || null, handleLabel, nowIso(), nowIso(), Number(r.id));
      if (res.changes > 0) updated.push(Number(r.id));
    }
  });
  if (updated.length > 0) {
    writeAudit({ action: 'Auto-verified live replies on X', target: `${updated.length} post(s) verified`, account: handleLabel }, rootDir);
  }
  return updated.map((id) => getPost(id, rootDir)).filter(Boolean);
}

/** Posts waiting on an X hand-off that still need verifying. */
export function pendingVerification(rootDir = process.cwd()) {
  return getDb(rootDir)
    .prepare(
      `SELECT id, x_post_id, draft_text, updated_at FROM posts
       WHERE intent_url IS NOT NULL AND status != 'Replied'`
    )
    .all();
}

function xPostIdFromUrl(url) {
  const m = String(url || '').match(/\/status\/(\d+)/);
  return m ? m[1] : null;
}

/** A post a team member pasted in by hand. Its numbers stay at 0 until the engine reads it. */
export function addManualPost({ authorName, handle, tweetUrl, text, topic }, actor, ctx = {}, rootDir = process.cwd()) {
  const name = String(authorName || '').trim();
  const body = String(text || '').trim();
  if (!name || !body) throw httpError(400, 'Author name and post text are required.');
  const cleanHandle = `@${String(handle || 'unknown').trim().replace(/^@/, '') || 'unknown'}`;
  const xId = xPostIdFromUrl(tweetUrl) || `manual-${Date.now()}`;
  const url = xPostIdFromUrl(tweetUrl) ? String(tweetUrl).trim() : `https://x.com/${cleanHandle.slice(1)}`;
  const db = getDb(rootDir);
  const existing = db.prepare('SELECT id FROM posts WHERE x_post_id = ?').get(xId);
  if (existing) return getPost(existing.id, rootDir);
  const categories = classifyCategories(body, topic);
  const res = db
    .prepare(
      `INSERT INTO posts (x_post_id, author_handle, author_name, text, tweet_url, source, priority,
         categories, posted_at, why, ai_suggestions, eligible_for_api)
       VALUES (?, ?, ?, ?, ?, 'Manual', 'Normal', ?, ?, ?, ?, 0)`
    )
    .run(
      xId,
      cleanHandle,
      name,
      body,
      url,
      JSON.stringify(categories),
      nowIso(),
      `Manually added by ${actor.name} for team evaluation.`,
      '[]'
    );
  const id = Number(res.lastInsertRowid);
  writeAudit({ actor, action: 'Added viral post link', target: `${name} (#${id})`, ip: ctx.ip }, rootDir);
  return getPost(id, rootDir);
}

const WORKFLOW_STATUSES = new Set(['New', 'Claimed', 'Pending approval', 'Approved', 'Verifying', 'Replied']);

/**
 * One-time import of a browser's old localStorage posts, so in-flight drafts are
 * not lost. Only real X posts (with a status id) are imported. Server state wins
 * unless the server copy is still untouched ("New").
 */
export function importPosts(items, actor, rootDir = process.cwd()) {
  const db = getDb(rootDir);
  let imported = 0;
  tx(db, () => {
    for (const p of Array.isArray(items) ? items.slice(0, 300) : []) {
      const xId = p?.xPostId && /^\d+$/.test(String(p.xPostId)) ? String(p.xPostId) : xPostIdFromUrl(p?.tweetUrl);
      if (!xId) continue;
      const status = WORKFLOW_STATUSES.has(p.status) ? (p.status === 'Verifying' ? 'Claimed' : p.status) : 'New';
      const existing = db.prepare('SELECT id, status FROM posts WHERE x_post_id = ?').get(xId);
      const postedAt = p.postedAt || new Date(Date.now() - Math.max(1, Number(p.ageMin) || 1) * 60000).toISOString();
      const workflow = [
        status,
        typeof p.ownerId === 'number' ? p.ownerId : null,
        status === 'Claimed' ? Number(p.lockUntil) || 0 : 0,
        p.draftText || null,
        p.replyAccount || '@company_official',
        typeof p.approverId === 'number' ? p.approverId : null,
        p.rejectionReason || null,
        p.intentUrl || null,
        p.proofUrl && !String(p.proofUrl).includes('/intent/') ? p.proofUrl : null,
        p.lane || null,
        p.verified ? 1 : 0,
        status === 'Replied' ? nowIso() : null,
      ];
      if (existing) {
        if (existing.status !== 'New' || status === 'New') continue;
        db.prepare(
          `UPDATE posts SET status = ?, owner_id = ?, lock_until = ?, draft_text = ?, reply_account = ?,
             approver_id = ?, rejection_reason = ?, intent_url = ?, proof_url = ?, lane = ?, verified = ?,
             done_at = ?, updated_at = ? WHERE id = ?`
        ).run(...workflow, nowIso(), existing.id);
      } else {
        const handle = `@${String(p.handle || 'unknown').replace(/^@/, '')}`;
        db.prepare(
          `INSERT INTO posts (x_post_id, author_handle, author_name, text, tweet_url, source, priority, categories,
             posted_at, likes, reposts, replies, views, why, ai_suggestions, eligible_for_api,
             status, owner_id, lock_until, draft_text, reply_account, approver_id, rejection_reason,
             intent_url, proof_url, lane, verified, done_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          xId,
          handle,
          String(p.authorName || handle),
          String(p.text || ''),
          String(p.tweetUrl || `https://x.com/${handle.slice(1)}/status/${xId}`),
          p.source === 'Watchlist' ? 'Watchlist' : 'Keyword Search',
          p.priority === 'High' ? 'High' : 'Normal',
          JSON.stringify(Array.isArray(p.categories) ? p.categories : []),
          postedAt,
          Number(p.likes) || 0,
          Number(p.reposts) || 0,
          Number(p.replies) || 0,
          Number(p.views) || 0,
          String(p.why || ''),
          JSON.stringify(Array.isArray(p.aiSuggestions) ? p.aiSuggestions : []),
          p.eligibleForApi === false ? 0 : 1,
          ...workflow
        );
      }
      imported += 1;
    }
  });
  if (imported > 0) {
    writeAudit({ actor, action: 'Imported posts from browser storage', target: `${imported} post(s)` }, rootDir);
  }
  return imported;
}
