import http from 'node:http';
import { pathToFileURL } from 'node:url';
import {
  authenticateRequest,
  checkRateLimit,
  getClientIp,
  handleAuthRequest,
} from './auth.mjs';
import {
  fetchRegionalTrends,
  fetchViralPosts,
  fetchXApiUsage,
  getXApiConfigStatus,
  handleXOAuth2Callback,
  postTweetReply,
  startXOAuth2,
  verifyAndSaveXUserTokens,
  verifyRepliesBatch,
  verifyReplyPosted,
} from './xApi.mjs';
import { handleEngineRequest, workerStatus } from './engine/routes.mjs';
import { allowance, BudgetExceededError, getBudgetStatus, recordReads } from './engine/budget.mjs';
import { getDb, getState, setState } from './engine/db.mjs';
import { writeAudit } from './engine/audit.mjs';
import { markVerified, pendingVerification, upsertFetchedPosts } from './engine/posts.mjs';
import { ensureSeedData, getActiveWatchAccounts, markAccountsChecked } from './engine/watchlists.mjs';

const PORT = Number(process.env.API_PORT || 8000);

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  });
  res.end(status === 204 ? undefined : JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('Request body too large'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendError(res, err, fallback, defaultStatus = 500) {
  const status = typeof err?.status === 'number' ? err.status : defaultStatus;
  sendJson(res, status, {
    error: err?.message || fallback,
    ...(err?.code ? { code: err.code } : {}),
    ...(err?.intentUrl ? { intentUrl: err.intentUrl } : {}),
  });
}

/**
 * Manual "fetch live posts" from the app. Budget-aware:
 *  - watchlist part (starred first) is charged to the "watchlist" budget and only
 *    asks X for posts newer than the last fetch (since_id);
 *  - keyword part is charged to "discovery", the smallest share.
 * Everything returned is stored once in the shared database.
 */
async function handleViralFetch(req, res, url, user) {
  const body = req.method === 'POST' ? await readJsonBody(req) : {};
  const topic = body.topic || url.searchParams.get('topic') || 'All';
  const query = body.query || url.searchParams.get('query') || '';
  const maxResults = Math.min(50, Math.max(10, Number(body.maxResults || url.searchParams.get('maxResults')) || 15));
  // When the worker is running, its watcher already checks every watched account;
  // reading them again from the app would pay twice for the same posts.
  const watcherRunning = workerStatus().alive;
  const includeWatchlist =
    !watcherRunning && (body.includeWatchlist !== undefined ? Boolean(body.includeWatchlist) : true);

  ensureSeedData();
  const db = getDb();
  const handles = getActiveWatchAccounts()
    .slice(0, 12)
    .map((a) => a.handle.replace(/^@/, ''));
  const wlAllowed = includeWatchlist && handles.length > 0 ? allowance('watchlist', 20) : 0;
  const kwAllowed = allowance('discovery', maxResults);
  const wlMax = wlAllowed >= 10 ? wlAllowed : 0;
  const kwMax = kwAllowed >= 10 ? kwAllowed : 0;
  if (wlMax === 0 && kwMax === 0) {
    throw new BudgetExceededError(includeWatchlist ? 'watchlist' : 'discovery', getBudgetStatus());
  }

  const sinceKey = `since:viral-watchlist:${handles.map((h) => h.toLowerCase()).sort().join(',')}`;
  const result = await fetchViralPosts({
    topic,
    query,
    maxResults,
    existingUrls: [],
    watchlistHandles: handles,
    includeWatchlist,
    watchlistMax: wlMax,
    keywordMax: kwMax,
    watchlistSinceId: getState(db, sinceKey, null),
  });

  const m = result.meta;
  recordReads({ category: 'watchlist', reads: m.watchlistReadCount, endpoint: 'search/recent', note: 'app fetch · watchlist', userId: user.id });
  recordReads({ category: 'discovery', reads: m.keywordReadCount, endpoint: 'search/recent', note: `app fetch · "${query || topic}"`, userId: user.id });
  if (m.watchlistNewestId) setState(db, sinceKey, m.watchlistNewestId);

  const counts = new Map();
  for (const p of result.posts) {
    if (p.source !== 'Watchlist') continue;
    const h = p.handle.replace(/^@/, '').toLowerCase();
    counts.set(h, (counts.get(h) || 0) + 1);
  }
  if (wlMax > 0) markAccountsChecked(handles, counts);

  const stored = upsertFetchedPosts(result.posts);
  if (m.fetchedCount > 0) {
    writeAudit({
      actor: user,
      action: 'Fetched live X posts',
      target: `${stored.inserted} new · ${m.fetchedCount} reads · $${m.readCostUsd.toFixed(3)}`,
      ip: getClientIp(req),
    });
  }

  sendJson(res, 200, {
    posts: stored.posts,
    meta: {
      ...m,
      addedCount: stored.inserted,
      watchlistCount: stored.posts.filter((p) => p.source === 'Watchlist').length,
      watcherRunning,
      keywordCount: stored.posts.filter((p) => p.source === 'Keyword Search').length,
      budget: getBudgetStatus(),
    },
  });
}

/** Verify X hand-off replies for every pending post in the shared store. */
async function handleVerifyBatch(req, res, user) {
  const body = await readJsonBody(req);
  const pending = pendingVerification();
  if (pending.length === 0) return sendJson(res, 200, { username: null, results: [], posts: [] });
  if (allowance('ops', 30) < 10) throw new BudgetExceededError('ops', getBudgetStatus());

  const db = getDb();
  const username = body.username || undefined;
  const sinceKey = `since:verify:${String(username || 'default').toLowerCase()}`;
  const oldest = pending.reduce((min, p) => (p.updated_at < min ? p.updated_at : min), pending[0].updated_at);
  const result = await verifyRepliesBatch({
    items: pending.map((p) => ({ id: p.id, inReplyToTweetId: p.x_post_id, expectedText: p.draft_text || '' })),
    username,
    sinceId: getState(db, sinceKey, null),
    startTime: new Date(new Date(oldest).getTime() - 2 * 60_000).toISOString(),
  });
  recordReads({ category: 'ops', reads: result.readCount, endpoint: 'search/recent', note: 'verify hand-off replies', userId: user.id });
  if (result.newestId) setState(db, sinceKey, result.newestId);
  const posts = markVerified(result.results, result.username);
  sendJson(res, 200, { username: result.username, results: result.results, posts });
}

export async function handleXApiRequest(req, res) {
  if (await handleAuthRequest(req, res, readJsonBody)) {
    return true;
  }

  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {});
    return true;
  }

  const url = new URL(req.url || '/', 'http://localhost');

  // ---- shared engine data (posts, workflow, watchlists, budget) ----
  if (url.pathname.startsWith('/api/engine/')) {
    const ip = getClientIp(req);
    const limit = checkRateLimit(`engine:${ip}`, 300, 60_000);
    if (!limit.allowed) {
      sendJson(res, 429, { error: `Rate limit exceeded. Retry in ${limit.retryAfterSec}s.` });
      return true;
    }
    const user = authenticateRequest(req);
    if (!user) {
      sendJson(res, 401, { error: 'Authentication required.' });
      return true;
    }
    await handleEngineRequest(req, res, { user, url, readJsonBody, sendJson, ip });
    return true;
  }

  let sessionUser = null;
  if (url.pathname.startsWith('/api/x/')) {
    const ip = getClientIp(req);
    const limit = checkRateLimit(`xapi:${ip}`, 60, 60_000);
    if (!limit.allowed) {
      sendJson(res, 429, { error: `Rate limit exceeded. Retry in ${limit.retryAfterSec}s.` });
      return true;
    }

    if (url.pathname !== '/api/x/callback') {
      sessionUser = authenticateRequest(req);
      if (!sessionUser) {
        sendJson(res, 401, { error: 'Authentication required.' });
        return true;
      }

      const adminOnlyPaths = new Set([
        '/api/x/oauth/start',
        '/api/x/connect-tokens',
        '/api/x/reply',
      ]);
      if (adminOnlyPaths.has(url.pathname) && sessionUser.role !== 'Admin') {
        sendJson(res, 403, {
          error: 'Only Admin (Lakshan) can manage or post from the official company X account.',
        });
        return true;
      }
    }
  }

  if (url.pathname === '/api/x/health' && req.method === 'GET') {
    sendJson(res, 200, getXApiConfigStatus());
    return true;
  }

  if (url.pathname === '/api/x/usage' && req.method === 'GET') {
    try {
      const days = url.searchParams.get('days') || 30;
      const result = await fetchXApiUsage({ days });
      sendJson(res, 200, result);
    } catch (err) {
      sendError(res, err, 'Failed to fetch X API usage');
    }
    return true;
  }

  if (url.pathname === '/api/x/viral' && (req.method === 'GET' || req.method === 'POST')) {
    try {
      await handleViralFetch(req, res, url, sessionUser);
    } catch (err) {
      sendError(res, err, 'Failed to fetch viral posts from X API');
    }
    return true;
  }

  if (url.pathname === '/api/x/oauth/start' && req.method === 'GET') {
    try {
      const host = req.headers.host || 'localhost:5173';
      const originUrl = `http://${host}`;
      const result = startXOAuth2(process.cwd(), originUrl);
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 400, { error: err?.message || 'Failed to start OAuth2' });
    }
    return true;
  }

  if (url.pathname === '/api/x/callback' && req.method === 'GET') {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const errParam = url.searchParams.get('error');
    if (errParam || !code || !state) {
      res.writeHead(302, {
        Location: `/?x_oauth_error=${encodeURIComponent(errParam || 'Missing code/state')}`,
      });
      res.end();
      return true;
    }
    try {
      const result = await handleXOAuth2Callback({ code, state });
      res.writeHead(302, {
        Location: `/?x_connected=${encodeURIComponent(result.username)}`,
      });
      res.end();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OAuth callback failed';
      res.writeHead(302, {
        Location: `/?x_oauth_error=${encodeURIComponent(msg)}`,
      });
      res.end();
    }
    return true;
  }

  if (url.pathname === '/api/x/connect-tokens' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = await verifyAndSaveXUserTokens({
        accessToken: body.accessToken,
        accessTokenSecret: body.accessTokenSecret,
      });
      sendJson(res, 200, result);
    } catch (err) {
      sendError(res, err, 'Failed to verify X Access Tokens', 400);
    }
    return true;
  }

  // Direct post (e.g. standalone company tweets). Replies to feed posts go
  // through /api/engine/posts/:id/approve, which enforces the posting rules.
  if (url.pathname === '/api/x/reply' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = await postTweetReply({
        text: body.text,
        inReplyToTweetId: body.inReplyToTweetId,
        mode: body.mode || 'reply',
      });
      sendJson(res, 200, result);
    } catch (err) {
      sendError(res, err, 'Failed to post reply to X');
    }
    return true;
  }

  if (url.pathname === '/api/x/verify-reply' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (allowance('ops', 20) < 10) throw new BudgetExceededError('ops', getBudgetStatus());
      const result = await verifyReplyPosted({
        inReplyToTweetId: body.inReplyToTweetId,
        expectedText: body.expectedText,
        username: body.username,
      });
      recordReads({ category: 'ops', reads: result.readCount, endpoint: 'search/recent', note: 'verify single reply', userId: sessionUser?.id });
      sendJson(res, 200, result);
    } catch (err) {
      sendError(res, err, 'Failed to verify reply on X');
    }
    return true;
  }

  if (url.pathname === '/api/x/verify-batch' && req.method === 'POST') {
    try {
      await handleVerifyBatch(req, res, sessionUser);
    } catch (err) {
      sendError(res, err, 'Failed to batch verify replies on X');
    }
    return true;
  }

  if (url.pathname === '/api/x/trends' && (req.method === 'GET' || req.method === 'POST')) {
    try {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const region = body.region || url.searchParams.get('region') || 'US';
      const trendQuery = body.trendQuery || url.searchParams.get('trendQuery') || '';
      const wanted = Math.min(50, Math.max(10, Number(body.maxResults || url.searchParams.get('maxResults')) || 15));
      // Trends always run one post search (clicked trend, or the top 3 trends).
      const allowed = allowance('discovery', wanted);
      if (allowed < 10) throw new BudgetExceededError('discovery', getBudgetStatus());
      const existingUrls = Array.isArray(body.existingUrls) ? body.existingUrls : [];
      const result = await fetchRegionalTrends({
        region,
        trendQuery,
        maxResults: allowed,
        existingUrls,
      });
      recordReads({
        category: 'discovery',
        reads: result?.meta?.fetchedCount || 0,
        endpoint: 'search/recent',
        note: `regional trends ${region}${trendQuery ? ` · "${trendQuery}"` : ''}`,
        userId: sessionUser?.id,
      });
      sendJson(res, 200, result);
    } catch (err) {
      sendError(res, err, 'Failed to fetch regional trends from X API');
    }
    return true;
  }

  return false;
}

// Works on Windows too (argv[1] is a C:\ path there, not a file:// URL).
const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const server = http.createServer(async (req, res) => {
    const handled = await handleXApiRequest(req, res);
    if (!handled) {
      sendJson(res, 404, { error: 'Not found' });
    }
  });
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Local X API backend listening on http://127.0.0.1:${PORT}`);
  });
}
