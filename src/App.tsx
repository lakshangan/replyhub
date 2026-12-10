import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, Check, LogOut, Moon, Search, Sparkles, Sun } from 'lucide-react';
import {
  CONNECTED_ACCOUNTS,
  INITIAL_ADMIN_SETTINGS,
  INITIAL_THRESHOLDS,
  TEAM_MEMBERS,
} from './data/mockData';
import {
  AdminSettings,
  AuditEvent,
  CategoryThreshold,
  EngineBudget,
  EngineSettings,
  EngineWorkerStatus,
  NavPage,
  RegionCode,
  RegionalTrend,
  SortOption,
  StatusFilter,
  TeamMember,
  TopicCategory,
  TweetPost,
  ViewMode,
  Watchlist,
  WatchlistAccount,
} from './types';
import { formatNowTime } from './utils/replyHelpers';
import { getSession, logoutSession } from './utils/authClient';
import {
  fetchLiveViralPosts,
  fetchRegionalTrendsFromX,
  getXAccountStatus,
  getXApiUsage,
  verifyRepliesBatchOnX,
  XApiUsageResponse,
  XAccountStatus,
} from './utils/xApiClient';
import { Sidebar } from './components/Sidebar';
import { AtlasOverview } from './components/AtlasOverview';
import { FeedView } from './components/FeedView';
import { RegionalTrendsView } from './components/RegionalTrendsView';
import { PostDrawer } from './components/PostDrawer';
import { ApprovalQueueView } from './components/ApprovalQueueView';
import { PostedLinksView } from './components/PostedLinksView';
import { WatchlistView } from './components/WatchlistView';
import { AdminCostAuditView } from './components/AdminCostAuditView';
import { ModalDialog } from './components/ModalDialog';
import { AuthScreen } from './components/AuthScreen';
import { EngineBudgetCard } from './components/EngineBudgetCard';
import { EngineInsightsView } from './components/EngineInsightsView';
import { NewsSignalsView } from './components/NewsSignalsView';
import { AiStatus, engine, EngineError, EngineSync, migrateBrowserStorageOnce, WatchlistsResponse } from './utils/engineClient';

// The browser no longer polls X every 45s; the engine worker takes over polling in step 1.
const AUTO_REFRESH_MS = 5 * 60_000;
const SYNC_MS = 15_000;
const VERIFY_MS = 60_000;

function pickAdminSettings(s: EngineSettings): AdminSettings {
  return {
    brandVoice: s.brandVoice,
    llmProvider: s.llmProvider,
    dailyPostLimit: s.dailyPostLimit,
    hourlyPostLimit: s.hourlyPostLimit,
    minDelayMinutes: s.minDelayMinutes,
    monthlyBudgetUsd: s.monthlyBudgetUsd,
    pauseAllPosting: s.pauseAllPosting,
    requireApproval: s.requireApproval,
  };
}

const SECTION_HEADERS: Record<NavPage, { title: string; subtitle: string }> = {
  Overview: {
    title: 'Overview & Viral Tweet Workspace',
    subtitle: 'Top stats, pending approvals, and live X links ready for team replies.',
  },
  Feed: {
    title: 'Ranked Viral Feed',
    subtitle: 'All collected X posts ranked by virality, category, and momentum.',
  },
  'Regional Trends': {
    title: 'Regional Trending Explore',
    subtitle: 'Switch between US, India, UK, and Global trending topics & top viral posts.',
  },
  'Approval Queue': {
    title: 'Approval Queue',
    subtitle: 'Mandatory review before any reply is published to X.',
  },
  'Posted Links': {
    title: 'Completed & Posted Links',
    subtitle: 'Verified live X replies, original thread links, and team posting stats.',
  },
  'My Drafts': {
    title: 'My Drafts & Claims',
    subtitle: 'Posts you have claimed, drafted, or submitted for approval.',
  },
  'News Signals': {
    title: 'News Signals',
    subtitle: 'Official statements, news sites and communities, grouped into stories and checked against X.',
  },
  'Engine Insights': {
    title: 'Engine Insights',
    subtitle: 'What the engine learned, how accurate it is getting, and what is rising today.',
  },
  Watchlist: {
    title: 'Watchlist Manager',
    subtitle: 'Monitored founders, crypto leaders, and AI researchers.',
  },
  'Accounts & Team': {
    title: 'Team Members & Connected Accounts',
    subtitle: 'Manage official company X handles, OAuth token health, and 2FA roles.',
  },
  'API Cost': {
    title: 'API Cost & Limits',
    subtitle: 'Pay-per-use X API spend ($0.005/read, $0.015/reply) and monthly budget cap.',
  },
  'Admin & Audit': {
    title: 'Admin Settings & Security Audit',
    subtitle: 'Brand voice, category virality thresholds, emergency pause, and append-only log.',
  },
};

export function App() {
  // Posts, workflow, watchlists and audit live on the server (shared by the team).
  const [posts, setPosts] = useState<TweetPost[]>([]);
  const [watchlists, setWatchlists] = useState<Watchlist[]>([]);
  const [watchAccounts, setWatchAccounts] = useState<WatchlistAccount[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [budget, setBudget] = useState<EngineBudget | null>(null);
  const [engineSettings, setEngineSettings] = useState<EngineSettings | null>(null);
  const [workerStatus, setWorkerStatus] = useState<EngineWorkerStatus | null>(null);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [generatingIds, setGeneratingIds] = useState<Set<number>>(new Set());
  const [thresholds, setThresholds] = useState<CategoryThreshold[]>(INITIAL_THRESHOLDS);
  const [adminSettings, setAdminSettings] = useState<AdminSettings>(INITIAL_ADMIN_SETTINGS);

  const [teamMembers, setTeamMembers] = useState<TeamMember[]>(TEAM_MEMBERS);
  const [authChecking, setAuthChecking] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    return localStorage.getItem('echo-theme') === 'dark';
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    return localStorage.getItem('echo-sidebar-collapsed') === 'true';
  });
  const [actorId, setActorId] = useState<number>(0);
  const [activePage, setActivePage] = useState<NavPage>('Overview');
  const [showStats, setShowStats] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>('table');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('All');
  const [selectedTopic, setSelectedTopic] = useState<TopicCategory | 'All'>('All');
  const [sortBy, setSortBy] = useState<SortOption>('Viral chance');

  const [selectedRowIds, setSelectedRowIds] = useState<Set<number>>(new Set());
  const [savedIds, setSavedIds] = useState<Set<number>>(new Set([1]));
  const [drawerPostId, setDrawerPostId] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<number, { text: string; account: string }>>({});

  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newAuthor, setNewAuthor] = useState('');
  const [newHandle, setNewHandle] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newText, setNewText] = useState('');
  const [newTopic, setNewTopic] = useState<TopicCategory>('Vibe coding');

  const [toast, setToast] = useState<string | null>(null);
  const [isFetchingLive, setIsFetchingLive] = useState(false);
  const [hasAutoFetched, setHasAutoFetched] = useState(false);
  const [autoRefreshEnabled, setAutoRefreshEnabled] = useState(true);
  const [lastSyncedLabel, setLastSyncedLabel] = useState<string>(() => formatNowTime());
  const [searchTagQuery, setSearchTagQuery] = useState('uncensored ai');
  const [regionalRegion, setRegionalRegion] = useState<RegionCode>('US');
  const [regionalTrends, setRegionalTrends] = useState<RegionalTrend[]>([]);
  const [regionalPosts, setRegionalPosts] = useState<TweetPost[]>([]);
  const [selectedRegionalTrend, setSelectedRegionalTrend] = useState('');
  const [isFetchingRegional, setIsFetchingRegional] = useState(false);
  const [xAccountStatus, setXAccountStatus] = useState<XAccountStatus | null>(null);
  const [xApiUsage, setXApiUsage] = useState<XApiUsageResponse | null>(null);
  const [loadingUsage, setLoadingUsage] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const actor = teamMembers.find((m) => m.id === actorId) || teamMembers[0];
  const viralThreshold = engineSettings?.viralThreshold ?? 0.5;
  const notify = (msg: string) => setToast(msg);

  const settingsDirty = useRef(false);
  const settingsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Replace (or add) posts by id with the server's copy. */
  const mergePosts = useCallback((incoming: TweetPost[]) => {
    if (incoming.length === 0) return;
    setPosts((prev) => {
      const byId = new Map(prev.map((p) => [p.id, p]));
      for (const p of incoming) byId.set(p.id, p);
      return [...byId.values()].sort(
        (a, b) => new Date(b.postedAt || 0).getTime() - new Date(a.postedAt || 0).getTime()
      );
    });
  }, []);

  const applySync = useCallback((data: EngineSync) => {
    setPosts(data.posts);
    setAuditEvents(data.audit);
    setBudget(data.budget);
    setEngineSettings(data.settings);
    setAdminSettings((prev) => (settingsDirty.current ? prev : pickAdminSettings(data.settings)));
    setWorkerStatus(data.worker);
    setAiStatus(data.ai);
  }, []);

  const applyWatchlists = useCallback((data: WatchlistsResponse) => {
    setWatchlists(data.lists);
    setWatchAccounts(data.accounts);
  }, []);

  const refreshFromServer = useCallback(async () => {
    try {
      applySync(await engine.sync());
    } catch {
      // backend not reachable; keep current state
    }
  }, [applySync]);

  // Load shared state after sign-in (moving any old browser-only data to the server first),
  // then keep it fresh. These calls are local and never read from X.
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    (async () => {
      const moved = await migrateBrowserStorageOnce();
      if (moved.posts + moved.accounts > 0) {
        notify(`Moved ${moved.posts} post(s) and ${moved.accounts} watchlist account(s) from this browser to the shared server.`);
      }
      if (cancelled) return;
      await refreshFromServer();
      engine.watchlists().then(applyWatchlists).catch(() => {});
    })();
    const interval = setInterval(() => void refreshFromServer(), SYNC_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [isAuthenticated, refreshFromServer, applyWatchlists]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connectedUser = params.get('x_connected');
    const oauthErr = params.get('x_oauth_error');
    const googleErr = params.get('google_error');
    if (connectedUser) {
      setIsAuthenticated(true);
      setActivePage('Accounts & Team');
      notify(`Connected X account @${connectedUser} — Approve & Post will now tweet live!`);
      window.history.replaceState({}, '', window.location.pathname);
    } else if (oauthErr) {
      setIsAuthenticated(true);
      setActivePage('Accounts & Team');
      notify(`X OAuth error: ${oauthErr}`);
      window.history.replaceState({}, '', window.location.pathname);
    } else if (googleErr) {
      notify(`Google Sign-In error: ${googleErr}`);
      window.history.replaceState({}, '', window.location.pathname);
    }

    getSession()
      .then((res) => {
        if (res.authenticated && res.user) {
          setTeamMembers(res.members.length ? res.members : TEAM_MEMBERS);
          setActorId(res.user.id);
          setIsAuthenticated(true);
        }
      })
      .catch(() => {
        // ignore if backend not running
      })
      .finally(() => {
        setAuthChecking(false);
      });
  }, []);

  const handleRefreshUsage = async () => {
    setLoadingUsage(true);
    try {
      const usage = await getXApiUsage(30);
      setXApiUsage(usage);
    } catch {
      // ignore if backend not running
    } finally {
      setLoadingUsage(false);
    }
  };

  useEffect(() => {
    if (!isAuthenticated) return;
    getXAccountStatus()
      .then(setXAccountStatus)
      .catch(() => {
        // ignore if backend not running
      });
    void handleRefreshUsage();
  }, [isAuthenticated]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', darkMode ? 'dark' : 'light');
    localStorage.setItem('echo-theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  // Background verification for X hand-offs. The server checks every pending
  // hand-off in one cheap read (only replies newer than the last check).
  const hasPendingHandoff = posts.some((p) => Boolean(p.intentUrl) && p.status !== 'Replied');
  useEffect(() => {
    if (!isAuthenticated || !hasPendingHandoff) return;
    let cancelled = false;
    const runAutoVerify = async () => {
      if (cancelled) return;
      try {
        const res = await verifyRepliesBatchOnX({
          username: xAccountStatus?.connectedUsername || undefined,
        });
        if (cancelled || !res.posts?.length) return;
        mergePosts(res.posts);
        notify(`Auto-verified ${res.posts.length} live ${res.posts.length === 1 ? 'reply' : 'replies'} on X!`);
      } catch {
        // silent background retry
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') void runAutoVerify();
    };
    document.addEventListener('visibilitychange', onVisibility);
    const interval = setInterval(() => void runAutoVerify(), VERIFY_MS);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(interval);
    };
  }, [isAuthenticated, hasPendingHandoff, xAccountStatus?.connectedUsername, mergePosts]);

  // ⌘K shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Clock for the 15-minute claim countdown. The server releases expired claims.
  useEffect(() => {
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  const filteredPosts = useMemo(() => {
    return posts
      .filter((p) => {
        if (activePage === 'My Drafts' && p.ownerId !== actorId) return false;
        if (
          statusFilter === 'Likely viral' &&
          ((p.viralChance ?? 0) < viralThreshold || p.status === 'Replied')
        )
          return false;
        if (statusFilter === 'Unclaimed' && p.status !== 'New') return false;
        if (
          statusFilter === 'In progress' &&
          p.status !== 'Claimed' &&
          p.status !== 'Approved' &&
          p.status !== 'Verifying'
        )
          return false;
        if (statusFilter === 'Pending approval' && p.status !== 'Pending approval')
          return false;
        if (statusFilter === 'Replied' && p.status !== 'Replied') return false;
        if (selectedTopic !== 'All' && !p.categories.includes(selectedTopic))
          return false;
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'Viral chance') {
          const d = (b.viralChance ?? -1) - (a.viralChance ?? -1);
          return d !== 0 ? d : a.ageMin - b.ageMin;
        }
        if (sortBy === 'Relevance') {
          const aPri = a.priority === 'High' || a.source === 'Watchlist' ? 1 : 0;
          const bPri = b.priority === 'High' || b.source === 'Watchlist' ? 1 : 0;
          if (aPri !== bPri) return bPri - aPri;
          const aEng = a.likes + a.reposts * 2 + a.replies * 1.5;
          const bEng = b.likes + b.reposts * 2 + b.replies * 1.5;
          return bEng - aEng;
        }
        if (sortBy === 'Fastest growing') return b.momentum - a.momentum;
        return a.ageMin - b.ageMin;
      });
  }, [posts, activePage, actorId, statusFilter, selectedTopic, sortBy, viralThreshold]);

  const drawerPost = useMemo(
    () => posts.find((p) => p.id === drawerPostId) || null,
    [posts, drawerPostId]
  );

  const getDraft = (post: TweetPost | null) => {
    if (!post) return { text: '', account: '@company_official' };
    return (
      drafts[post.id] || {
        text: post.draftText || '',
        account: post.replyAccount || '@company_official',
      }
    );
  };

  /** Run a workflow action on the server and show its result. */
  const runAction = async (fn: () => Promise<{ post: TweetPost }>, okMsg: string) => {
    try {
      const { post } = await fn();
      mergePosts([post]);
      notify(okMsg);
      void refreshFromServer();
      return post;
    } catch (err) {
      if (err instanceof EngineError && err.post) mergePosts([err.post]);
      notify(err instanceof Error ? err.message : 'Action failed');
      void refreshFromServer();
      return null;
    }
  };

  const handleClaim = (postId: number) => {
    void runAction(() => engine.claim(postId), `Claimed by ${actor.name} for 15 minutes`);
  };

  const handleRelease = (postId: number) => {
    void runAction(() => engine.release(postId), 'Lock released back to New');
  };

  const handleSubmitForApproval = (postId: number) => {
    const post = posts.find((p) => p.id === postId);
    if (!post) return;
    const d = getDraft(post);
    if (!d.text.trim()) return;
    void runAction(() => engine.submit(postId, d.text.trim(), d.account), 'Draft submitted to Approval Queue').then(
      (saved) => {
        if (saved) {
          setDrafts((prev) => {
            const next = { ...prev };
            delete next[postId];
            return next;
          });
        }
      }
    );
  };

  const handleApproveAndPost = async (postId: number, finalText: string) => {
    if (actor.role !== 'Admin') {
      notify('Security rule: Only Admin (Lakshan) can approve and post to the company X account.');
      return;
    }
    try {
      notify('Posting reply to X...');
      const { post, posted } = await engine.approve(postId, finalText);
      mergePosts([post]);
      notify(`Posted live to X via @${posted.username}!`);
      void refreshFromServer();
    } catch (err) {
      if (err instanceof EngineError && err.code === 'X_MENTION_REQUIRED' && err.intentUrl) {
        if (err.post) mergePosts([err.post]);
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(finalText).catch(() => {});
        }
        window.open(err.intentUrl, '_blank', 'noopener,noreferrer');
        notify('Opened X reply composer — kept in Drafts until posted on X.');
        void refreshFromServer();
        return;
      }
      const msg = err instanceof Error ? err.message : 'Failed to post to X';
      notify(msg);
      if (/access token|not connected/i.test(msg)) {
        setActivePage('Accounts & Team');
      }
    }
  };

  const handleRejectDraft = (postId: number, reason: string) => {
    void runAction(() => engine.reject(postId, reason), 'Draft returned to author with feedback');
  };

  const handleAddPost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAuthor.trim() || !newText.trim()) return;
    const created = await runAction(
      () =>
        engine.addPost({
          authorName: newAuthor.trim(),
          handle: newHandle.trim(),
          tweetUrl: newUrl.trim(),
          text: newText.trim(),
          topic: newTopic,
        }),
      'Post added to Ranked Feed'
    );
    if (!created) return;
    setNewAuthor('');
    setNewHandle('');
    setNewUrl('');
    setNewText('');
    setAddModalOpen(false);
    setDrawerPostId(created.id);
  };

  /** Ask Claude for reply suggestions for one post (drawer button, or automatically on first open). */
  const handleGenerateSuggestions = useCallback(
    async (postId: number, silent = false) => {
      setGeneratingIds((prev) => new Set(prev).add(postId));
      try {
        const res = await engine.suggest(postId);
        mergePosts([res.post]);
        setAiStatus((prev) => (prev ? { ...prev, usage: res.ai.usage } : prev));
        if (!silent) notify('New reply suggestions from Claude');
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Could not get suggestions');
        void refreshFromServer();
      } finally {
        setGeneratingIds((prev) => {
          const next = new Set(prev);
          next.delete(postId);
          return next;
        });
      }
    },
    [mergePosts, refreshFromServer]
  );

  // First time a post is opened without suggestions, ask Claude once (if it is set up).
  useEffect(() => {
    if (!drawerPostId || !aiStatus?.configured) return;
    const p = posts.find((x) => x.id === drawerPostId);
    if (!p || p.status === 'Replied' || p.aiGeneratedAt || p.aiStatus === 'working' || p.aiStatus === 'error') return;
    if ((p.aiSuggestions || []).length > 0 || generatingIds.has(p.id)) return;
    void handleGenerateSuggestions(p.id, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawerPostId, aiStatus?.configured]);

  /** Admin settings are saved on the server (debounced, so typing the brand voice is smooth). */
  const handleUpdateAdminSettings = (patch: Partial<AdminSettings>) => {
    setAdminSettings((prev) => ({ ...prev, ...patch }));
    settingsDirty.current = true;
    if (settingsTimer.current) clearTimeout(settingsTimer.current);
    const save = async () => {
      try {
        const res = await engine.updateSettings(patch);
        setEngineSettings(res.settings);
        setBudget(res.budget);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to save settings');
      } finally {
        settingsDirty.current = false;
        void refreshFromServer();
      }
    };
    if ('brandVoice' in patch) {
      settingsTimer.current = setTimeout(() => void save(), 700);
    } else {
      void save();
    }
  };

  const handleFetchLivePosts = async (
    topicOverride?: TopicCategory | 'All',
    customQuery?: string,
    silent = false
  ) => {
    if (isFetchingLive) return;
    setIsFetchingLive(true);
    try {
      const targetTopic = topicOverride ?? selectedTopic;
      // The server picks the watchlist (starred first), checks the read budget,
      // and only asks X for posts newer than the last fetch.
      const { posts: livePosts, meta } = await fetchLiveViralPosts({
        topic: targetTopic,
        query: customQuery ?? (searchTagQuery.trim() || 'uncensored ai'),
        maxResults: 15,
        includeWatchlist: true,
      });

      setLastSyncedLabel(formatNowTime());
      if (meta.budget) setBudget(meta.budget);
      mergePosts(livePosts);

      if (meta.addedCount > 0) {
        notify(
          `+${meta.addedCount} new posts · ${meta.fetchedCount} reads ($${meta.readCostUsd.toFixed(3)})` +
            (meta.skippedKeyword ? ' · keyword search skipped (budget)' : '') +
            (meta.skippedWatchlist ? ' · watchlist skipped (budget)' : '') +
            (meta.watcherRunning ? ' · accounts are watched by the engine' : '')
        );
      } else if (!silent) {
        notify(`X feed synced — nothing new (${meta.fetchedCount} reads)`);
      }
      void refreshFromServer();
    } catch (err) {
      if (!silent) {
        const message = err instanceof Error ? err.message : 'Failed to fetch live X posts';
        notify(`X API fetch failed: ${message}`);
      }
    } finally {
      setIsFetchingLive(false);
    }
  };

  // One fetch after sign-in, but only once we know the worker is NOT running
  // (workerStatus arrives with the first sync); otherwise the watcher has it covered.
  useEffect(() => {
    if (isAuthenticated && !hasAutoFetched && workerStatus) {
      setHasAutoFetched(true);
      if (!workerStatus.alive) void handleFetchLivePosts('All', undefined, true);
    }
  }, [isAuthenticated, hasAutoFetched, workerStatus]);

  // Automatic live refresh when enabled (every 5 min; each one costs X reads).
  // Not needed while the engine worker runs: its watcher collects posts and they
  // arrive here through the free 15-second sync.
  const watcherRunning = Boolean(workerStatus?.alive);
  useEffect(() => {
    if (!isAuthenticated || !autoRefreshEnabled || watcherRunning) return;
    const interval = setInterval(() => {
      void handleFetchLivePosts(selectedTopic, undefined, true);
    }, AUTO_REFRESH_MS);
    return () => clearInterval(interval);
  }, [isAuthenticated, autoRefreshEnabled, selectedTopic, searchTagQuery, watcherRunning]);

  const handleLoadRegionalTrends = async (
    regionToLoad: RegionCode = regionalRegion,
    trendQueryToLoad: string = selectedRegionalTrend
  ) => {
    if (isFetchingRegional) return;
    setIsFetchingRegional(true);
    try {
      const res = await fetchRegionalTrendsFromX({
        region: regionToLoad,
        trendQuery: trendQueryToLoad,
        maxResults: 15,
      });
      setRegionalTrends(res.trends);
      setRegionalPosts(res.posts);
      void refreshFromServer();
      notify(`Fetched ${res.trends.length} ${res.regionLabel} trends & ${res.posts.length} posts ($${res.meta.readCostUsd.toFixed(3)})`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load regional trends');
    } finally {
      setIsFetchingRegional(false);
    }
  };

  const pendingApprovalCount = posts.filter((p) => p.status === 'Pending approval').length;
  const postedCount = posts.filter(
    (p) => p.status === 'Replied' && (!p.proofUrl || !p.proofUrl.includes('/intent/tweet'))
  ).length;
  const currentDrawerDraft = getDraft(drawerPost);

  const cmdMatches = posts.filter((p) =>
    [p.authorName, p.handle, p.text, ...p.categories]
      .join(' ')
      .toLowerCase()
      .includes(cmdQuery.trim().toLowerCase())
  );

  const todayLabel = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

  if (authChecking) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--bg)', color: 'var(--muted)', fontSize: 13 }}>
        Checking session...
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <AuthScreen
        onLogin={({ user, members }) => {
          if (members.length > 0) setTeamMembers(members);
          setActorId(user.id);
          setIsAuthenticated(true);
          notify(`Signed in as ${user.name} (${user.role})`);
        }}
      />
    );
  }

  return (
    <div className={`atlas-shell ${sidebarCollapsed ? '' : 'sidebar-expanded'}`}>
      <Sidebar
        activePage={activePage}
        onSelectPage={setActivePage}
        pendingApprovalCount={pendingApprovalCount}
        postedCount={postedCount}
        actor={actor}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => {
          setSidebarCollapsed((prev) => {
            const next = !prev;
            localStorage.setItem('echo-sidebar-collapsed', String(next));
            return next;
          });
        }}
      />

      <main className="atlas-main">
        {/* Atlas Greeting Topbar */}
        <header className="atlas-topbar">
          <div>
            <div className="atlas-date">{todayLabel}</div>
            <h1 className="atlas-greeting">
              Welcome team · {actor.name} ({actor.roleTitle})
            </h1>
          </div>

          <div className="atlas-search-cluster">
            <button
              type="button"
              className="atlas-ask-btn"
              onClick={() => setCmdOpen(true)}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <Sparkles size={13} style={{ color: 'var(--ink)' }} /> Ask Echo anything...
              </span>
              <span className="kbd-chip">⌘K</span>
            </button>

            <button
              type="button"
              className="atlas-bell-btn"
              onClick={() => setDarkMode((v) => !v)}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              title={darkMode ? 'Light mode' : 'Dark mode'}
            >
              {darkMode ? <Sun size={16} /> : <Moon size={16} />}
            </button>

            <button
              type="button"
              className="atlas-bell-btn"
              onClick={() => setActivePage('Approval Queue')}
              aria-label="Approval notifications"
              title="View Approval Queue"
            >
              <Bell size={16} />
              {pendingApprovalCount > 0 && (
                <span className="rail-dot-badge">{pendingApprovalCount}</span>
              )}
            </button>

            <button
              type="button"
              className="atlas-bell-btn"
              onClick={() => {
                void logoutSession();
                setIsAuthenticated(false);
                notify('Signed out');
              }}
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut size={15} />
            </button>
          </div>
        </header>

        {/* Section Title Header right after Welcome team */}
        <div key={activePage} className="page-transition">
          <div className="section-page-header">
            <div>
              <h2 className="section-page-title">{SECTION_HEADERS[activePage].title}</h2>
              <p className="section-page-sub">{SECTION_HEADERS[activePage].subtitle}</p>
            </div>
            <span className={`role-chip ${actor.role.toLowerCase()}`}>
              {actor.role}
            </span>
          </div>

          {activePage === 'Overview' && (
          <AtlasOverview
            posts={posts}
            actor={actor}
            teamMembers={teamMembers}
            adminSettings={adminSettings}
            onNavigate={setActivePage}
            onOpenPost={(id) => setDrawerPostId(id)}
            onOpenCommandPalette={() => setCmdOpen(true)}
            onOpenAddModal={() => setAddModalOpen(true)}
            onFetchLivePosts={() => void handleFetchLivePosts()}
            isFetchingLive={isFetchingLive}
            autoRefreshEnabled={autoRefreshEnabled}
            onToggleAutoRefresh={() => setAutoRefreshEnabled((v) => !v)}
            lastSyncedLabel={lastSyncedLabel}
            onClaim={handleClaim}
            onRelease={handleRelease}
            onApproveAndPost={handleApproveAndPost}
          />
        )}

        {(activePage === 'Feed' || activePage === 'My Drafts') && (
          <FeedView
            posts={posts}
            filteredPosts={filteredPosts}
            teamMembers={teamMembers}
            showStats={showStats}
            onToggleStats={() => setShowStats((v) => !v)}
            viewMode={viewMode}
            onChangeViewMode={setViewMode}
            statusFilter={statusFilter}
            onChangeStatusFilter={setStatusFilter}
            selectedTopic={selectedTopic}
            onChangeTopic={setSelectedTopic}
            sortBy={sortBy}
            onChangeSort={setSortBy}
            viralThreshold={viralThreshold}
            selectedRowIds={selectedRowIds}
            onToggleRowCheck={(id) =>
              setSelectedRowIds((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
            onClearChecked={() => setSelectedRowIds(new Set())}
            onBulkClaim={() => {
              selectedRowIds.forEach((id) => handleClaim(id));
              setSelectedRowIds(new Set());
            }}
            onBulkBookmark={() => {
              setSavedIds((prev) => new Set([...prev, ...selectedRowIds]));
              notify(`Saved ${selectedRowIds.size} posts`);
              setSelectedRowIds(new Set());
            }}
            activePostId={drawerPostId}
            onOpenPost={(id) => setDrawerPostId(id)}
            onOpenAddModal={() => setAddModalOpen(true)}
            onFetchLivePosts={() => void handleFetchLivePosts()}
            isFetchingLive={isFetchingLive}
            searchTagQuery={searchTagQuery}
            onChangeSearchTagQuery={setSearchTagQuery}
            savedIds={savedIds}
          />
        )}

        {activePage === 'Regional Trends' && (
          <RegionalTrendsView
            region={regionalRegion}
            onChangeRegion={(r) => {
              setRegionalRegion(r);
              setSelectedRegionalTrend('');
            }}
            trends={regionalTrends}
            posts={regionalPosts}
            selectedTrend={selectedRegionalTrend}
            onSelectTrend={(trendName) => {
              setSelectedRegionalTrend(trendName);
              void handleLoadRegionalTrends(regionalRegion, trendName);
            }}
            onRefresh={() => void handleLoadRegionalTrends(regionalRegion, selectedRegionalTrend)}
            loading={isFetchingRegional}
            onOpenPost={(id) => {
              const found = regionalPosts.find((p) => p.id === id);
              if (!found) return;
              const known = posts.find((p) => p.xPostId === found.xPostId || p.tweetUrl === found.tweetUrl);
              if (known) {
                setDrawerPostId(known.id);
                return;
              }
              // Store the trend post on the server so the team can claim and reply to it.
              engine
                .importPosts([found])
                .then((res) => {
                  setPosts(res.posts);
                  const stored = res.posts.find((p) => p.xPostId === found.xPostId);
                  if (stored) setDrawerPostId(stored.id);
                })
                .catch((err) => notify(err instanceof Error ? err.message : 'Could not open post'));
            }}
          />
        )}

        {activePage === 'Approval Queue' && (
          <ApprovalQueueView
            posts={posts}
            actor={actor}
            teamMembers={teamMembers}
            adminSettings={adminSettings}
            onApproveAndPost={handleApproveAndPost}
            onReject={handleRejectDraft}
          />
        )}

        {activePage === 'Posted Links' && (
          <PostedLinksView
            posts={posts}
            teamMembers={teamMembers}
            onOpenPost={(id) => setDrawerPostId(id)}
          />
        )}

        {activePage === 'Watchlist' && (
          <WatchlistView
            lists={watchlists}
            accounts={watchAccounts}
            onChanged={applyWatchlists}
            onNotify={notify}
          />
        )}

        {activePage === 'News Signals' && (
          <NewsSignalsView
            posts={posts}
            isAdmin={actor.role === 'Admin'}
            onOpenPost={(id) => setDrawerPostId(id)}
            onNotify={notify}
            onPostsChanged={() => void refreshFromServer()}
          />
        )}

        {activePage === 'Engine Insights' && (
          <EngineInsightsView
            posts={posts}
            isAdmin={actor.role === 'Admin'}
            viralThreshold={viralThreshold}
            onOpenPost={(id) => setDrawerPostId(id)}
            onSaveThreshold={(viralThreshold) => {
              engine
                .updateSettings({ viralThreshold })
                .then((res) => {
                  setEngineSettings(res.settings);
                  notify(`Posts at ${Math.round(viralThreshold * 100)}%+ are now flagged as likely viral`);
                  void refreshFromServer();
                })
                .catch((err) => notify(err instanceof Error ? err.message : 'Failed to save threshold'));
            }}
            onNotify={notify}
            onLearned={() => void refreshFromServer()}
          />
        )}

        {activePage === 'API Cost' && (
          <EngineBudgetCard
            budget={budget}
            settings={engineSettings}
            worker={workerStatus}
            isAdmin={actor.role === 'Admin'}
            onSaveCap={(dailyReadCap) => {
              engine
                .updateSettings({ dailyReadCap })
                .then((res) => {
                  setEngineSettings(res.settings);
                  setBudget(res.budget);
                  notify(`Daily read cap set to ${dailyReadCap.toLocaleString()} reads`);
                })
                .catch((err) => notify(err instanceof Error ? err.message : 'Failed to save cap'));
            }}
          />
        )}

        {(activePage === 'Accounts & Team' ||
          activePage === 'API Cost' ||
          activePage === 'Admin & Audit') && (
            <AdminCostAuditView
              page={activePage}
              posts={posts}
              accounts={CONNECTED_ACCOUNTS}
              teamMembers={teamMembers}
              actor={actor}
              onMembersUpdated={setTeamMembers}
              auditEvents={auditEvents}
              thresholds={thresholds}
              adminSettings={adminSettings}
              onUpdateAdminSettings={handleUpdateAdminSettings}
              onUpdateThreshold={(cat, minLikes) =>
                setThresholds((prev) =>
                  prev.map((t) => (t.category === cat ? { ...t, minLikes } : t))
                )
              }
              xAccountStatus={xAccountStatus}
              xApiUsage={xApiUsage}
              loadingUsage={loadingUsage}
              onRefreshUsage={() => void handleRefreshUsage()}
              apiReadsCount={budget?.used ?? 0}
              apiSpendUsd={budget?.spentUsd ?? 0}
              onXAccountConnected={(username) =>
                setXAccountStatus((prev) => ({
                  configured: prev?.configured ?? true,
                  hasConsumerKey: prev?.hasConsumerKey ?? true,
                  canPost: true,
                  connectedUsername: username,
                }))
              }
              onNotify={notify}
            />
          )}
        </div>
      </main>

      <PostDrawer
        post={drawerPost}
        allPosts={posts}
        actor={actor}
        teamMembers={teamMembers}
        accounts={CONNECTED_ACCOUNTS}
        adminSettings={adminSettings}
        draftText={currentDrawerDraft.text}
        selectedAccount={currentDrawerDraft.account}
        nowMs={nowMs}
        onClose={() => setDrawerPostId(null)}
        onChangeDraftText={(text) =>
          drawerPost &&
          setDrafts((prev) => ({
            ...prev,
            [drawerPost.id]: { ...getDraft(drawerPost), text },
          }))
        }
        onChangeAccount={(account) =>
          drawerPost &&
          setDrafts((prev) => ({
            ...prev,
            [drawerPost.id]: { ...getDraft(drawerPost), account },
          }))
        }
        onClaim={handleClaim}
        onRelease={handleRelease}
        onSubmitForApproval={handleSubmitForApproval}
        onApproveAndPost={handleApproveAndPost}
        onRejectDraft={handleRejectDraft}
        ai={aiStatus}
        generatingSuggestions={drawerPost ? generatingIds.has(drawerPost.id) : false}
        onGenerateSuggestions={(id) => void handleGenerateSuggestions(id)}
      />

      {/* ⌘K Command Palette */}
      <ModalDialog
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        titleId="cmd-title"
      >
        <h1 id="cmd-title" style={{ margin: '0 0 10px', fontSize: 16 }}>
          Ask Echo / Quick Search (⌘K)
        </h1>
        <div style={{ position: 'relative', marginBottom: 12 }}>
          <Search
            size={14}
            style={{ position: 'absolute', left: 12, top: 12, color: 'var(--muted)' }}
          />
          <input
            autoFocus
            className="reply-textarea"
            style={{ minHeight: 38, paddingLeft: 34 }}
            placeholder="Search posts, @handles, or topics..."
            value={cmdQuery}
            onChange={(e) => setCmdQuery(e.target.value)}
          />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
          {cmdMatches.map((p) => (
            <button
              key={p.id}
              type="button"
              className="ai-chip"
              onClick={() => {
                setDrawerPostId(p.id);
                setCmdOpen(false);
              }}
            >
              <strong>{p.authorName}</strong> ({p.handle}){' '}
              {(p.priority === 'High' || p.source === 'Watchlist') && (
                <span style={{ color: 'var(--coral)', fontWeight: 700 }}>· HIGH PRIORITY</span>
              )}
              <div style={{ fontSize: 11.5, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {p.text}
              </div>
            </button>
          ))}
        </div>
      </ModalDialog>

      {/* Add Post Modal */}
      <ModalDialog
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        titleId="add-post-title"
      >
        <h1 id="add-post-title" style={{ margin: '0 0 12px', fontSize: 17 }}>
          Add Viral Post Link
        </h1>
        <form onSubmit={(e) => void handleAddPost(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input
            className="reply-textarea"
            style={{ minHeight: 38 }}
            placeholder="Author name (e.g. Pieter Levels)"
            value={newAuthor}
            onChange={(e) => setNewAuthor(e.target.value)}
            required
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <input
              className="reply-textarea"
              style={{ minHeight: 38 }}
              placeholder="@handle"
              value={newHandle}
              onChange={(e) => setNewHandle(e.target.value)}
            />
            <select
              className="btn"
              value={newTopic}
              onChange={(e) => setNewTopic(e.target.value as TopicCategory)}
            >
              <option value="Vibe coding">Vibe coding</option>
              <option value="AI & data">AI &amp; data</option>
              <option value="Multimodal AI">Multimodal AI</option>
              <option value="Uncensored AI">Uncensored AI</option>
              <option value="Web3">Web3</option>
            </select>
          </div>
          <input
            className="reply-textarea"
            style={{ minHeight: 38 }}
            placeholder="Tweet URL (https://x.com/...)"
            value={newUrl}
            onChange={(e) => setNewUrl(e.target.value)}
          />
          <textarea
            className="reply-textarea"
            placeholder="Paste post text..."
            value={newText}
            onChange={(e) => setNewText(e.target.value)}
            required
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button type="button" className="btn" onClick={() => setAddModalOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn coral">
              Add to Feed
            </button>
          </div>
        </form>
      </ModalDialog>

      {toast && (
        <div className="toast-banner" role="status" aria-live="polite">
          <Check size={15} style={{ color: 'var(--coral)' }} />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}

export default App;
