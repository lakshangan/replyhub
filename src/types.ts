export type TopicCategory =
  | 'Vibe coding'
  | 'AI & data'
  | 'Multimodal AI'
  | 'Uncensored AI'
  | 'Web3';

export type UserRole = 'Member' | 'Approver' | 'Admin';

export type PostStatus =
  | 'New'
  | 'Claimed'
  | 'Pending approval'
  | 'Approved'
  | 'Verifying'
  | 'Replied';

export type NavPage =
  | 'Overview'
  | 'Feed'
  | 'Regional Trends'
  | 'Approval Queue'
  | 'Posted Links'
  | 'My Drafts'
  | 'Watchlist'
  | 'Engine Insights'
  | 'News Signals'
  | 'Accounts & Team'
  | 'API Cost'
  | 'Admin & Audit';

export type RegionCode = 'US' | 'IN' | 'GB' | 'GLOBAL';

export interface RegionalTrend {
  rank: number;
  name: string;
  tweetCount: number | null;
}

export type StatusFilter = 'All' | 'Likely viral' | 'Unclaimed' | 'In progress' | 'Pending approval' | 'Replied';
export type SortOption = 'Viral chance' | 'Relevance' | 'Fastest growing' | 'Latest';
export type ViewMode = 'table' | 'cards';

export interface TeamMember {
  id: number;
  name: string;
  roleTitle: string;
  role: UserRole;
  department: string;
  email: string;
  avatarColor: string;
  initials: string;
  twoFactorEnabled: boolean;
  active: boolean;
}

export interface ConnectedAccount {
  id: string;
  name: string;
  department: string;
  authorizedUserIds: number[];
  connected: boolean;
  tokenHealth: 'Healthy' | 'Expiring soon';
  browserProfile: string;
  dailyCap: number;
  repliesToday: number;
}

/** A named group of watched accounts. Pausing a list stops polling its (unstarred) accounts. */
export interface Watchlist {
  id: number;
  name: string;
  description: string;
  enabled: boolean;
}

/**
 * An account the engine watches.
 * Tier S = starred (checked fastest, never slowed down), A/B = watchlist, C = discovered.
 */
export interface WatchlistAccount {
  id: number;
  handle: string;
  name: string;
  watchlistId: number | null;
  watchlistName: string | null;
  source: 'manual' | 'seed' | 'discovered';
  starred: boolean;
  enabled: boolean;
  listEnabled: boolean;
  tier: 'S' | 'A' | 'B' | 'C';
  followers: number | null;
  lastCheckedAt: string | null;
  lastPostAt: string | null;
  postsSeen: number;
  viralHits: number;
  medianLikes: number | null;
  medianViews: number | null;
  readsSpent: number;
  postsToday: number;
  notes: string;
  /** How often the engine's watcher checks this account right now (minutes). */
  checkEveryMin: number;
  nextCheckAt: string | null;
}

export type BudgetCategory = 'starred' | 'watchlist' | 'recheck' | 'discovery' | 'ops';

export interface EngineBudget {
  day: string;
  cap: number;
  used: number;
  remaining: number;
  costPerReadUsd: number;
  spentUsd: number;
  capUsd: number;
  categories: Record<BudgetCategory, { share: number; cap: number; used: number; remaining: number }>;
}

export interface EngineWorkerStatus {
  alive: boolean;
  lastHeartbeat: string | null;
  pid: number | null;
  jobs: Array<{ name: string; everyMs: number; last: { ok: boolean; at: string; msg: string | null } | null }>;
}

/** Server-side settings: posting rules + X read budget. */
export interface EngineSettings extends AdminSettings {
  viralThreshold: number;
  aiAutoDraft: boolean;
  aiDailyLimit: number;
  aiProvider: 'cli' | 'api';
  aiCliModel: string;
  costPerReadUsd: number;
  dailyReadCap: number;
  budgetShares: Record<BudgetCategory, number>;
}

export interface TweetPost {
  id: number;
  xPostId?: string;
  authorName: string;
  handle: string;
  initials: string;
  avatarTone: 'coral' | 'slate' | 'emerald' | 'indigo';
  categories: TopicCategory[];
  source: 'Keyword Search' | 'Watchlist';
  text: string;
  tweetUrl: string;
  timeAgo: string;
  timestampLabel: string;
  likes: number;
  reposts: number;
  replies: number;
  views: number;
  score?: number;
  priority?: 'High' | 'Normal';
  momentum: number; // views/min
  ageMin: number;
  why: string;
  aiSuggestions: string[];
  status: PostStatus;
  ownerId: number | null;
  eligibleForApi: boolean;
  replyAccount: string;
  lockUntil: number;
  draftText?: string;
  approverId?: number;
  rejectionReason?: string;
  intentUrl?: string;
  proofUrl?: string;
  doneTime?: string;
  verified?: boolean;
  lane?: 'API' | 'X hand-off' | 'Manual';
  checkin1h?: string;
  checkin24h?: string;
  /** From the engine: post is by a starred account. */
  starred?: boolean;
  watchlistName?: string | null;
  sourceDetail?: string;
  postedAt?: string;
  /** Learning engine: predicted chance (0..1) this post goes viral, and why. */
  viralChance?: number | null;
  scoreReasons?: Array<{ label: string; impact: number }>;
  scoredAt?: string | null;
  firstAlertAt?: string | null;
  /** Known ~24h after posting: did it really go viral? */
  isViral?: boolean | null;
  viralReason?: string | null;
  hook?: string | null;
  format?: string | null;
  /** Claude-written suggestions: style of each, when and by which model, and status. */
  aiStyles?: string[];
  aiGeneratedAt?: string | null;
  aiModel?: string | null;
  aiStatus?: 'working' | 'ready' | 'error' | null;
  aiError?: string | null;
}

export interface AuditEvent {
  id: string;
  who: string;
  role: UserRole | 'System';
  action: string;
  target: string;
  account: string;
  ip: string;
  time: string;
}

export interface CategoryThreshold {
  category: TopicCategory;
  minLikes: number;
  minViews: number;
  minVelocity: number;
}

export interface AdminSettings {
  brandVoice: string;
  llmProvider: 'Claude 3.7 Sonnet' | 'Grok 3';
  dailyPostLimit: number;
  hourlyPostLimit: number;
  minDelayMinutes: number;
  monthlyBudgetUsd: number;
  pauseAllPosting: boolean;
  requireApproval: boolean;
}
