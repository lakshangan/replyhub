// /api/engine/* — shared team data: posts + workflow, watchlists + stars,
// budget, settings and audit. Every route needs a signed-in user.
import { listAudit, writeAudit } from './audit.mjs';
import { getBudgetHistory, getBudgetStatus } from './budget.mjs';
import { getDb, getState } from './db.mjs';
import {
  addManualPost,
  approveAndPost,
  claimPost,
  expireClaims,
  getPost,
  importPosts,
  listPosts,
  rejectDraft,
  releasePost,
  submitDraft,
} from './posts.mjs';
import { getSettings, updateSettings } from './settings.mjs';
import { getInsights, runDailyLearning } from './learning/daily.mjs';
import { rescoreRecent } from './learning/scoring.mjs';
import { addSource, listSources, pollSource, removeSource, updateSource } from './news/sources.mjs';
import { clusterNewItems, crossCheckX, dismissStory, listStories, refreshStoryHeat } from './news/stories.mjs';
import { runNewsCycle } from './news/cycle.mjs';
import { aiConfigured, aiUsageToday, generateSuggestions, REPLY_MODEL } from './ai/replies.mjs';
import {
  addAccount,
  createWatchlist,
  deleteWatchlist,
  ensureSeedData,
  getAccount,
  importAccounts,
  listWatchlists,
  removeAccount,
  updateAccount,
  updateWatchlist,
} from './watchlists.mjs';

function adminOnly(user) {
  if (user.role !== 'Admin') {
    const err = new Error('Only Admins can do this.');
    err.status = 403;
    throw err;
  }
}

export function workerStatus(rootDir = process.cwd()) {
  const hb = getState(getDb(rootDir), 'worker:heartbeat', null);
  const alive = Boolean(hb?.at && Date.now() - new Date(hb.at).getTime() < 90_000);
  return { alive, lastHeartbeat: hb?.at || null, pid: hb?.pid || null, jobs: hb?.jobs || [] };
}

/** Everything the app needs in one cheap local call (no X reads). */
function syncPayload(rootDir) {
  expireClaims(rootDir);
  return {
    posts: listPosts({}, rootDir),
    audit: listAudit(200, rootDir),
    budget: getBudgetStatus(rootDir),
    settings: getSettings(rootDir),
    worker: workerStatus(rootDir),
    ai: { configured: aiConfigured(rootDir), model: REPLY_MODEL, usage: aiUsageToday(rootDir) },
    serverTime: Date.now(),
  };
}

export async function handleEngineRequest(req, res, { user, url, readJsonBody, sendJson, ip, rootDir = process.cwd() }) {
  const p = url.pathname;
  const m = req.method;
  const ctx = { ip };
  ensureSeedData(rootDir);

  try {
    // ---- sync / status ----
    if (p === '/api/engine/sync' && m === 'GET') return sendJson(res, 200, syncPayload(rootDir));
    if (p === '/api/engine/status' && m === 'GET') {
      return sendJson(res, 200, { budget: getBudgetStatus(rootDir), worker: workerStatus(rootDir) });
    }

    // ---- budget & settings ----
    if (p === '/api/engine/budget' && m === 'GET') {
      const days = Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 30));
      return sendJson(res, 200, { today: getBudgetStatus(rootDir), history: getBudgetHistory(days, rootDir) });
    }
    if (p === '/api/engine/settings' && m === 'GET') return sendJson(res, 200, { settings: getSettings(rootDir) });
    if (p === '/api/engine/settings' && m === 'PATCH') {
      adminOnly(user);
      const body = await readJsonBody(req);
      const { settings, changed } = updateSettings(body, rootDir);
      if (changed.includes('viralThreshold')) rescoreRecent(6, rootDir);
      if (changed.length > 0) {
        const quiet = changed.every((k) => k === 'brandVoice');
        if (!quiet) writeAudit({ actor: user, action: `Updated settings: ${changed.join(', ')}`, ip }, rootDir);
      }
      return sendJson(res, 200, { settings, budget: getBudgetStatus(rootDir) });
    }

    // ---- learning engine ----
    if (p === '/api/engine/insights' && m === 'GET') {
      return sendJson(res, 200, getInsights(rootDir));
    }
    if (p === '/api/engine/learning/run' && m === 'POST') {
      adminOnly(user);
      const result = runDailyLearning({ force: true, actor: user }, rootDir);
      return sendJson(res, 200, { summary: result.summary, insights: getInsights(rootDir) });
    }

    // ---- outside news ----
    if (p === '/api/engine/news' && m === 'GET') {
      const hours = Math.min(168, Math.max(1, Number(url.searchParams.get('hours')) || 48));
      return sendJson(res, 200, { stories: listStories({ hours }, rootDir), sources: listSources(rootDir) });
    }
    if (p === '/api/engine/news/refresh' && m === 'POST') {
      const r = await runNewsCycle(rootDir);
      return sendJson(res, 200, { result: r, stories: listStories({}, rootDir), sources: listSources(rootDir) });
    }
    if (p === '/api/engine/news/sources' && m === 'POST') {
      adminOnly(user);
      const body = await readJsonBody(req);
      const id = addSource(body, rootDir);
      const src = getDb(rootDir).prepare('SELECT * FROM news_sources WHERE id = ?').get(id);
      await pollSource(src, rootDir); // first look right away (records what is there)
      writeAudit({ actor: user, action: 'Added news source', target: src.name, ip }, rootDir);
      return sendJson(res, 201, { sources: listSources(rootDir) });
    }
    const srcMatch = p.match(/^\/api\/engine\/news\/sources\/(\d+)$/);
    if (srcMatch && m === 'PATCH') {
      adminOnly(user);
      updateSource(srcMatch[1], await readJsonBody(req), rootDir);
      return sendJson(res, 200, { sources: listSources(rootDir) });
    }
    if (srcMatch && m === 'DELETE') {
      adminOnly(user);
      const s = removeSource(srcMatch[1], rootDir);
      writeAudit({ actor: user, action: 'Removed news source', target: s.name, ip }, rootDir);
      return sendJson(res, 200, { sources: listSources(rootDir) });
    }
    const storyMatch = p.match(/^\/api\/engine\/news\/stories\/(\d+)\/(xcheck|dismiss)$/);
    if (storyMatch && m === 'POST') {
      if (storyMatch[2] === 'dismiss') {
        dismissStory(storyMatch[1], rootDir);
      } else {
        const r = await crossCheckX({ storyId: storyMatch[1], userId: user.id }, rootDir);
        if (r.reason) return sendJson(res, 400, { error: `Cannot search X: ${r.reason}` });
        if (r.checked === 0) return sendJson(res, 429, { error: 'Discovery read budget is used up for today, or the story has too few keywords.' });
        clusterNewItems(rootDir);
        refreshStoryHeat(rootDir);
      }
      return sendJson(res, 200, { stories: listStories({}, rootDir) });
    }

    // ---- audit ----
    if (p === '/api/engine/audit' && m === 'GET') {
      return sendJson(res, 200, { audit: listAudit(Number(url.searchParams.get('limit')) || 200, rootDir) });
    }

    // ---- watchlists ----
    if (p === '/api/engine/watchlists' && m === 'GET') return sendJson(res, 200, listWatchlists(rootDir));
    if (p === '/api/engine/watchlists' && m === 'POST') {
      const body = await readJsonBody(req);
      const id = createWatchlist(body, user, rootDir);
      writeAudit({ actor: user, action: 'Created watchlist', target: String(body.name || '').trim(), ip }, rootDir);
      return sendJson(res, 201, { id, ...listWatchlists(rootDir) });
    }
    const listMatch = p.match(/^\/api\/engine\/watchlists\/(\d+)$/);
    if (listMatch && m === 'PATCH') {
      const body = await readJsonBody(req);
      const before = updateWatchlist(listMatch[1], body, rootDir);
      if (typeof body.enabled === 'boolean' && Boolean(before.enabled) !== body.enabled) {
        writeAudit({ actor: user, action: body.enabled ? 'Resumed watchlist' : 'Paused watchlist', target: before.name, ip }, rootDir);
      }
      return sendJson(res, 200, listWatchlists(rootDir));
    }
    if (listMatch && m === 'DELETE') {
      const row = deleteWatchlist(listMatch[1], rootDir);
      writeAudit({ actor: user, action: 'Deleted watchlist (accounts kept as Unsorted)', target: row.name, ip }, rootDir);
      return sendJson(res, 200, listWatchlists(rootDir));
    }

    // ---- watched accounts & stars ----
    if (p === '/api/engine/accounts' && m === 'POST') {
      const body = await readJsonBody(req);
      const id = addAccount(body, user, rootDir);
      const acc = getAccount(id, rootDir);
      writeAudit({ actor: user, action: acc?.starred ? 'Added & starred account' : 'Added account to watchlist', target: acc?.handle || '', ip }, rootDir);
      return sendJson(res, 201, { account: acc, ...listWatchlists(rootDir) });
    }
    if (p === '/api/engine/accounts/import' && m === 'POST') {
      const body = await readJsonBody(req);
      const added = importAccounts(body.accounts, user, rootDir);
      if (added > 0) writeAudit({ actor: user, action: 'Imported watchlist from browser storage', target: `${added} account(s)`, ip }, rootDir);
      return sendJson(res, 200, { added, ...listWatchlists(rootDir) });
    }
    const accMatch = p.match(/^\/api\/engine\/accounts\/(\d+)$/);
    if (accMatch && m === 'PATCH') {
      const body = await readJsonBody(req);
      const { before, after } = updateAccount(accMatch[1], body, rootDir);
      if (typeof body.starred === 'boolean' && Boolean(before.starred) !== body.starred) {
        writeAudit({ actor: user, action: body.starred ? 'Starred account' : 'Unstarred account', target: after.handle, ip }, rootDir);
      }
      return sendJson(res, 200, { account: after, ...listWatchlists(rootDir) });
    }
    if (accMatch && m === 'DELETE') {
      const row = removeAccount(accMatch[1], rootDir);
      writeAudit({ actor: user, action: 'Removed account from watchlist', target: `@${row.handle}`, ip }, rootDir);
      return sendJson(res, 200, listWatchlists(rootDir));
    }

    // ---- posts & workflow ----
    if (p === '/api/engine/posts' && m === 'GET') {
      expireClaims(rootDir);
      const days = Math.min(30, Math.max(1, Number(url.searchParams.get('days')) || 7));
      return sendJson(res, 200, { posts: listPosts({ days }, rootDir) });
    }
    if (p === '/api/engine/posts' && m === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, { post: addManualPost(body, user, ctx, rootDir) });
    }
    if (p === '/api/engine/posts/import' && m === 'POST') {
      const body = await readJsonBody(req);
      const imported = importPosts(body.posts, user, rootDir);
      return sendJson(res, 200, { imported, posts: listPosts({}, rootDir) });
    }
    const postAction = p.match(/^\/api\/engine\/posts\/(\d+)\/(claim|release|submit|reject|approve)$/);
    if (postAction && m === 'POST') {
      const [, id, action] = postAction;
      const body = action === 'claim' || action === 'release' ? {} : await readJsonBody(req);
      if (action === 'claim') return sendJson(res, 200, { post: claimPost(id, user, ctx, rootDir) });
      if (action === 'release') return sendJson(res, 200, { post: releasePost(id, user, ctx, rootDir) });
      if (action === 'submit') return sendJson(res, 200, { post: submitDraft(id, body, user, ctx, rootDir) });
      if (action === 'reject') return sendJson(res, 200, { post: rejectDraft(id, body.reason, user, ctx, rootDir) });
      if (action === 'approve') {
        const result = await approveAndPost(id, body.finalText, user, ctx, rootDir);
        return sendJson(res, 200, result);
      }
    }
    const sugMatch = p.match(/^\/api\/engine\/posts\/(\d+)\/suggestions$/);
    if (sugMatch && m === 'POST') {
      // Any team member can ask Claude for (new) suggestions; the daily cap applies.
      await generateSuggestions(sugMatch[1], { reason: 'manual', rootDir });
      return sendJson(res, 200, { post: getPost(sugMatch[1], rootDir), ai: { usage: aiUsageToday(rootDir) } });
    }
    const postGet = p.match(/^\/api\/engine\/posts\/(\d+)$/);
    if (postGet && m === 'GET') {
      const post = getPost(postGet[1], rootDir);
      return post ? sendJson(res, 200, { post }) : sendJson(res, 404, { error: 'Post not found.' });
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    const status = typeof err?.status === 'number' ? err.status : 500;
    if (status >= 500) console.error('[engine]', err);
    return sendJson(res, status, {
      error: err?.message || 'Engine request failed',
      ...(err?.code ? { code: err.code } : {}),
      ...(err?.intentUrl ? { intentUrl: err.intentUrl } : {}),
      ...(err?.post ? { post: err.post } : {}),
    });
  }
}
