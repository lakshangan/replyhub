  import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_WATCHLIST_HANDLES = [
  'elonmusk',
  'VeniceAI',
  'cz_binance',
  'genspark_ai',
  'VitalikButerin',
  'karpathy',
  'sama',
  'demishassabis',
  'levelsio',
  'rauchg',
  'ehartford',
];

const TOPIC_QUERIES = {
  All: '("uncensored ai" OR "uncensored AI" OR "open weights" OR "local LLM" OR "AI agent" OR "vibe coding") -is:retweet -is:reply lang:en',
  'Vibe coding': '("vibe coding" OR cursor OR windsurf OR "claude code" OR "ai coding") -is:retweet -is:reply lang:en',
  'AI & data': '("uncensored ai" OR "AI agent" OR "data pipeline" OR RAG OR "LLM eval") -is:retweet -is:reply lang:en',
  'Multimodal AI': '("multimodal AI" OR "video generation" OR "voice AI" OR "vision model" OR "image generation") -is:retweet -is:reply lang:en',
  'Uncensored AI': '("uncensored ai" OR "uncensored AI" OR "open weights" OR "local LLM" OR llama OR deepseek OR qwen) -is:retweet -is:reply lang:en',
  Web3: '(Web3 OR Solana OR Ethereum OR DeFi OR "onchain AI") -is:retweet -is:reply lang:en',
};

const AVATAR_TONES = ['coral', 'slate', 'emerald', 'indigo'];

export function loadEnvFile(rootDir = process.cwd()) {
  const envPath = path.join(rootDir, '.env');
  const vars = { ...process.env };
  if (!fs.existsSync(envPath)) return vars;

  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!vars[key]) {
      vars[key] = val;
    }
  }
  return vars;
}

export function formatTimeAgo(ageMin) {
  if (ageMin < 1) return 'Just now';
  if (ageMin < 60) return `${ageMin}m ago`;
  const hrs = Math.floor(ageMin / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function formatTimestampLabel(date) {
  return date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function classifyCategories(text, fallbackTopic) {
  const lower = text.toLowerCase();
  const matched = [];
  if (/(uncensored|open weight|local llm|ollama|llama|deepseek|qwen|venice)/.test(lower)) {
    matched.push('Uncensored AI');
  }
  if (/(vibe cod|cursor|windsurf|claude code|copilot|coding agent)/.test(lower)) {
    matched.push('Vibe coding');
  }
  if (/(multimodal|video|audio|voice|vision|image gen|sora|veo)/.test(lower)) {
    matched.push('Multimodal AI');
  }
  if (/(web3|crypto|solana|ethereum|defi|onchain|token|blockchain|bnb|binance)/.test(lower)) {
    matched.push('Web3');
  }
  if (/(ai|llm|agent|data|rag|eval|model|openai|anthropic|gemini|genspark|grok)/.test(lower)) {
    matched.push('AI & data');
  }
  if (matched.length === 0) {
    matched.push(fallbackTopic && fallbackTopic !== 'All' ? fallbackTopic : 'Uncensored AI');
  }
  return matched.slice(0, 2);
}

export function buildSuggestions(categories, handle) {
  const primary = categories[0] || 'Uncensored AI';
  if (primary === 'Uncensored AI') {
    return [
      `Open-weight & uncensored AI is moving fast — local control with zero vendor lock-in is huge.`,
      `Great point ${handle}. Running evals on uncensored / open-weight models vs hosted APIs has gotten surprisingly close.`,
      `What hardware or inference stack are you seeing the best latency on right now?`,
    ];
  }
  if (primary === 'Vibe coding') {
    return [
      `Love this take, ${handle} — shipping fast works best when deterministic checks catch regressions before merge.`,
      `We see the same pattern in production: AI-assisted velocity + strict type/test guardrails is the real unlock.`,
      `Curious what your review loop looks like once the prototype crosses into production traffic?`,
    ];
  }
  if (primary === 'Multimodal AI') {
    return [
      `The latency drop on multimodal workflows is the biggest shift this quarter — real-time UX changes everything.`,
      `Great breakdown ${handle}. Are you running inference edge-first or batching frames server-side?`,
      `This is where multimodal stops being a demo and becomes core product infrastructure.`,
    ];
  }
  if (primary === 'Web3') {
    return [
      `Onchain verification paired with offchain compute is finally hitting usable latency.`,
      `Strong point ${handle} — transparent settlement + verifiable agent actions is a killer combo.`,
      `How are you handling key management and rate limits for autonomous flows?`,
    ];
  }
  return [
    `Sharp observation ${handle} — evaluation and data quality still separate real products from wrappers.`,
    `We noticed the exact same bottleneck in production pipelines: observability matters more than prompt tweaks.`,
    `Curious how your team benchmarks reliability across model updates?`,
  ];
}

function engagementRank(p) {
  return (p.likes || 0) + (p.reposts || 0) * 2 + (p.replies || 0) * 1.5;
}

// Only for local testing against a fake X server; never set in production.
const X_API_BASE = (process.env.X_API_BASE_URL || 'https://api.x.com').replace(/\/$/, '');

export async function runXSearch({
  bearerToken,
  searchQuery,
  maxResults,
  sortOrder = 'relevancy',
  sinceId,
  startTime,
  nextToken,
}) {
  // X requires max_results between 10 and 100 for recent search.
  const clampedMax = Math.max(10, Math.min(100, Number(maxResults) || 15));
  const params = new URLSearchParams({
    query: searchQuery,
    sort_order: sortOrder,
    max_results: String(clampedMax),
    // Extra fields cost nothing (X bills per post returned) and feed the learning engine.
    'tweet.fields': TWEET_FIELDS,
    expansions: TWEET_EXPANSIONS,
    'user.fields': 'name,username,public_metrics,verified',
    'media.fields': 'type',
  });
  // since_id: only return posts newer than the last one we read, so a poll that
  // finds nothing new costs nothing.
  if (sinceId && /^\d+$/.test(String(sinceId))) params.set('since_id', String(sinceId));
  // start_time: only posts created after our last look (the watcher uses this).
  if (!sinceId && startTime) params.set('start_time', new Date(startTime).toISOString().replace(/\.\d{3}Z$/, 'Z'));
  if (nextToken) params.set('next_token', String(nextToken));

  const apiUrl = `${X_API_BASE}/2/tweets/search/recent?${params.toString()}`;
  const response = await fetch(apiUrl, {
    headers: {
      Authorization: `Bearer ${bearerToken}`,
    },
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload?.detail || payload?.title || `X API error (${response.status})`;
    const err = new Error(detail);
    err.status = response.status;
    const reset = Number(response.headers.get('x-rate-limit-reset'));
    if (Number.isFinite(reset) && reset > 0) err.retryAt = reset * 1000;
    throw err;
  }

  return {
    tweets: attachMediaTypes(payload),
    users: Array.isArray(payload.includes?.users) ? payload.includes.users : [],
    newestId: payload.meta?.newest_id || null,
    nextToken: payload.meta?.next_token || null,
  };
}

const TWEET_FIELDS = 'public_metrics,created_at,author_id,entities,attachments,note_tweet';
const TWEET_EXPANSIONS = 'author_id,attachments.media_keys';

/** Put each post's media types (photo/video/animated_gif) on the post itself. */
function attachMediaTypes(payload) {
  const tweets = Array.isArray(payload?.data) ? payload.data : [];
  const media = new Map((payload?.includes?.media || []).map((m) => [m.media_key, m.type]));
  for (const t of tweets) {
    t._mediaTypes = (t.attachments?.media_keys || []).map((k) => media.get(k)).filter(Boolean);
  }
  return tweets;
}

/**
 * Fresh numbers for posts we already know (up to 100 ids per call).
 * Billed per post returned, so callers must check the read budget first.
 */
export async function lookupTweets({ ids, rootDir = process.cwd() }) {
  const env = loadEnvFile(rootDir);
  const bearerToken = env.X_API_BEARER_TOKEN;
  if (!bearerToken) {
    const err = new Error('X_API_BEARER_TOKEN is not configured in .env');
    err.status = 401;
    throw err;
  }
  const clean = [...new Set((ids || []).map(String).filter((id) => /^\d+$/.test(id)))].slice(0, 100);
  if (clean.length === 0) return { tweets: [], users: [] };
  const params = new URLSearchParams({
    ids: clean.join(','),
    'tweet.fields': TWEET_FIELDS,
    expansions: TWEET_EXPANSIONS,
    'user.fields': 'name,username,public_metrics,verified',
    'media.fields': 'type',
  });
  const response = await fetch(`${X_API_BASE}/2/tweets?${params.toString()}`, {
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(payload?.detail || payload?.title || `X API error (${response.status})`);
    err.status = response.status;
    throw err;
  }
  return {
    tweets: attachMediaTypes(payload),
    users: Array.isArray(payload.includes?.users) ? payload.includes.users : [],
  };
}

export function mapTweets({ tweets, users, source, priority, topic, existingSet, now }) {
  const usersById = new Map(users.map((u) => [u.id, u]));

  return tweets
    .map((tweet, idx) => {
      const user = usersById.get(tweet.author_id) || {};
      const username = user.username || 'x_user';
      const handle = `@${username}`;
      const authorName = user.name || username;
      const tweetUrl = `https://x.com/${username}/status/${tweet.id}`;

      if (existingSet.has(tweetUrl.toLowerCase())) {
        return null;
      }
      existingSet.add(tweetUrl.toLowerCase());

      const metrics = tweet.public_metrics || {};
      const likes = metrics.like_count ?? 0;
      const reposts = metrics.retweet_count ?? 0;
      const replies = metrics.reply_count ?? 0;
      const views = metrics.impression_count ?? 0;
      const quotes = metrics.quote_count ?? 0;
      const bookmarks = metrics.bookmark_count ?? 0;
      const fullText = tweet.note_tweet?.text || tweet.text || '';

      const createdAt = tweet.created_at ? new Date(tweet.created_at) : new Date(now);
      const ageMin = Math.max(1, Math.round((now - createdAt.getTime()) / 60000));
      const momentum = Math.max(1, Math.round(views / ageMin));
      const categories = classifyCategories(tweet.text || '', topic);

      const initials =
        authorName
          .split(/\s+/)
          .map((w) => w[0])
          .join('')
          .slice(0, 2)
          .toUpperCase() || 'X';

      return {
        id: Number(tweet.id.slice(-9)) || Date.now() + idx,
        xPostId: tweet.id,
        authorName,
        handle,
        initials,
        avatarTone: priority === 'High' ? 'coral' : AVATAR_TONES[idx % AVATAR_TONES.length],
        categories,
        source,
        priority,
        text: tweet.text || '',
        tweetUrl,
        timeAgo: formatTimeAgo(ageMin),
        timestampLabel: formatTimestampLabel(createdAt),
        likes,
        reposts,
        replies,
        views,
        momentum,
        ageMin,
        why:
          priority === 'High'
            ? `High-Priority Watchlist (${handle}) · ${likes.toLocaleString()} likes, ${views.toLocaleString()} views (${momentum.toLocaleString()} views/min).`
            : `Live AI / Viral Search · ${likes.toLocaleString()} likes, ${views.toLocaleString()} views (${momentum.toLocaleString()} views/min).`,
        aiSuggestions: buildSuggestions(categories, handle),
        authorFollowers: user.public_metrics?.followers_count ?? null,
        postedAt: createdAt.toISOString(),
        quotes,
        bookmarks,
        // Raw content signals for the learning engine
        fullText,
        mediaTypes: tweet._mediaTypes || [],
        isLongPost: Boolean(tweet.note_tweet),
        urls: (tweet.entities?.urls || []).map((u) => u.expanded_url || u.url || '').filter(Boolean),
        hashtagCount: (tweet.entities?.hashtags || []).length,
        cashtagCount: (tweet.entities?.cashtags || []).length,
        status: 'New',
        ownerId: null,
        eligibleForApi: true,
        replyAccount: '@company_official',
        lockUntil: 0,
      };
    })
    .filter(Boolean);
}

export function getXApiConfigStatus(rootDir = process.cwd()) {
  const env = loadEnvFile(rootDir);
  const hasOAuth2User = Boolean(env.X_OAUTH2_ACCESS_TOKEN);
  const hasOAuth1User = Boolean(
    env.X_API_CONSUMER_KEY &&
      env.X_API_CONSUMER_SECRET &&
      env.X_API_ACCESS_TOKEN &&
      env.X_API_ACCESS_TOKEN_SECRET
  );
  return {
    configured: Boolean(env.X_API_BEARER_TOKEN),
    hasConsumerKey: Boolean(env.X_API_CONSUMER_KEY),
    hasOAuth2Client: Boolean(env.X_OAUTH_CLIENT_ID && env.X_OAUTH_CLIENT_SECRET),
    canPost: hasOAuth2User || hasOAuth1User,
    connectedUsername: env.X_CONNECTED_USERNAME || null,
  };
}

const pendingOAuthStates = new Map();

export function startXOAuth2(rootDir = process.cwd(), originUrl = 'http://localhost:5173') {
  const env = loadEnvFile(rootDir);
  const clientId = env.X_OAUTH_CLIENT_ID;
  if (!clientId) {
    throw new Error('X_OAUTH_CLIENT_ID is not configured in .env');
  }
  const callbackUrl = env.X_OAUTH_CALLBACK_URL || `${originUrl}/api/x/callback`;
  const state = crypto.randomBytes(16).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto
    .createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');

  pendingOAuthStates.set(state, {
    codeVerifier,
    callbackUrl,
    createdAt: Date.now(),
  });

  // Clean stale states older than 15 minutes
  for (const [k, v] of pendingOAuthStates.entries()) {
    if (Date.now() - v.createdAt > 15 * 60 * 1000) {
      pendingOAuthStates.delete(k);
    }
  }

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: callbackUrl,
    scope: 'tweet.read tweet.write users.read offline.access',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });

  return {
    authUrl: `https://x.com/i/oauth2/authorize?${params.toString()}`,
    state,
    callbackUrl,
  };
}

export async function handleXOAuth2Callback({ code, state, rootDir = process.cwd() }) {
  const entry = pendingOAuthStates.get(state);
  if (!entry) {
    throw new Error('Invalid or expired OAuth state. Please click Authorize with X again.');
  }
  pendingOAuthStates.delete(state);

  const env = loadEnvFile(rootDir);
  const clientId = env.X_OAUTH_CLIENT_ID;
  const clientSecret = env.X_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('X_OAUTH_CLIENT_ID and X_OAUTH_CLIENT_SECRET must be set in .env');
  }

  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const tokenRes = await fetch('https://api.x.com/2/oauth2/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${basicAuth}`,
    },
    body: new URLSearchParams({
      code,
      grant_type: 'authorization_code',
      redirect_uri: entry.callbackUrl,
      code_verifier: entry.codeVerifier,
    }).toString(),
  });

  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(tokenData?.error_description || tokenData?.error || `OAuth2 token exchange failed (${tokenRes.status})`);
  }

  const meRes = await fetch('https://api.x.com/2/users/me', {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  const meData = await meRes.json().catch(() => ({}));
  const username = meData?.data?.username || 'x_user';

  upsertEnvVars(
    {
      X_OAUTH2_ACCESS_TOKEN: tokenData.access_token,
      ...(tokenData.refresh_token ? { X_OAUTH2_REFRESH_TOKEN: tokenData.refresh_token } : {}),
      X_CONNECTED_USERNAME: username,
    },
    rootDir
  );

  return { connected: true, username };
}

async function refreshOAuth2Token(rootDir = process.cwd()) {
  const env = loadEnvFile(rootDir);
  const clientId = env.X_OAUTH_CLIENT_ID;
  const clientSecret = env.X_OAUTH_CLIENT_SECRET;
  const refreshToken = env.X_OAUTH2_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) return null;

  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const res = await fetch('https://api.x.com/2/oauth2/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${basicAuth}`,
    },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) return null;

  upsertEnvVars(
    {
      X_OAUTH2_ACCESS_TOKEN: data.access_token,
      ...(data.refresh_token ? { X_OAUTH2_REFRESH_TOKEN: data.refresh_token } : {}),
    },
    rootDir
  );
  return data.access_token;
}

function percentEncode(str) {
  return encodeURIComponent(String(str)).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function buildOAuth1Header({
  method,
  url,
  queryParams = {},
  consumerKey,
  consumerSecret,
  accessToken,
  accessTokenSecret,
}) {
  const oauthParams = {
    oauth_consumer_key: consumerKey,
    oauth_nonce: crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_token: accessToken,
    oauth_version: '1.0',
  };

  const allParams = { ...queryParams, ...oauthParams };
  const paramString = Object.keys(allParams)
    .sort()
    .map((k) => `${percentEncode(k)}=${percentEncode(allParams[k])}`)
    .join('&');

  const baseString = [
    method.toUpperCase(),
    percentEncode(url),
    percentEncode(paramString),
  ].join('&');

  const signingKey = `${percentEncode(consumerSecret)}&${percentEncode(accessTokenSecret)}`;
  const signature = crypto
    .createHmac('sha1', signingKey)
    .update(baseString)
    .digest('base64');

  const headerParams = { ...oauthParams, oauth_signature: signature };
  return (
    'OAuth ' +
    Object.keys(headerParams)
      .sort()
      .map((k) => `${percentEncode(k)}="${percentEncode(headerParams[k])}"`)
      .join(', ')
  );
}

function upsertEnvVars(updates, rootDir = process.cwd()) {
  const envPath = path.join(rootDir, '.env');
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const lines = existing ? existing.split(/\r?\n/) : [];
  const seen = new Set();

  const updatedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) return line;
    const key = trimmed.slice(0, eqIdx).trim();
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      seen.add(key);
      return `${key}=${updates[key]}`;
    }
    return line;
  });

  for (const [k, v] of Object.entries(updates)) {
    if (!seen.has(k)) {
      updatedLines.push(`${k}=${v}`);
    }
    process.env[k] = v;
  }

  fs.writeFileSync(envPath, updatedLines.filter((l, i, arr) => i < arr.length - 1 || l !== '').join('\n') + '\n', 'utf8');
}

export async function verifyAndSaveXUserTokens({
  accessToken,
  accessTokenSecret,
  rootDir = process.cwd(),
}) {
  const env = loadEnvFile(rootDir);
  const consumerKey = env.X_API_CONSUMER_KEY;
  const consumerSecret = env.X_API_CONSUMER_SECRET;

  if (!consumerKey || !consumerSecret) {
    throw new Error('X_API_CONSUMER_KEY and X_API_CONSUMER_SECRET must be set in .env');
  }
  if (!accessToken?.trim() || !accessTokenSecret?.trim()) {
    throw new Error('Both Access Token and Access Token Secret are required.');
  }

  const meUrl = 'https://api.x.com/2/users/me';
  const authHeader = buildOAuth1Header({
    method: 'GET',
    url: meUrl,
    consumerKey,
    consumerSecret,
    accessToken: accessToken.trim(),
    accessTokenSecret: accessTokenSecret.trim(),
  });

  const res = await fetch(meUrl, {
    headers: { Authorization: authHeader },
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload?.data?.username) {
    const detail = payload?.detail || payload?.title || payload?.errors?.[0]?.message || `X auth failed (${res.status})`;
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }

  const username = payload.data.username;
  upsertEnvVars(
    {
      X_API_ACCESS_TOKEN: accessToken.trim(),
      X_API_ACCESS_TOKEN_SECRET: accessTokenSecret.trim(),
      X_CONNECTED_USERNAME: username,
    },
    rootDir
  );

  return {
    connected: true,
    username,
    name: payload.data.name || username,
    id: payload.data.id,
  };
}

export function buildXIntentUrl({ text, inReplyToTweetId }) {
  const params = new URLSearchParams();
  if (inReplyToTweetId && /^\d+$/.test(String(inReplyToTweetId))) {
    params.set('in_reply_to', String(inReplyToTweetId));
  }
  if (text) {
    params.set('text', String(text).trim());
  }
  return `https://x.com/intent/tweet?${params.toString()}`;
}

export async function postTweetReply({
  text,
  inReplyToTweetId,
  mode = 'reply',
  rootDir = process.cwd(),
}) {
  const env = loadEnvFile(rootDir);
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    const err = new Error('Tweet text cannot be empty.');
    err.status = 400;
    throw err;
  }

  const tweetsUrl = 'https://api.x.com/2/tweets';
  const bodyPayload = { text: cleanText };
  if (mode !== 'standalone' && inReplyToTweetId && /^\d+$/.test(String(inReplyToTweetId))) {
    bodyPayload.reply = { in_reply_to_tweet_id: String(inReplyToTweetId) };
  }

  // Prefer OAuth 2.0 User Context if connected, else fall back to OAuth 1.0a
  let res;
  if (env.X_OAUTH2_ACCESS_TOKEN) {
    res = await fetch(tweetsUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.X_OAUTH2_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyPayload),
    });
    if (res.status === 401) {
      const refreshed = await refreshOAuth2Token(rootDir);
      if (refreshed) {
        res = await fetch(tweetsUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${refreshed}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(bodyPayload),
        });
      }
    }
  } else if (
    env.X_API_CONSUMER_KEY &&
    env.X_API_CONSUMER_SECRET &&
    env.X_API_ACCESS_TOKEN &&
    env.X_API_ACCESS_TOKEN_SECRET
  ) {
    const authHeader = buildOAuth1Header({
      method: 'POST',
      url: tweetsUrl,
      consumerKey: env.X_API_CONSUMER_KEY,
      consumerSecret: env.X_API_CONSUMER_SECRET,
      accessToken: env.X_API_ACCESS_TOKEN,
      accessTokenSecret: env.X_API_ACCESS_TOKEN_SECRET,
    });
    res = await fetch(tweetsUrl, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyPayload),
    });
  } else {
    const err = new Error(
      'X account is not connected for posting yet. Click "Authorize with X" in Accounts & Team.'
    );
    err.status = 401;
    throw err;
  }

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload?.data?.id) {
    const detail =
      payload?.detail ||
      payload?.title ||
      payload?.errors?.[0]?.message ||
      `X API post failed (${res.status})`;
    const err = new Error(detail);
    err.status = res.status;
    if (/only reply to or quote posts where you are mentioned/i.test(detail)) {
      err.code = 'X_MENTION_REQUIRED';
      err.intentUrl = buildXIntentUrl({ text: cleanText, inReplyToTweetId });
    }
    throw err;
  }

  const newTweetId = payload.data.id;
  const username = env.X_CONNECTED_USERNAME || 'i/web';
  return {
    tweetId: newTweetId,
    text: payload.data.text || cleanText,
    username,
    tweetUrl: `https://x.com/${username}/status/${newTweetId}`,
  };
}

export async function verifyReplyPosted({
  inReplyToTweetId,
  expectedText = '',
  username,
  rootDir = process.cwd(),
}) {
  const env = loadEnvFile(rootDir);
  const handle = (username || env.X_CONNECTED_USERNAME || '').replace(/^@/, '').trim();
  const token = env.X_API_BEARER_TOKEN || env.X_OAUTH2_ACCESS_TOKEN;

  if (!token) {
    const err = new Error('X API token is not configured in .env');
    err.status = 401;
    throw err;
  }
  if (!handle) {
    const err = new Error(
      'Connected X username is unknown. Authorize with X in Accounts & Team first.'
    );
    err.status = 400;
    throw err;
  }

  const query = `from:${handle} is:reply`;
  const params = new URLSearchParams({
    query,
    max_results: '20',
    'tweet.fields': 'referenced_tweets,conversation_id,created_at,text',
  });

  const res = await fetch(
    `https://api.x.com/2/tweets/search/recent?${params.toString()}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = payload?.detail || payload?.title || `X verification failed (${res.status})`;
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }

  const tweets = Array.isArray(payload.data) ? payload.data : [];
  const normExpected = String(expectedText || '').trim().toLowerCase().slice(0, 40);

  const match = tweets.find((t) => {
    const refs = Array.isArray(t.referenced_tweets) ? t.referenced_tweets : [];
    const repliedToTarget =
      inReplyToTweetId &&
      refs.some((r) => r.type === 'replied_to' && String(r.id) === String(inReplyToTweetId));
    if (repliedToTarget) return true;
    if (inReplyToTweetId && String(t.conversation_id) === String(inReplyToTweetId)) return true;
    if (normExpected && String(t.text || '').toLowerCase().includes(normExpected)) return true;
    return false;
  });

  if (!match) {
    return {
      verified: false,
      username: handle,
      readCount: tweets.length,
      reason: `No reply found on @${handle} for this post yet.`,
    };
  }

  return {
    verified: true,
    username: handle,
    readCount: tweets.length,
    tweetId: match.id,
    tweetUrl: `https://x.com/${handle}/status/${match.id}`,
    text: match.text,
  };
}

export async function verifyRepliesBatch({
  items = [],
  username,
  // Cost control: only read our replies newer than the last check (sinceId) or
  // posted after the oldest pending hand-off (startTime).
  sinceId,
  startTime,
  rootDir = process.cwd(),
}) {
  const env = loadEnvFile(rootDir);
  const handle = (username || env.X_CONNECTED_USERNAME || '').replace(/^@/, '').trim();
  const token = env.X_API_BEARER_TOKEN || env.X_OAUTH2_ACCESS_TOKEN;

  if (!token || !handle || !Array.isArray(items) || items.length === 0) {
    return { username: handle || null, results: [] };
  }

  const params = new URLSearchParams({
    query: `from:${handle} is:reply`,
    max_results: '30',
    'tweet.fields': 'referenced_tweets,conversation_id,created_at,text',
  });
  if (sinceId && /^\d+$/.test(String(sinceId))) {
    params.set('since_id', String(sinceId));
  } else if (startTime) {
    const t = new Date(startTime);
    // X rejects start_time older than 7 days or less than 10s ago.
    const minT = Date.now() - 7 * 86_400_000 + 60_000;
    if (!Number.isNaN(t.getTime())) params.set('start_time', new Date(Math.max(t.getTime(), minT)).toISOString());
  }

  const res = await fetch(
    `https://api.x.com/2/tweets/search/recent?${params.toString()}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = payload?.detail || payload?.title || `X verification failed (${res.status})`;
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }

  const tweets = Array.isArray(payload.data) ? payload.data : [];

  const results = items.map((item) => {
    const normExpected = String(item.expectedText || '').trim().toLowerCase().slice(0, 40);
    const match = tweets.find((t) => {
      const refs = Array.isArray(t.referenced_tweets) ? t.referenced_tweets : [];
      const repliedToTarget =
        item.inReplyToTweetId &&
        refs.some((r) => r.type === 'replied_to' && String(r.id) === String(item.inReplyToTweetId));
      if (repliedToTarget) return true;
      if (item.inReplyToTweetId && String(t.conversation_id) === String(item.inReplyToTweetId)) return true;
      if (normExpected && String(t.text || '').toLowerCase().includes(normExpected)) return true;
      return false;
    });

    if (!match) {
      return { id: item.id, verified: false };
    }
    return {
      id: item.id,
      verified: true,
      tweetId: match.id,
      tweetUrl: `https://x.com/${handle}/status/${match.id}`,
      text: match.text,
    };
  });

  return {
    username: handle,
    results,
    readCount: tweets.length,
    newestId: payload.meta?.newest_id || null,
  };
}

export const REGION_WOEIDS = {
  US: { woeid: 23424977, label: 'United States' },
  IN: { woeid: 23424848, label: 'India' },
  GB: { woeid: 23424975, label: 'United Kingdom' },
  GLOBAL: { woeid: 1, label: 'Worldwide' },
};

export async function fetchRegionalTrends({
  region = 'US',
  trendQuery = '',
  maxResults = 15,
  existingUrls = [],
  rootDir = process.cwd(),
} = {}) {
  const env = loadEnvFile(rootDir);
  const bearerToken = env.X_API_BEARER_TOKEN;
  if (!bearerToken) {
    throw new Error('X_API_BEARER_TOKEN is not configured in .env');
  }

  const regionInfo = REGION_WOEIDS[region] || REGION_WOEIDS.US;
  const trendsRes = await fetch(
    `https://api.x.com/2/trends/by/woeid/${regionInfo.woeid}`,
    { headers: { Authorization: `Bearer ${bearerToken}` } }
  );
  const trendsPayload = await trendsRes.json().catch(() => ({}));
  if (!trendsRes.ok) {
    const detail =
      trendsPayload?.detail || trendsPayload?.title || `X Trends error (${trendsRes.status})`;
    const err = new Error(detail);
    err.status = trendsRes.status;
    throw err;
  }

  const trends = (Array.isArray(trendsPayload.data) ? trendsPayload.data : []).map((t, i) => ({
    rank: i + 1,
    name: t.trend_name,
    tweetCount: t.tweet_count ?? null,
  }));

  // Build a search query for either the clicked trend or the top 3 trends in that region
  const topTerms = trendQuery.trim()
    ? [trendQuery.trim()]
    : trends
        .slice(0, 3)
        .map((t) => t.name)
        .filter(Boolean);

  let posts = [];
  let readCount = 0;
  let queryUsed = '';

  if (topTerms.length > 0) {
    const quoted = topTerms.map((term) =>
      term.startsWith('#') || term.startsWith('$') ? term : `"${term.replace(/"/g, '')}"`
    );
    queryUsed = `(${quoted.join(' OR ')}) -is:retweet -is:reply lang:en`;
    const searchRes = await runXSearch({
      bearerToken,
      searchQuery: queryUsed,
      maxResults: Math.min(25, Number(maxResults) || 15),
      sortOrder: 'relevancy',
    });
    readCount = searchRes.tweets.length;
    const existingSet = new Set(existingUrls.map((u) => u.toLowerCase()));
    const now = Date.now();
    posts = mapTweets({
      tweets: searchRes.tweets,
      users: searchRes.users,
      source: 'Keyword Search',
      priority: 'Normal',
      topic: 'AI & data',
      existingSet,
      now,
    }).map((p) => ({
      ...p,
      region,
      trendTopic: trendQuery.trim() || topTerms[0],
      why: `${regionInfo.label} Trending (${trendQuery.trim() || topTerms.join(', ')}) · ${p.likes.toLocaleString()} likes, ${p.views.toLocaleString()} views.`,
    }));
    posts.sort((a, b) => engagementRank(b) - engagementRank(a));
  }

  return {
    region,
    regionLabel: regionInfo.label,
    trends,
    posts,
    meta: {
      fetchedCount: readCount,
      readCostUsd: Number((readCount * 0.005).toFixed(3)),
      queryUsed,
      fetchedAt: new Date().toISOString(),
    },
  };
}

export async function fetchXApiUsage({ days = 30, rootDir = process.cwd() } = {}) {
  const env = loadEnvFile(rootDir);
  const bearerToken = env.X_API_BEARER_TOKEN;
  if (!bearerToken) {
    throw new Error('X_API_BEARER_TOKEN is not configured in .env');
  }

  const clampedDays = Math.max(1, Math.min(90, Number(days) || 30));
  const res = await fetch(
    `https://api.x.com/2/usage/tweets?days=${clampedDays}&usage.fields=daily_project_usage,daily_client_app_usage`,
    { headers: { Authorization: `Bearer ${bearerToken}` } }
  );
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload?.data) {
    const detail = payload?.detail || payload?.title || `X Usage API error (${res.status})`;
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }

  const d = payload.data;
  const projectUsage = Number(d.project_usage || 0);
  const projectCap = Number(d.project_cap || 0);
  const capResetDay = Number(d.cap_reset_day || 1);
  const rawDaily = Array.isArray(d.daily_project_usage?.usage)
    ? d.daily_project_usage.usage
    : [];

  const dailyUsage = rawDaily
    .map((item) => {
      const reads = Number(item.usage || 0);
      const dt = new Date(item.date);
      const label = Number.isNaN(dt.getTime())
        ? String(item.date).slice(0, 10)
        : dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
      return {
        date: item.date,
        label,
        reads,
        estimatedCostUsd: Number((reads * 0.005).toFixed(3)),
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  return {
    projectId: d.project_id || null,
    projectUsage,
    projectCap,
    capResetDay,
    estimatedSpendUsd: Number((projectUsage * 0.005).toFixed(2)),
    dailyUsage,
    fetchedAt: new Date().toISOString(),
  };
}

export async function fetchViralPosts({
  topic = 'All',
  query = '',
  maxResults = 15,
  existingUrls = [],
  watchlistHandles = DEFAULT_WATCHLIST_HANDLES,
  includeWatchlist = true,
  // Budget-aware limits: 0 skips that part of the fetch entirely.
  watchlistMax,
  keywordMax,
  watchlistSinceId,
  rootDir = process.cwd(),
} = {}) {
  const env = loadEnvFile(rootDir);
  const bearerToken = env.X_API_BEARER_TOKEN;
  if (!bearerToken) {
    throw new Error('X_API_BEARER_TOKEN is not configured in .env');
  }

  const now = Date.now();
  const existingSet = new Set(existingUrls.map((u) => u.toLowerCase()));
  let totalReadCount = 0;
  let watchlistReadCount = 0;
  let keywordReadCount = 0;
  let watchlistNewestId = null;
  const allPosts = [];
  const queriesUsed = [];
  const wlLimit = watchlistMax === undefined ? Math.min(20, Number(maxResults) || 15) : Number(watchlistMax) || 0;
  const kwLimit = keywordMax === undefined ? Number(maxResults) || 15 : Number(keywordMax) || 0;

  // 1. High-Priority Watchlist Influencers (Elon, VeniceAI, cz_binance, genspark_ai, VitalikButerin, etc.)
  const cleanHandles = (watchlistHandles || [])
    .map((h) => h.replace(/^@/, '').trim())
    .filter(Boolean)
    .slice(0, 12);

  if (includeWatchlist && cleanHandles.length > 0 && wlLimit >= 10) {
    const fromClauses = cleanHandles.map((h) => `from:${h}`).join(' OR ');
    const watchlistQuery = `(${fromClauses}) -is:retweet -is:reply`;
    queriesUsed.push(watchlistQuery);

    let wlRes;
    try {
      wlRes = await runXSearch({
        bearerToken,
        searchQuery: watchlistQuery,
        maxResults: wlLimit,
        sortOrder: 'recency',
        sinceId: watchlistSinceId,
      });
    } catch (err) {
      // An old since_id (beyond the 7-day search window) is rejected; retry without it.
      if (watchlistSinceId && err?.status === 400) {
        wlRes = await runXSearch({ bearerToken, searchQuery: watchlistQuery, maxResults: wlLimit, sortOrder: 'recency' });
      } else {
        throw err;
      }
    }
    watchlistNewestId = wlRes.newestId;
    watchlistReadCount = wlRes.tweets.length;
    totalReadCount += wlRes.tweets.length;
    const wlMapped = mapTweets({
      tweets: wlRes.tweets,
      users: wlRes.users,
      source: 'Watchlist',
      priority: 'High',
      topic,
      existingSet,
      now,
    });
    allPosts.push(...wlMapped);
  }

  // 2. AI & Viral Keyword Search (tagged with "uncensored ai" or custom query)
  const trimmedQ = query.trim();
  const hasOperators = /\b(OR|AND)\b|from:|"|\(/.test(trimmedQ);
  const searchQuery = trimmedQ
    ? `${hasOperators ? trimmedQ : `("${trimmedQ}" OR (${trimmedQ}))`} -is:retweet -is:reply lang:en`
    : TOPIC_QUERIES[topic] || TOPIC_QUERIES.All;
  const kwRes =
    kwLimit >= 10
      ? await runXSearch({ bearerToken, searchQuery, maxResults: kwLimit, sortOrder: 'relevancy' })
      : { tweets: [], users: [] };
  if (kwLimit >= 10) queriesUsed.push(searchQuery);
  keywordReadCount = kwRes.tweets.length;
  totalReadCount += kwRes.tweets.length;
  const kwMapped = mapTweets({
    tweets: kwRes.tweets,
    users: kwRes.users,
    source: 'Keyword Search',
    priority: 'Normal',
    topic,
    existingSet,
    now,
  });
  allPosts.push(...kwMapped);

  // Sort: High-Priority Watchlist first, then engagement descending
  allPosts.sort((a, b) => {
    const aPri = a.priority === 'High' || a.source === 'Watchlist' ? 1 : 0;
    const bPri = b.priority === 'High' || b.source === 'Watchlist' ? 1 : 0;
    if (aPri !== bPri) return bPri - aPri;
    return engagementRank(b) - engagementRank(a);
  });

  return {
    posts: allPosts,
    meta: {
      fetchedCount: totalReadCount,
      watchlistReadCount,
      keywordReadCount,
      watchlistNewestId,
      skippedWatchlist: includeWatchlist && cleanHandles.length > 0 && wlLimit < 10,
      skippedKeyword: kwLimit < 10,
      addedCount: allPosts.length,
      watchlistCount: allPosts.filter((p) => p.source === 'Watchlist').length,
      keywordCount: allPosts.filter((p) => p.source === 'Keyword Search').length,
      readCostUsd: Number((totalReadCount * 0.005).toFixed(3)),
      queryUsed: queriesUsed.join(' | '),
      fetchedAt: new Date(now).toISOString(),
    },
  };
}
