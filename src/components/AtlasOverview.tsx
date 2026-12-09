import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ExternalLink,
  Eye,
  Heart,
  MessageCircle,
  Plus,
  RefreshCw,
  Repeat2,
  Sparkles,
} from 'lucide-react';
import {
  AdminSettings,
  NavPage,
  TeamMember,
  TweetPost,
} from '../types';
import { formatCompactNumber } from '../utils/replyHelpers';
import { DotMatrixNumber } from './DotMatrixNumber';

interface AtlasOverviewProps {
  posts: TweetPost[];
  actor: TeamMember;
  teamMembers: TeamMember[];
  adminSettings: AdminSettings;
  onNavigate: (page: NavPage) => void;
  onOpenPost: (postId: number) => void;
  onOpenCommandPalette: () => void;
  onOpenAddModal: () => void;
  onFetchLivePosts: () => void;
  isFetchingLive: boolean;
  autoRefreshEnabled: boolean;
  onToggleAutoRefresh: () => void;
  lastSyncedLabel: string;
  onClaim: (id: number) => void;
  onRelease: (id: number) => void;
  onApproveAndPost: (id: number, text: string) => void;
}

export const AtlasOverview: React.FC<AtlasOverviewProps> = ({
  posts,
  actor,
  teamMembers,
  adminSettings,
  onNavigate,
  onOpenPost,
  onOpenCommandPalette,
  onOpenAddModal,
  onFetchLivePosts,
  isFetchingLive,
  autoRefreshEnabled,
  onToggleAutoRefresh,
  lastSyncedLabel,
  onClaim,
  onRelease,
  onApproveAndPost,
}) => {
  const [openDropdownId, setOpenDropdownId] = useState<number | null>(null);
  const [topicFilter, setTopicFilter] = useState<string>('All');

  useEffect(() => {
    if (openDropdownId === null) return;
    const onDown = () => setOpenDropdownId(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenDropdownId(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openDropdownId]);

  const visiblePosts =
    topicFilter === 'All'
      ? posts
      : posts.filter((p) => p.categories.includes(topicFilter as TweetPost['categories'][number]));

  const pendingPosts = posts.filter((p) => p.status === 'Pending approval');
  const topPending = pendingPosts[0] || null;
  const repliedCount = posts.filter(
    (p) =>
      p.status === 'Replied' &&
      (!p.proofUrl || !p.proofUrl.includes('/intent/tweet'))
  ).length;
  const unclaimedCount = posts.filter((p) => p.status === 'New').length;

  const canApproveTop = Boolean(topPending && actor.role === 'Admin');

  return (
    <div className="atlas-grid">
      {/* TOP STATS & BRIEF SECTION */}
      <div className="atlas-row-1" style={{ gridTemplateColumns: '1.45fr 1fr 0.72fr 0.72fr' }}>
        <section className="atlas-card brief-card" aria-label="Team brief">
          <div className="atlas-card-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="orb-icon coral" aria-hidden="true">✦</span>
              <div>
                <div style={{ fontWeight: 700, fontSize: 13.5 }}>Echo Brief</div>
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  {posts.length} viral posts · {unclaimedCount} unclaimed
                </div>
              </div>
            </div>
            <button
              type="button"
              className="atlas-pill-btn"
              onClick={onOpenCommandPalette}
            >
              <Sparkles size={13} style={{ color: '#8b5cf6' }} /> Talk to Echo
            </button>
          </div>

          <p className="atlas-brief-text" style={{ fontSize: 16, marginBottom: 14 }}>
            {unclaimedCount} new viral threads need a reply today. {repliedCount} posted from{' '}
            <strong>@company_official</strong>, and {pendingPosts.length} waiting for approval.
          </p>

          <div className="atlas-brief-foot">
            <button
              type="button"
              className="btn dark"
              style={{ borderRadius: 999, padding: '6px 13px', fontSize: 12 }}
              onClick={onOpenAddModal}
            >
              <Plus size={13} /> Add Tweet Link
            </button>
            <button
              type="button"
              className="btn"
              style={{ borderRadius: 999, padding: '6px 13px', fontSize: 12 }}
              onClick={onFetchLivePosts}
              disabled={isFetchingLive}
            >
              <RefreshCw size={13} className={isFetchingLive ? 'spin-icon' : ''} />
              {isFetchingLive ? 'Syncing X...' : 'Sync X Feed'}
            </button>
            <button
              type="button"
              className={`btn ${autoRefreshEnabled ? 'dark' : ''}`}
              style={{ borderRadius: 999, padding: '6px 12px', fontSize: 11.5 }}
              onClick={onToggleAutoRefresh}
              title="Automatically fetch new viral X posts every 5 minutes (each fetch uses X reads from the daily budget)"
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: autoRefreshEnabled ? '#22c55e' : '#9ca3af',
                  display: 'inline-block',
                }}
              />
              {autoRefreshEnabled ? 'Live 5m' : 'Auto Off'} · {lastSyncedLabel}
            </button>
            <button
              type="button"
              className="atlas-link-btn"
              onClick={() => onNavigate('Feed')}
            >
              Open full table <ArrowRight size={13} />
            </button>
          </div>
        </section>

        <section className="atlas-card approval-card" aria-label="Needs your approval">
          <div className="atlas-card-head" style={{ marginBottom: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontWeight: 700, fontSize: 13.5 }}>Needs approval</span>
              <span className="atlas-count-pill">{pendingPosts.length}</span>
            </div>
            <button
              type="button"
              className="atlas-link-btn"
              onClick={() => onNavigate('Approval Queue')}
            >
              View all
            </button>
          </div>

          {topPending ? (
            <>
              <div className="approval-inner" style={{ padding: '10px 12px' }}>
                <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 4 }}>
                  Reply to {topPending.handle} · {topPending.source}
                </div>
                <div className="approval-quote">&ldquo;{topPending.draftText}&rdquo;</div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 10 }}>
                <button
                  type="button"
                  className="btn dark"
                  style={{ borderRadius: 999, justifyContent: 'center', padding: '6px 10px' }}
                  disabled={!canApproveTop || adminSettings.pauseAllPosting}
                  onClick={() => onApproveAndPost(topPending.id, topPending.draftText || '')}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ borderRadius: 999, justifyContent: 'center', padding: '6px 10px' }}
                  onClick={() => onOpenPost(topPending.id)}
                >
                  Review
                </button>
              </div>
            </>
          ) : (
            <div style={{ padding: 18, textAlign: 'center', color: 'var(--muted)', fontSize: 12.5 }}>
              All drafts reviewed!
            </div>
          )}
        </section>

        <div
          className="atlas-metric-card green"
          style={{ minHeight: 165, padding: 15 }}
          onClick={() => onNavigate('Feed')}
          role="button"
          tabIndex={0}
        >
          <div className="metric-top-row">
            <span className="metric-pill-tag">Collected</span>
            <span className="metric-arrow-btn"><ArrowUpRight size={13} /></span>
          </div>
          <DotMatrixNumber value={String(posts.length).padStart(2, '0')} />
          <div className="metric-sub-row">
            <span>+{unclaimedCount} new</span>
          </div>
          <div className="ruler-ticks" aria-hidden="true" />
        </div>

        <div
          className="atlas-metric-card coral"
          style={{ minHeight: 165, padding: 15 }}
          onClick={() => onNavigate('Posted Links')}
          role="button"
          tabIndex={0}
        >
          <div className="metric-top-row">
            <span className="metric-pill-tag">Posted</span>
            <span className="metric-arrow-btn"><ArrowUpRight size={13} /></span>
          </div>
          <DotMatrixNumber value={String(repliedCount).padStart(2, '0')} />
          <div className="metric-sub-row">
            <span>{pendingPosts.length} pending</span>
          </div>
          <div className="ruler-ticks" aria-hidden="true" />
        </div>
      </div>

      {/* FULL-WIDTH TRENDING TWEET LINKS SECTION (Click any tweet to open side drawer) */}
      <section className="atlas-card" style={{ padding: 18 }} aria-label="Trending tweet links">
        <div className="atlas-card-head" style={{ marginBottom: 14, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 750, fontSize: 16 }}>
              Trending Tweet Links ({visiblePosts.length})
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
              Click any tweet to open its reply workspace, AI suggestions, and approval options in the side panel
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {['All', 'Vibe coding', 'AI & data', 'Multimodal AI', 'Uncensored AI', 'Web3'].map(
              (t) => (
                <button
                  key={t}
                  type="button"
                  className={`comment-type-pill ${topicFilter === t ? 'active' : ''}`}
                  onClick={() => setTopicFilter(t)}
                >
                  {t}
                </button>
              )
            )}
            <button
              type="button"
              className="atlas-pill-btn"
              onClick={() => onNavigate('Feed')}
            >
              Table view
            </button>
          </div>
        </div>

        <div className="cards-grid" style={{ padding: 0 }}>
          {visiblePosts.map((post) => {
            const postOwner = post.ownerId !== null ? teamMembers.find((m) => m.id === post.ownerId) || null : null;
            return (
              <article
                key={post.id}
                className="x-card"
                style={{ padding: '15px 16px', display: 'flex', flexDirection: 'column' }}
                onClick={() => onOpenPost(post.id)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8 }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {post.categories.map((c) => (
                      <span key={c} className="cat-pill">{c}</span>
                    ))}
                    <span
                      className={`status-pill ${
                        post.status === 'Replied'
                          ? 'replied'
                          : post.status === 'Pending approval'
                          ? 'pending'
                          : post.status === 'Claimed'
                          ? 'claimed'
                          : 'new'
                      }`}
                    >
                      {post.status}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--coral)', whiteSpace: 'nowrap' }}>
                    {(post.priority === 'High' || post.source === 'Watchlist') ? 'HIGH PRIORITY · ' : ''}▲ {post.momentum}/m
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 10 }}>
                  <div className="actor-avatar" style={{ background: '#14161a' }}>
                    {post.initials}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>{post.authorName}</div>
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                      {post.handle} · {post.timeAgo}
                    </div>
                  </div>
                  <a
                    href={post.tweetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn"
                    style={{ marginLeft: 'auto', padding: '4px 10px', fontSize: 11.5, textDecoration: 'none' }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    𝕏 Link <ExternalLink size={11} />
                  </a>
                </div>

                <p style={{ margin: '0 0 14px', fontSize: 13.5, lineHeight: 1.55, flex: 1 }}>
                  {post.text}
                </p>

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 12,
                    color: 'var(--muted)',
                    borderTop: '1px solid var(--line)',
                    paddingTop: 10,
                  }}
                >
                  <div style={{ display: 'flex', gap: 12 }}>
                    <span><MessageCircle size={12} style={{ verticalAlign: '-2px' }} /> {post.replies}</span>
                    <span><Repeat2 size={12} style={{ verticalAlign: '-2px' }} /> {post.reposts}</span>
                    <span><Heart size={12} style={{ verticalAlign: '-2px' }} /> {formatCompactNumber(post.likes)}</span>
                    <span><Eye size={12} style={{ verticalAlign: '-2px' }} /> {formatCompactNumber(post.views)}</span>
                  </div>

                  <div
                    className="assignee-dropdown-wrap"
                    onClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className="assignee-dropdown-btn"
                      aria-expanded={openDropdownId === post.id}
                      onClick={() =>
                        setOpenDropdownId((prev) => (prev === post.id ? null : post.id))
                      }
                    >
                      {postOwner ? (
                        <>
                          <span
                            className="actor-avatar"
                            style={{
                              width: 18,
                              height: 18,
                              fontSize: 9,
                              background: postOwner.avatarColor,
                            }}
                          >
                            {postOwner.initials}
                          </span>
                          <span>{postOwner.name}</span>
                        </>
                      ) : (
                        <span>Unclaimed</span>
                      )}
                      <ChevronDown size={12} />
                    </button>

                    {openDropdownId === post.id && (
                      <div className="assignee-dropdown-menu" role="region" aria-label="Tweet assignee details">
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                          CHOSEN BY / STATUS
                        </div>
                        {postOwner ? (
                          <div className="assignee-menu-row" style={{ background: 'var(--surface-subtle)' }}>
                            <span
                              className="actor-avatar"
                              style={{ width: 26, height: 26, fontSize: 10, background: postOwner.avatarColor }}
                            >
                              {postOwner.initials}
                            </span>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ fontWeight: 700, color: 'var(--ink)' }}>{postOwner.name}</div>
                              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                                {postOwner.roleTitle} · {post.status}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div style={{ fontSize: 12, color: 'var(--muted)', padding: '4px 2px 8px' }}>
                            No team member has chosen this tweet yet.
                          </div>
                        )}

                        {post.approverId !== undefined && (
                          <div style={{ fontSize: 11.5, color: 'var(--green)', padding: '6px 4px 0', fontWeight: 600 }}>
                            Approved by {teamMembers.find((m) => m.id === post.approverId)?.name}
                          </div>
                        )}

                        <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                          {post.status === 'New' && (
                            <button
                              type="button"
                              className="btn dark"
                              style={{ flex: 1, justifyContent: 'center', padding: '5px 8px', fontSize: 11.5 }}
                              onClick={() => {
                                onClaim(post.id);
                                setOpenDropdownId(null);
                              }}
                            >
                              Claim for me
                            </button>
                          )}
                          {post.status === 'Claimed' && post.ownerId === actor.id && (
                            <button
                              type="button"
                              className="btn"
                              style={{ flex: 1, justifyContent: 'center', padding: '5px 8px', fontSize: 11.5 }}
                              onClick={() => {
                                onRelease(post.id);
                                setOpenDropdownId(null);
                              }}
                            >
                              Release
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn"
                            style={{ flex: 1, justifyContent: 'center', padding: '5px 8px', fontSize: 11.5 }}
                            onClick={() => {
                              setOpenDropdownId(null);
                              onOpenPost(post.id);
                            }}
                          >
                            Open panel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
};
