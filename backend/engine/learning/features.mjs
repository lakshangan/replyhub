// Turning a post into numbers the engine can learn from.
//
// The same function builds features for training (from old snapshots) and for
// live scoring (from the newest snapshot), so what the model learns is exactly
// what it sees when it predicts.

import { keywordHits } from '../news/text.mjs';

// ---------------------------------------------------------------- content

export const HOOKS = [
  'Breaking / launch',
  'I built...',
  'Question',
  'Number / stat',
  'Contrarian',
  'Prediction',
  'Humor / meme',
  'Statement',
];

export const FORMATS = ['Video/GIF', 'Image', 'Multi-image', 'Quote tweet', 'Long post', 'Text only'];

/** Same rules as src/data.py, so reports and the engine agree. */
export function hookType(text) {
  const first = String(text || '').split('\n')[0].trim().toLowerCase();
  if (/^(breaking|just in|🚨|new:|announcing|introducing|today we|we('| a)re (launching|releasing))/u.test(first)) return 'Breaking / launch';
  if (/^i (built|made|shipped|launched|created)|^we (built|made|shipped)/.test(first)) return 'I built...';
  if (first.endsWith('?') || /^(why|how|what|who|is |are |can |should )/.test(first)) return 'Question';
  if (/\d/.test(first) && /(%|\$|x\b|\d{2,}|k\b|m\b|b\b)/.test(first)) return 'Number / stat';
  if (/(unpopular opinion|hot take|nobody is talking|everyone is wrong|overrated|is dead|is over|stop )/.test(first)) return 'Contrarian';
  if (/(will |by 20\d\d|prediction|in \d+ (months|years))/.test(first)) return 'Prediction';
  if (/(lol|lmao|😂|💀|😭)/u.test(first)) return 'Humor / meme';
  return 'Statement';
}

export function postFormat({ mediaTypes = [], urls = [], isLongPost = false }) {
  if (mediaTypes.includes('video') || mediaTypes.includes('animated_gif')) return 'Video/GIF';
  if (mediaTypes.includes('photo')) return mediaTypes.length > 1 ? 'Multi-image' : 'Image';
  if (urls.some((u) => /(x|twitter)\.com\/.*\/status/.test(u))) return 'Quote tweet';
  if (isLongPost) return 'Long post';
  return 'Text only';
}

export function followerTier(f) {
  if (f === null || f === undefined) return 'Unknown';
  if (f >= 1_000_000) return '1M+';
  if (f >= 100_000) return '100K-1M';
  if (f >= 10_000) return '10K-100K';
  if (f >= 1_000) return '1K-10K';
  return '<1K';
}

export function hourBucket(hourUtc) {
  if (hourUtc < 6) return '00-06 UTC';
  if (hourUtc < 12) return '06-12 UTC';
  if (hourUtc < 18) return '12-18 UTC';
  return '18-24 UTC';
}

/** Content facts we store once per post. */
export function contentFeatures(m) {
  const text = m.fullText || m.text || '';
  const urls = m.urls || [];
  return {
    format: postFormat(m),
    hook: hookType(text),
    textLen: text.length,
    hasLink: urls.some((u) => !/(x|twitter)\.com/.test(u)) ? 1 : 0,
    hashtags: m.hashtagCount || 0,
    cashtags: m.cashtagCount || 0,
  };
}

// ---------------------------------------------------------------- engagement

/**
 * One engagement number per post, using X's published ranking weights
 * (like 0.5, repost 1, reply/quote 5; bookmark 2 is our assumption).
 * Replies and quotes count most because conversation is what X amplifies.
 */
export function engagement({ likes = 0, reposts = 0, replies = 0, quotes = 0, bookmarks = 0 }) {
  return 0.5 * likes + reposts + 5 * (replies + quotes) + 2 * bookmarks;
}

/**
 * Typical share of a post's 24h engagement reached by a given age (minutes).
 * Starts as a sensible default; the daily job replaces it with the curve it
 * measures from our own snapshots.
 */
export const DEFAULT_GROWTH_CURVE = [
  [5, 0.05],
  [15, 0.13],
  [30, 0.24],
  [60, 0.4],
  [120, 0.58],
  [240, 0.75],
  [480, 0.88],
  [1440, 1],
];

export function expectedShare(ageMin, curve = DEFAULT_GROWTH_CURVE) {
  if (ageMin <= curve[0][0]) return curve[0][1] * (ageMin / curve[0][0]);
  for (let i = 1; i < curve.length; i += 1) {
    const [a1, s1] = curve[i];
    const [a0, s0] = curve[i - 1];
    if (ageMin <= a1) return s0 + ((s1 - s0) * (ageMin - a0)) / (a1 - a0);
  }
  return 1;
}

// ---------------------------------------------------------------- model features

export const FEATURE_NAMES = [
  'velocity', // log engagement per minute
  'views_velocity', // log views per minute
  'vs_author', // engagement now vs what this author usually has at this age
  'vs_followers', // engagement per 1k followers
  'acceleration', // is it speeding up between the last two looks?
  'conversation', // (replies + quotes) / likes
  'repost_ratio', // reposts / likes
  'followers', // log followers
  'age', // log minutes since posted
  'hour_sin',
  'hour_cos',
  'weekend',
  'topic_heat', // how hot this post's topics are today vs the last 7 days
  'news_heat', // the post is about a story that is hot in outside news right now
  'author_hit_rate', // how often this author has gone viral before
  'starred',
  'watchlist',
  'has_link',
  'hashtags',
  'cashtags',
  'len_short',
  'len_long',
  ...HOOKS.map((h) => `hook:${h}`),
  ...FORMATS.map((f) => `format:${f}`),
];

/** Readable names for the "why" list shown in the app. */
export const FEATURE_LABELS = {
  velocity: 'Engagement speed',
  views_velocity: 'View speed',
  vs_author: 'Ahead of this account’s usual pace',
  vs_followers: 'Engagement for its follower count',
  acceleration: 'Speeding up',
  conversation: 'Lots of replies & quotes',
  repost_ratio: 'Being reposted',
  followers: 'Large audience',
  age: 'Age of post',
  hour_sin: 'Time of day',
  hour_cos: 'Time of day',
  weekend: 'Weekend',
  topic_heat: 'Hot topic today',
  news_heat: 'Matches breaking news',
  author_hit_rate: 'Account often goes viral',
  starred: 'Starred account',
  watchlist: 'Watchlist account',
  has_link: 'Has an outside link',
  hashtags: 'Hashtags',
  cashtags: 'Cashtags',
  len_short: 'Short post',
  len_long: 'Long post',
};
for (const h of HOOKS) FEATURE_LABELS[`hook:${h}`] = `Hook: ${h}`;
for (const f of FORMATS) FEATURE_LABELS[`format:${f}`] = `Format: ${f}`;

const log1p = (x) => Math.log1p(Math.max(0, x));

/**
 * Build the feature vector for `post` as it looked in `snap` (and `prevSnap`, if any).
 * ctx: { account, topicHeat: Map<topic, number>, curve }
 */
export function buildFeatures(post, snap, prevSnap, ctx = {}) {
  const ageMin = Math.max(1, Number(snap.age_min) || 1);
  const eng = engagement(snap);
  const followers = Number(post.author_followers) || 0;
  const account = ctx.account || null;

  let vsAuthor = 0;
  if (account?.median_engagement > 0) {
    const expected = account.median_engagement * expectedShare(ageMin, ctx.curve);
    vsAuthor = Math.log((eng + 1) / (expected + 1));
  }

  let acceleration = 0;
  if (prevSnap && snap.age_min - prevSnap.age_min >= 2) {
    const vNow = (eng - engagement(prevSnap)) / (snap.age_min - prevSnap.age_min);
    const vBefore = engagement(prevSnap) / Math.max(1, prevSnap.age_min);
    acceleration = Math.max(-3, Math.min(3, Math.log((vNow + 0.5) / (vBefore + 0.5))));
  }

  const posted = new Date(post.posted_at);
  const hour = posted.getUTCHours() + posted.getUTCMinutes() / 60;
  const day = posted.getUTCDay();

  let topicHeat = 0;
  const cats = Array.isArray(post.categories) ? post.categories : safeJson(post.categories, []);
  if (ctx.topicHeat && cats.length) {
    topicHeat = Math.max(...cats.map((c) => ctx.topicHeat.get(c) ?? 0));
  }

  // Outside news: the hottest story this post is about (2+ of its keywords).
  let newsHeat = 0;
  if (ctx.hotStories && ctx.hotStories.length) {
    for (const st of ctx.hotStories) {
      if (st.heat > newsHeat && keywordHits(post.text, st.keywords) >= 2) newsHeat = st.heat;
    }
  }

  const hitRate = account && account.labeled_posts > 0 ? (account.viral_hits + 0.5) / (account.labeled_posts + 5) : 0.1;

  const x = {
    velocity: log1p(eng / ageMin),
    views_velocity: log1p((Number(snap.views) || 0) / ageMin),
    vs_author: Math.max(-4, Math.min(4, vsAuthor)),
    vs_followers: followers > 0 ? log1p((eng / followers) * 1000) : 0,
    acceleration,
    conversation: Math.min(3, ((Number(snap.replies) || 0) + (Number(snap.quotes) || 0)) / ((Number(snap.likes) || 0) + 5)),
    repost_ratio: Math.min(3, (Number(snap.reposts) || 0) / ((Number(snap.likes) || 0) + 5)),
    followers: log1p(followers),
    age: Math.log(ageMin),
    hour_sin: Math.sin((2 * Math.PI * hour) / 24),
    hour_cos: Math.cos((2 * Math.PI * hour) / 24),
    weekend: day === 0 || day === 6 ? 1 : 0,
    topic_heat: Math.max(-2, Math.min(2, topicHeat)),
    news_heat: Math.log1p(newsHeat),
    author_hit_rate: hitRate,
    starred: account?.starred ? 1 : 0,
    watchlist: account && account.source !== 'discovered' ? 1 : 0,
    has_link: post.has_link ? 1 : 0,
    hashtags: Math.min(5, Number(post.hashtags) || 0),
    cashtags: Number(post.cashtags) > 0 ? 1 : 0,
    len_short: (post.text_len ?? String(post.text || '').length) < 100 ? 1 : 0,
    len_long: (post.text_len ?? String(post.text || '').length) >= 280 ? 1 : 0,
  };
  for (const h of HOOKS) x[`hook:${h}`] = post.hook === h ? 1 : 0;
  for (const f of FORMATS) x[`format:${f}`] = post.format === f ? 1 : 0;
  return FEATURE_NAMES.map((n) => (Number.isFinite(x[n]) ? x[n] : 0));
}

function safeJson(v, fallback) {
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
}
