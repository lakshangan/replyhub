import { EngineBudget, RegionCode, RegionalTrend, TopicCategory, TweetPost } from '../types';

export interface FetchViralResponse {
  posts: TweetPost[];
  meta: {
    fetchedCount: number;
    addedCount: number;
    watchlistCount?: number;
    keywordCount?: number;
    readCostUsd: number;
    queryUsed: string;
    fetchedAt: string;
    skippedWatchlist?: boolean;
    /** The engine worker is watching accounts, so the app only ran the keyword search. */
    watcherRunning?: boolean;
    skippedKeyword?: boolean;
    budget?: EngineBudget;
  };
}

export interface XAccountStatus {
  configured: boolean;
  hasConsumerKey: boolean;
  hasOAuth2Client?: boolean;
  canPost: boolean;
  connectedUsername: string | null;
}

export interface PostReplyResponse {
  tweetId: string;
  text: string;
  username: string;
  tweetUrl: string;
}

export async function fetchLiveViralPosts(params: {
  topic?: TopicCategory | 'All';
  query?: string;
  maxResults?: number;
  existingUrls?: string[];
  watchlistHandles?: string[];
  includeWatchlist?: boolean;
}): Promise<FetchViralResponse> {
  const res = await fetch('/api/x/viral', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(params),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to fetch X posts (${res.status})`);
  }
  return data as FetchViralResponse;
}

export async function getXAccountStatus(): Promise<XAccountStatus> {
  const res = await fetch('/api/x/health', { credentials: 'include' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || 'Failed to check X account status');
  }
  return data as XAccountStatus;
}

export async function connectXTokens(params: {
  accessToken: string;
  accessTokenSecret: string;
}): Promise<{ connected: boolean; username: string; name: string; id: string }> {
  const res = await fetch('/api/x/connect-tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to connect X account (${res.status})`);
  }
  return data;
}

export async function startXOAuth2Flow(): Promise<{ authUrl: string }> {
  const res = await fetch('/api/x/oauth/start', { credentials: 'include' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.authUrl) {
    throw new Error(data?.error || 'Failed to start X OAuth2 flow');
  }
  return data;
}

export class XApiError extends Error {
  code?: string;
  intentUrl?: string;
  constructor(message: string, code?: string, intentUrl?: string) {
    super(message);
    this.code = code;
    this.intentUrl = intentUrl;
  }
}

export async function postReplyToX(params: {
  text: string;
  inReplyToTweetId?: string;
  mode?: 'reply' | 'standalone';
}): Promise<PostReplyResponse> {
  const res = await fetch('/api/x/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new XApiError(
      data?.error || `Failed to post reply to X (${res.status})`,
      data?.code,
      data?.intentUrl
    );
  }
  return data as PostReplyResponse;
}

export interface VerifyReplyResponse {
  verified: boolean;
  username: string;
  tweetId?: string;
  tweetUrl?: string;
  text?: string;
  reason?: string;
}

export async function verifyReplyOnX(params: {
  inReplyToTweetId?: string;
  expectedText?: string;
  username?: string;
}): Promise<VerifyReplyResponse> {
  const res = await fetch('/api/x/verify-reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to verify reply (${res.status})`);
  }
  return data as VerifyReplyResponse;
}

export interface BatchVerifyResponse {
  username: string | null;
  results: Array<{
    id: number;
    verified: boolean;
    tweetId?: string;
    tweetUrl?: string;
    text?: string;
  }>;
  /** Posts the server marked as Replied after finding them on X. */
  posts?: TweetPost[];
}

/** The server checks every pending X hand-off in the shared store. */
export async function verifyRepliesBatchOnX(params: {
  username?: string;
}): Promise<BatchVerifyResponse> {
  const res = await fetch('/api/x/verify-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to batch verify (${res.status})`);
  }
  return data as BatchVerifyResponse;
}

export interface RegionalTrendsResponse {
  region: RegionCode;
  regionLabel: string;
  trends: RegionalTrend[];
  posts: TweetPost[];
  meta: {
    fetchedCount: number;
    readCostUsd: number;
    queryUsed: string;
    fetchedAt: string;
  };
}

export async function fetchRegionalTrendsFromX(params: {
  region: RegionCode;
  trendQuery?: string;
  maxResults?: number;
  existingUrls?: string[];
}): Promise<RegionalTrendsResponse> {
  const res = await fetch('/api/x/trends', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to fetch regional trends (${res.status})`);
  }
  return data as RegionalTrendsResponse;
}

export interface XApiUsageResponse {
  projectId: string | null;
  projectUsage: number;
  projectCap: number;
  capResetDay: number;
  estimatedSpendUsd: number;
  dailyUsage: Array<{
    date: string;
    label: string;
    reads: number;
    estimatedCostUsd: number;
  }>;
  fetchedAt: string;
}

export async function getXApiUsage(days = 30): Promise<XApiUsageResponse> {
  const res = await fetch(`/api/x/usage?days=${days}`, {
    credentials: 'include',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to load X API usage (${res.status})`);
  }
  return data as XApiUsageResponse;
}
