// Reply suggestions written by Claude, per post, in the team's brand voice.
//
// Cost control: suggestions are written automatically only for posts the team is
// likely to reply to (likely viral, or from a starred account) and on demand from
// the post drawer, with a daily cap. Each post is written for once unless someone
// asks for new ones.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { getDb, getState, nowIso, parseJson, setState, utcDay } from '../db.mjs';
import { getSettings } from '../settings.mjs';
import { loadEnvFile } from '../../xApi.mjs';
import { keywordHits } from '../news/text.mjs';

export const REPLY_MODEL = 'claude-opus-5-5';

const STYLES = ['Insight', 'Question', 'Contrarian', 'Data point', 'Witty'];

const SCHEMA = {
  type: 'object',
  properties: {
    suggestions: {
      type: 'array',
      description: 'Exactly three different replies.',
      items: {
        type: 'object',
        properties: {
          style: { type: 'string', enum: STYLES },
          text: { type: 'string', description: 'The reply, 280 characters or fewer, ready to post.' },
        },
        required: ['style', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['suggestions'],
  additionalProperties: false,
};

// Stable instructions first (cacheable); everything that changes per post goes in the user turn.
const SYSTEM_RULES = `You write replies to posts on X for a company's official account. The goal is to be one of the first, most useful replies under a post that is taking off, so people who read the thread notice the account.

Write three replies, each a different style:
- Insight: add one specific, non-obvious point the post did not make.
- Question: ask one sharp question the author would want to answer.
- One of Contrarian, Data point or Witty, whichever fits the post best.

Rules:
- 280 characters or fewer each. Most good replies are 120–220 characters.
- Sound like a knowledgeable person, not a brand. No hashtags, no emojis unless the post uses them, no links, no "Great post!", no calls to action, never mention the company or its products unless the post is about them.
- Be accurate. If the post makes a claim you cannot judge, engage with the reasoning instead of agreeing or disagreeing with the fact.
- Never insult the author, never take sides on partisan politics, never give financial advice.
- Match the language of the post.`;

let clientCache = { key: null, client: null };

function getClient(rootDir) {
  const env = loadEnvFile(rootDir);
  const key = env.ANTHROPIC_API_KEY || null;
  if (clientCache.client && clientCache.key === key) return clientCache.client;
  // With no key in .env, the SDK falls back to ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile.
  const client = key ? new Anthropic({ apiKey: key, maxRetries: 2, timeout: 60_000 }) : new Anthropic({ maxRetries: 2, timeout: 60_000 });
  clientCache = { key, client };
  return client;
}

/** True when a key is in .env / the environment, or `ant auth login` has stored a profile. */
export function aiConfigured(rootDir = process.cwd()) {
  const env = loadEnvFile(rootDir);
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_PROFILE) return true;
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return fs.existsSync(path.join(configHome, 'anthropic'));
}

/** Generations used today (UTC) and the cap. */
export function aiUsageToday(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const usage = getState(db, `ai:usage:${utcDay()}`, { generations: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 });
  return { ...usage, limit: getSettings(rootDir).aiDailyLimit };
}

function recordUsage(db, u) {
  const key = `ai:usage:${utcDay()}`;
  const cur = getState(db, key, { generations: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 });
  setState(db, key, {
    generations: cur.generations + 1,
    inputTokens: cur.inputTokens + (u?.input_tokens || 0),
    outputTokens: cur.outputTokens + (u?.output_tokens || 0),
    cacheReadTokens: cur.cacheReadTokens + (u?.cache_read_input_tokens || 0),
  });
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** What Claude is told about one post. */
function postBrief(db, post) {
  const lines = [
    `Author: ${post.author_name} (${post.author_handle})${post.author_followers ? `, ${post.author_followers.toLocaleString()} followers` : ''}`,
    `Posted: ${post.posted_at}`,
    `Engagement so far: ${post.likes} likes, ${post.reposts} reposts, ${post.replies} replies, ${post.views} views`,
    `Topics: ${parseJson(post.categories, []).join(', ') || 'unknown'}`,
  ];
  // Outside news this post is about, if any (helps the replies be specific and timely).
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const stories = db
    .prepare('SELECT title, keywords FROM news_stories WHERE heat >= 1 AND last_seen_at >= ? AND dismissed = 0 ORDER BY heat DESC LIMIT 40')
    .all(since);
  const related = stories.filter((s) => keywordHits(post.text, parseJson(s.keywords, []).slice(0, 6)) >= 2).slice(0, 2);
  if (related.length) lines.push(`Related news right now: ${related.map((s) => s.title).join(' | ')}`);

  // Replies the team actually posted recently, as style examples.
  const examples = db
    .prepare(`SELECT draft_text FROM posts WHERE status = 'Replied' AND draft_text IS NOT NULL ORDER BY done_at DESC LIMIT 5`)
    .all()
    .map((r) => r.draft_text);
  const exampleBlock = examples.length
    ? `\n\nReplies our team posted recently (match this voice, do not copy them):\n${examples.map((e) => `- ${e}`).join('\n')}`
    : '';

  return `<post>\n${post.text}\n</post>\n\n${lines.join('\n')}${exampleBlock}\n\nWrite the three replies.`;
}

/**
 * Write (or rewrite) the three suggestions for one post. Returns the stored suggestions.
 * reason: 'auto' (worker) or 'manual' (someone clicked Generate).
 */
export async function generateSuggestions(postId, { reason = 'manual', rootDir = process.cwd() } = {}) {
  const db = getDb(rootDir);
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(Number(postId));
  if (!post) throw httpError(404, 'Post not found.');
  if (!aiConfigured(rootDir)) {
    throw httpError(400, 'Claude is not set up yet. Add ANTHROPIC_API_KEY to .env (or run `ant auth login` on the server).');
  }
  const settings = getSettings(rootDir);
  const usage = aiUsageToday(rootDir);
  if (usage.generations >= settings.aiDailyLimit) {
    throw httpError(429, `Daily limit of ${settings.aiDailyLimit} AI suggestion runs reached. An Admin can raise it in Settings.`);
  }

  db.prepare(`UPDATE posts SET ai_status = 'working', ai_error = NULL WHERE id = ?`).run(post.id);
  try {
    const client = getClient(rootDir);
    const response = await client.beta.messages.create({
      model: REPLY_MODEL,
      max_tokens: 4000,
      // If this model declines, the API re-runs the request on a fallback model it picks.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      // Short creative task: low effort keeps it fast and cheap.
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      system: [
        { type: 'text', text: SYSTEM_RULES },
        // Brand voice changes rarely, so it sits in the cached prefix too.
        { type: 'text', text: `Brand voice:\n${settings.brandVoice}`, cache_control: { type: 'ephemeral' } },
      ],
      messages: [{ role: 'user', content: postBrief(db, post) }],
    });
    recordUsage(db, response.usage);

    if (response.stop_reason === 'refusal') {
      throw httpError(422, 'Claude declined to write replies for this post.');
    }
    if (response.stop_reason === 'max_tokens') {
      throw httpError(502, 'The reply suggestions were cut off; try again.');
    }
    const textBlock = response.content.find((b) => b.type === 'text');
    let parsed;
    try {
      parsed = JSON.parse(textBlock?.text || '');
    } catch {
      throw httpError(502, 'Claude returned an unreadable answer; try again.');
    }
    const suggestions = (parsed?.suggestions || [])
      .map((s) => ({ style: STYLES.includes(s?.style) ? s.style : 'Insight', text: String(s?.text || '').trim() }))
      .filter((s) => s.text.length > 0)
      .map((s) => ({ ...s, text: s.text.length > 280 ? `${s.text.slice(0, 277).trimEnd()}…` : s.text }))
      .slice(0, 3);
    if (suggestions.length === 0) throw httpError(502, 'Claude returned no suggestions; try again.');

    db.prepare(
      `UPDATE posts SET ai_suggestions = ?, ai_styles = ?, ai_generated_at = ?, ai_model = ?, ai_status = 'ready', ai_error = NULL
       WHERE id = ?`
    ).run(
      JSON.stringify(suggestions.map((s) => s.text)),
      JSON.stringify(suggestions.map((s) => s.style)),
      nowIso(),
      response.model || REPLY_MODEL,
      post.id
    );
    return { suggestions, model: response.model, reason };
  } catch (err) {
    let message = err?.message || 'AI suggestion failed';
    let status = typeof err?.status === 'number' ? err.status : 502;
    if (err instanceof Anthropic.AuthenticationError) {
      message = 'The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in .env.';
      status = 400;
    } else if (err instanceof Anthropic.RateLimitError) {
      message = 'Anthropic rate limit reached; try again in a minute.';
      status = 429;
    } else if (err instanceof Anthropic.APIConnectionError) {
      message = 'Could not reach the Anthropic API.';
      status = 502;
    }
    db.prepare(`UPDATE posts SET ai_status = 'error', ai_error = ? WHERE id = ?`).run(message.slice(0, 300), post.id);
    throw httpError(status, message);
  }
}

/**
 * Worker job: write suggestions for posts the team is likely to reply to, before
 * anyone opens them. Likely-viral or starred, under 3 hours old, not yet replied.
 */
export async function autoDraftSuggestions({ limit = 4 } = {}, rootDir = process.cwd()) {
  if (!aiConfigured(rootDir)) return undefined;
  const settings = getSettings(rootDir);
  if (!settings.aiAutoDraft) return undefined;
  const db = getDb(rootDir);
  const since = new Date(Date.now() - 3 * 3_600_000).toISOString();
  const rows = db
    .prepare(
      `SELECT p.id FROM posts p LEFT JOIN watch_accounts a ON a.id = p.account_id
       WHERE p.ai_generated_at IS NULL AND COALESCE(p.ai_status, '') NOT IN ('working', 'error')
         AND p.status != 'Replied' AND p.posted_at >= ?
         AND (p.viral_score >= ? OR a.starred = 1)
       ORDER BY COALESCE(a.starred, 0) DESC, p.viral_score DESC LIMIT ?`
    )
    .all(since, settings.viralThreshold, limit);
  let done = 0;
  for (const r of rows) {
    if (aiUsageToday(rootDir).generations >= settings.aiDailyLimit) break;
    try {
      await generateSuggestions(r.id, { reason: 'auto', rootDir });
      done += 1;
    } catch {
      // stored on the post as ai_error; the drawer shows it and offers a retry
    }
  }
  return done ? `wrote reply suggestions for ${done} post(s)` : undefined;
}
