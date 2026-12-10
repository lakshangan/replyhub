// Client for /api/engine/* — the shared team store on the server.
// These calls never read from X, so they cost nothing.
import {
  AuditEvent,
  EngineBudget,
  EngineSettings,
  EngineWorkerStatus,
  TopicCategory,
  TweetPost,
  Watchlist,
  WatchlistAccount,
} from '../types';

export class EngineError extends Error {
  status: number;
  code?: string;
  intentUrl?: string;
  post?: TweetPost;
  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = typeof data.code === 'string' ? data.code : undefined;
    this.intentUrl = typeof data.intentUrl === 'string' ? data.intentUrl : undefined;
    this.post = (data.post as TweetPost) || undefined;
  }
}

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`/api/engine${path}`, {
    method,
    credentials: 'include',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new EngineError(data?.error || `Request failed (${res.status})`, res.status, data);
  }
  return data as T;
}

export interface EngineSync {
  posts: TweetPost[];
  audit: AuditEvent[];
  budget: EngineBudget;
  settings: EngineSettings;
  worker: EngineWorkerStatus;
  ai: AiStatus;
  serverTime: number;
}

export interface AiStatus {
  /** "cli" = local Claude Code CLI, "api" = Anthropic API key */
  provider: 'cli' | 'api';
  configured: boolean;
  model: string;
  usage: { generations: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number; limit: number };
}

export interface WatchlistsResponse {
  lists: Watchlist[];
  accounts: WatchlistAccount[];
}

export const engine = {
  sync: () => call<EngineSync>('/sync'),

  // ---- posts & workflow ----
  claim: (id: number) => call<{ post: TweetPost }>(`/posts/${id}/claim`, 'POST'),
  release: (id: number) => call<{ post: TweetPost }>(`/posts/${id}/release`, 'POST'),
  submit: (id: number, draftText: string, replyAccount: string) =>
    call<{ post: TweetPost }>(`/posts/${id}/submit`, 'POST', { draftText, replyAccount }),
  reject: (id: number, reason: string) => call<{ post: TweetPost }>(`/posts/${id}/reject`, 'POST', { reason }),
  approve: (id: number, finalText: string) =>
    call<{ post: TweetPost; posted: { tweetUrl: string; username: string } }>(`/posts/${id}/approve`, 'POST', {
      finalText,
    }),
  addPost: (p: { authorName: string; handle: string; tweetUrl: string; text: string; topic: TopicCategory }) =>
    call<{ post: TweetPost }>('/posts', 'POST', p),
  /** Ask Claude for three new reply suggestions for this post. */
  suggest: (id: number) => call<{ post: TweetPost; ai: { usage: AiStatus['usage'] } }>(`/posts/${id}/suggestions`, 'POST'),
  importPosts: (posts: TweetPost[]) => call<{ imported: number; posts: TweetPost[] }>('/posts/import', 'POST', { posts }),

  // ---- watchlists & stars ----
  watchlists: () => call<WatchlistsResponse>('/watchlists'),
  createList: (name: string, description = '') =>
    call<WatchlistsResponse & { id: number }>('/watchlists', 'POST', { name, description }),
  updateList: (id: number, patch: Partial<Pick<Watchlist, 'name' | 'description' | 'enabled'>>) =>
    call<WatchlistsResponse>(`/watchlists/${id}`, 'PATCH', patch),
  deleteList: (id: number) => call<WatchlistsResponse>(`/watchlists/${id}`, 'DELETE'),
  addAccount: (a: { handle: string; name?: string; watchlistId: number | null; starred?: boolean }) =>
    call<WatchlistsResponse & { account: WatchlistAccount }>('/accounts', 'POST', a),
  updateAccount: (
    id: number,
    patch: Partial<Pick<WatchlistAccount, 'starred' | 'enabled' | 'watchlistId' | 'name' | 'notes'>>
  ) => call<WatchlistsResponse & { account: WatchlistAccount }>(`/accounts/${id}`, 'PATCH', patch),
  removeAccount: (id: number) => call<WatchlistsResponse>(`/accounts/${id}`, 'DELETE'),
  importAccounts: (accounts: unknown[]) =>
    call<WatchlistsResponse & { added: number }>('/accounts/import', 'POST', { accounts }),

  // ---- settings ----
  updateSettings: (patch: Partial<EngineSettings>) =>
    call<{ settings: EngineSettings; budget: EngineBudget }>('/settings', 'PATCH', patch),
};

/**
 * Before the engine, posts and the watchlist lived only in each browser.
 * Push whatever this browser still has to the server once, then forget it.
 */
export async function migrateBrowserStorageOnce(): Promise<{ posts: number; accounts: number }> {
  const out = { posts: 0, accounts: 0 };
  try {
    const rawPosts = localStorage.getItem('xreply-local-posts-v1');
    if (rawPosts) {
      const parsed = JSON.parse(rawPosts);
      if (Array.isArray(parsed) && parsed.length > 0) {
        out.posts = (await engine.importPosts(parsed)).imported;
      }
      localStorage.removeItem('xreply-local-posts-v1');
    }
  } catch {
    // keep the key so we can retry next time
  }
  try {
    const rawWl = localStorage.getItem('xreply-local-watchlist-v1');
    if (rawWl) {
      const parsed = JSON.parse(rawWl);
      if (Array.isArray(parsed) && parsed.length > 0) {
        out.accounts = (await engine.importAccounts(parsed)).added;
      }
      localStorage.removeItem('xreply-local-watchlist-v1');
    }
  } catch {
    // keep the key so we can retry next time
  }
  try {
    // Old per-browser read counters are replaced by the server's ledger.
    localStorage.removeItem('xreply-api-reads');
    localStorage.removeItem('xreply-api-spend');
  } catch {
    // ignore
  }
  return out;
}

// ---- learning engine ----

export interface LearningDay {
  day: string;
  postsCollected: number;
  postsLabeled: number;
  viralCount: number;
  modelId: number | null;
  accuracy: {
    n?: number;
    auc?: number | null;
    precisionAtThreshold?: number | null;
    recallAtThreshold?: number | null;
    precisionTop10?: number | null;
    earlyCatchRate?: number | null;
    medianMinutesToAlert?: number | null;
    viralTotal?: number;
  };
  summary: string;
}

export interface PatternRow {
  value: string;
  latest: { n: number; viral: number; rate: number; medianEngagement: number | null };
  previous: { n: number; viral: number; rate: number; medianEngagement: number | null };
  lift: number | null;
  change: number;
}

export interface EngineInsights {
  learningCurve: LearningDay[];
  latest: {
    day: string;
    summary: string;
    patterns: { overallRate?: number; latestCount?: number; previousCount?: number; dimensions?: Record<string, PatternRow[]> };
    accounts: Array<{ handle: string; name: string; starred: boolean; labeledPosts: number; viralHits: number; hitRate: number; medianEngagement: number | null }>;
  } | null;
  model: { id: number | null; kind: string; trainedAt: string | null; samples: number; positives: number; metrics: Record<string, unknown> };
  totals: { posts: number; labelled: number; viral: number; snapshots: number };
  growthCurve: Array<[number, number]>;
  lastRun: { day: string; at: string; ms: number } | null;
  minSamples: number;
  minPositives: number;
}

export const learning = {
  insights: () => call<EngineInsights>('/insights'),
  runNow: () => call<{ summary: string; insights: EngineInsights }>('/learning/run', 'POST'),
};

// ---- outside news ----

export interface NewsStory {
  id: number;
  title: string;
  keywords: string[];
  topics: string[];
  firstSeenAt: string;
  lastSeenAt: string;
  items: Array<{ title: string; url: string | null; publishedAt: string; score: number | null; source: string; official: boolean }>;
  itemCount: number;
  sourceCount: number;
  official: boolean;
  heat: number;
  hot: boolean;
  xPostsLocal: number;
  xCheckedAt: string | null;
  xFound: number | null;
}

export interface NewsSource {
  id: number;
  name: string;
  kind: 'rss' | 'hn' | 'gnews' | 'page';
  url: string;
  linkPrefix: string | null;
  topic: string | null;
  official: boolean;
  weight: number;
  everyMin: number;
  enabled: boolean;
  lastCheckedAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  itemsSeen: number;
}

export const news = {
  list: () => call<{ stories: NewsStory[]; sources: NewsSource[] }>('/news'),
  refresh: () => call<{ stories: NewsStory[]; sources: NewsSource[] }>('/news/refresh', 'POST'),
  addSource: (s: { name?: string; kind: NewsSource['kind']; url: string; linkPrefix?: string; official?: boolean; everyMin?: number; topic?: string }) =>
    call<{ sources: NewsSource[] }>('/news/sources', 'POST', s),
  updateSource: (id: number, patch: Partial<Pick<NewsSource, 'enabled' | 'official' | 'weight' | 'everyMin'>>) =>
    call<{ sources: NewsSource[] }>(`/news/sources/${id}`, 'PATCH', patch),
  removeSource: (id: number) => call<{ sources: NewsSource[] }>(`/news/sources/${id}`, 'DELETE'),
  searchX: (storyId: number) => call<{ stories: NewsStory[] }>(`/news/stories/${storyId}/xcheck`, 'POST'),
  dismiss: (storyId: number) => call<{ stories: NewsStory[] }>(`/news/stories/${storyId}/dismiss`, 'POST'),
};
