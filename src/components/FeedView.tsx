import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Bookmark,
  ChevronDown,
  ExternalLink,
  Eye,
  Heart,
  LayoutGrid,
  MessageCircle,
  Plus,
  RefreshCw,
  Repeat2,
  Table2,
  X,
} from 'lucide-react';
import {
  SortOption,
  StatusFilter,
  TeamMember,
  TopicCategory,
  TweetPost,
  ViewMode,
} from '../types';
import { formatCompactNumber } from '../utils/replyHelpers';

interface FeedViewProps {
  posts: TweetPost[];
  filteredPosts: TweetPost[];
  teamMembers: TeamMember[];
  showStats: boolean;
  onToggleStats: () => void;
  viewMode: ViewMode;
  onChangeViewMode: (m: ViewMode) => void;
  statusFilter: StatusFilter;
  onChangeStatusFilter: (s: StatusFilter) => void;
  selectedTopic: TopicCategory | 'All';
  onChangeTopic: (t: TopicCategory | 'All') => void;
  sortBy: SortOption;
  onChangeSort: (s: SortOption) => void;
  /** Posts at or above this predicted chance (0..1) count as "Likely viral". */
  viralThreshold?: number;
  selectedRowIds: Set<number>;
  onToggleRowCheck: (id: number) => void;
  onClearChecked: () => void;
  onBulkClaim: () => void;
  onBulkBookmark: () => void;
  activePostId: number | null;
  onOpenPost: (id: number) => void;
  onOpenAddModal: () => void;
  onFetchLivePosts: () => void;
  isFetchingLive: boolean;
  searchTagQuery: string;
  onChangeSearchTagQuery: (q: string) => void;
  savedIds: Set<number>;
}

export const FeedView: React.FC<FeedViewProps> = ({
  posts,
  filteredPosts,
  teamMembers,
  showStats,
  onToggleStats,
  viewMode,
  onChangeViewMode,
  statusFilter,
  onChangeStatusFilter,
  selectedTopic,
  onChangeTopic,
  sortBy,
  onChangeSort,
  viralThreshold = 0.5,
  selectedRowIds,
  onToggleRowCheck,
  onClearChecked,
  onBulkClaim,
  onBulkBookmark,
  activePostId,
  onOpenPost,
  onOpenAddModal,
  onFetchLivePosts,
  isFetchingLive,
  searchTagQuery,
  onChangeSearchTagQuery,
  savedIds,
}) => {
  const [openDropdownId, setOpenDropdownId] = useState<number | null>(null);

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
  const newCount = posts.filter((p) => p.status === 'New').length;
  const likelyViralCount = posts.filter(
    (p) => (p.viralChance ?? 0) >= viralThreshold && p.status !== 'Replied'
  ).length;
  const inProgressCount = posts.filter(
    (p) => p.status === 'Claimed' || p.status === 'Approved' || p.status === 'Verifying'
  ).length;
  const pendingCount = posts.filter((p) => p.status === 'Pending approval').length;
  const repliedCount = posts.filter((p) => p.status === 'Replied').length;

  const statusPillClass = (status: TweetPost['status']) => {
    if (status === 'New') return 'new';
    if (status === 'Claimed' || status === 'Approved' || status === 'Verifying')
      return 'claimed';
    if (status === 'Pending approval') return 'pending';
    return 'replied';
  };

  return (
    <>
      {/* Uxerflow-style Action Toolbar */}
      <div className="action-toolbar">
        <div className="toolbar-left">
          <button
            type="button"
            className={`btn ${viewMode === 'table' ? 'dark' : ''}`}
            onClick={() => onChangeViewMode('table')}
          >
            <Table2 size={14} /> Table View
          </button>
          <button
            type="button"
            className={`btn ${viewMode === 'cards' ? 'dark' : ''}`}
            onClick={() => onChangeViewMode('cards')}
          >
            <LayoutGrid size={14} /> Card View
          </button>

          <select
            aria-label="Filter by topic category"
            className="btn"
            value={selectedTopic}
            onChange={(e) => onChangeTopic(e.target.value as TopicCategory | 'All')}
          >
            <option value="All">All Categories</option>
            <option value="Vibe coding">Vibe coding</option>
            <option value="AI & data">AI &amp; data</option>
            <option value="Multimodal AI">Multimodal AI</option>
            <option value="Uncensored AI">Uncensored AI</option>
            <option value="Web3">Web3</option>
          </select>

          <select
            aria-label="Sort posts"
            className="btn"
            value={sortBy}
            onChange={(e) => onChangeSort(e.target.value as SortOption)}
          >
            <option value="Viral chance">Sort: Viral chance</option>
            <option value="Relevance">Sort: Relevance</option>
            <option value="Fastest growing">Sort: Fastest growing</option>
            <option value="Latest">Sort: Latest</option>
          </select>

          <div className="toggle-wrap">
            <span>Show Statistics</span>
            <button
              type="button"
              role="switch"
              aria-checked={showStats}
              aria-label="Show Statistics"
              className={`switch-track ${showStats ? 'on' : ''}`}
              onClick={onToggleStats}
            >
              <span className="switch-thumb" />
            </button>
          </div>
        </div>

        <div className="toolbar-right" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            type="text"
            aria-label="Viral AI search tag"
            className="btn"
            style={{ width: 155, textAlign: 'left', fontWeight: 500, cursor: 'text' }}
            placeholder="Tag: uncensored ai"
            value={searchTagQuery}
            onChange={(e) => onChangeSearchTagQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onFetchLivePosts();
            }}
          />
          <button
            type="button"
            className="btn"
            onClick={onFetchLivePosts}
            disabled={isFetchingLive}
          >
            <RefreshCw size={14} className={isFetchingLive ? 'spin-icon' : ''} />
            {isFetchingLive ? 'Fetching X...' : 'Fetch Live X'}
          </button>
          <button type="button" className="btn dark" onClick={onOpenAddModal}>
            <Plus size={14} /> Add Post Link
          </button>
        </div>
      </div>

      {/* Collapsible 4-Card KPI Row (Finexy Coral Featured + Uxerflow Stats) */}
      <div className={`stats-collapse ${showStats ? '' : 'hidden'}`}>
        <div className="stats-collapse-inner">
          <div className="kpi-grid">
            <div className="kpi-card coral-featured">
              <div className="kpi-label">
                <span>Viral Posts Collected</span>
                <ArrowUpRight size={15} />
              </div>
              <div className="kpi-num">{posts.length}</div>
              <div className="kpi-trend">
                <span className="trend-pill">+18%</span>
                <span>from keyword &amp; watchlist</span>
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>Pending Approval</span>
                <ArrowUpRight size={15} />
              </div>
              <div className="kpi-num">{pendingCount}</div>
              <div className="kpi-trend">
                <span className="trend-pill">CTO / Approver</span>
                <span>mandatory review</span>
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>Unclaimed / Active</span>
                <ArrowUpRight size={15} />
              </div>
              <div className="kpi-num">
                {newCount} / {inProgressCount}
              </div>
              <div className="kpi-trend">
                <span>New vs. 15m claimed locks</span>
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>Replies Posted</span>
                <ArrowUpRight size={15} />
              </div>
              <div className="kpi-num">{repliedCount}</div>
              <div className="kpi-trend">
                <span className="trend-pill">Verified</span>
                <span>from @company_official</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Feed Shell */}
      <div className="feed-card-shell">
        <div className="feed-tabs-bar">
          <div className="tablist" role="tablist" aria-label="Post status tabs">
            {(
              [
                ['All', posts.length],
                ['Likely viral', likelyViralCount],
                ['Unclaimed', newCount],
                ['In progress', inProgressCount],
                ['Pending approval', pendingCount],
                ['Replied', repliedCount],
              ] as [StatusFilter, number][]
            ).map(([label, count]) => (
              <button
                key={label}
                type="button"
                role="tab"
                aria-selected={statusFilter === label}
                className="tab-btn"
                onClick={() => onChangeStatusFilter(label)}
              >
                <span>{label}</span>
                <span className="tab-badge">{count}</span>
              </button>
            ))}
          </div>

          <span style={{ fontSize: 12, color: 'var(--muted)' }}>
            Showing {filteredPosts.length} ranked posts
          </span>
        </div>

        {viewMode === 'table' ? (
          <div className="table-wrapper" tabIndex={0} role="region" aria-label="Ranked viral posts table">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 40 }}></th>
                  <th>Author &amp; Post</th>
                  <th>Topics</th>
                  <th>Source</th>
                  <th title="Engine's predicted chance this post goes viral">Viral chance</th>
                  <th>Velocity</th>
                  <th>Engagement</th>
                  <th>Status</th>
                  <th>Assignee</th>
                  <th>Link</th>
                </tr>
              </thead>
              <tbody>
                {filteredPosts.map((post) => {
                  const isChecked = selectedRowIds.has(post.id);
                  const owner =
                    post.ownerId !== null ? teamMembers.find((m) => m.id === post.ownerId) || null : null;
                  return (
                    <tr
                      key={post.id}
                      className={isChecked ? 'checked-row' : ''}
                      onClick={() => onOpenPost(post.id)}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${post.authorName}`}
                          checked={isChecked}
                          onChange={() => onToggleRowCheck(post.id)}
                          style={{ accentColor: 'var(--coral)', width: 15, height: 15, cursor: 'pointer' }}
                        />
                      </td>
                      <td style={{ maxWidth: 340 }}>
                        <div style={{ fontWeight: 700, fontSize: 13 }}>
                          {post.authorName}{' '}
                          <span style={{ fontWeight: 500, color: 'var(--muted)' }}>
                            {post.handle}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 12,
                            color: 'var(--ink-secondary)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {post.text}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {post.categories.map((cat) => (
                            <span key={cat} className="cat-pill">
                              {cat}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--muted)' }}>
                        <div>{post.source}</div>
                        {(post.priority === 'High' || post.source === 'Watchlist') && (
                          <span
                            className="status-pill new"
                            style={{ marginTop: 4, display: 'inline-block', fontSize: 10, padding: '2px 7px' }}
                          >
                            HIGH PRIORITY
                          </span>
                        )}
                      </td>
                      <td>
                        <ViralChance post={post} threshold={viralThreshold} />
                      </td>
                      <td>
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--coral)', display: 'block' }}>
                          ▲ {post.momentum}/m
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--muted)' }}>{post.timeAgo}</span>
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--ink-secondary)', whiteSpace: 'nowrap' }}>
                        {formatCompactNumber(post.likes)} ♥ ·{' '}
                        {formatCompactNumber(post.views)} views
                      </td>
                      <td>
                        <span className={`status-pill ${statusPillClass(post.status)}`}>
                          {post.status}
                        </span>
                      </td>
                      <td
                        style={{ fontSize: 12 }}
                        onClick={(e) => e.stopPropagation()}
                        onMouseDown={(e) => e.stopPropagation()}
                      >
                        <div className="assignee-dropdown-wrap">
                          <button
                            type="button"
                            className="assignee-dropdown-btn"
                            aria-expanded={openDropdownId === post.id}
                            onClick={() =>
                              setOpenDropdownId((prev) => (prev === post.id ? null : post.id))
                            }
                          >
                            {owner ? (
                              <>
                                <span
                                  className="actor-avatar"
                                  style={{ width: 18, height: 18, fontSize: 9, background: owner.avatarColor }}
                                >
                                  {owner.initials}
                                </span>
                                <span>{owner.name}</span>
                              </>
                            ) : (
                              <span>Unclaimed</span>
                            )}
                            <ChevronDown size={12} />
                          </button>

                          {openDropdownId === post.id && (
                            <div className="assignee-dropdown-menu" role="region" aria-label="Tweet assignee details">
                              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                                CHOSEN BY
                              </div>
                              {owner ? (
                                <div className="assignee-menu-row" style={{ background: 'var(--surface-subtle)' }}>
                                  <span
                                    className="actor-avatar"
                                    style={{ width: 26, height: 26, fontSize: 10, background: owner.avatarColor }}
                                  >
                                    {owner.initials}
                                  </span>
                                  <div>
                                    <div style={{ fontWeight: 700 }}>{owner.name}</div>
                                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                                      {owner.roleTitle} · {post.status}
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <div style={{ fontSize: 12, color: 'var(--muted)', padding: '2px 0 6px' }}>
                                  Nobody has chosen this tweet yet.
                                </div>
                              )}
                              {post.approverId !== undefined && (
                                <div style={{ fontSize: 11.5, color: 'var(--green)', paddingTop: 6, fontWeight: 600 }}>
                                  Approved by {teamMembers.find((m) => m.id === post.approverId)?.name}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <a
                            href={post.tweetUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="btn"
                            style={{ padding: '4px 9px', fontSize: 11.5, textDecoration: 'none' }}
                          >
                            𝕏 <ExternalLink size={11} />
                          </a>
                          {post.proofUrl && (
                            <a
                              href={post.proofUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="btn dark"
                              style={{ padding: '4px 9px', fontSize: 11.5, textDecoration: 'none' }}
                            >
                              Posted <ArrowUpRight size={11} />
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="cards-grid">
            {filteredPosts.map((post) => {
              const owner = post.ownerId !== null ? teamMembers.find((m) => m.id === post.ownerId) || null : null;
              return (
                <article
                  key={post.id}
                  className={`x-card ${activePostId === post.id ? 'selected' : ''}`}
                  onClick={() => onOpenPost(post.id)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {post.categories.map((c) => (
                        <span key={c} className="cat-pill">
                          {c}
                        </span>
                      ))}
                    </div>
                    <span className={`status-pill ${statusPillClass(post.status)}`}>
                      {post.status}
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 8 }}>
                    <div
                      className="actor-avatar"
                      style={{
                        background:
                          post.avatarTone === 'coral'
                            ? 'var(--coral)'
                            : post.avatarTone === 'emerald'
                              ? '#0f766e'
                              : post.avatarTone === 'indigo'
                                ? '#4f46e5'
                                : '#14161a',
                      }}
                    >
                      {post.initials}
                    </div>
                    <div>
                      <div style={{ fontWeight: 700 }}>{post.authorName}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                        {post.handle} · {post.timeAgo}
                      </div>
                    </div>
                    <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
                      {(post.priority === 'High' || post.source === 'Watchlist') && (
                        <span
                          className="status-pill new"
                          style={{ fontSize: 10, padding: '2px 7px', marginBottom: 3, display: 'inline-block' }}
                        >
                          HIGH PRIORITY
                        </span>
                      )}
                      <div style={{ fontSize: 11, color: 'var(--coral)', fontWeight: 600 }}>
                        ▲ {post.momentum}/min
                      </div>
                    </div>
                  </div>

                  <p style={{ margin: '0 0 12px', fontSize: 13 }}>{post.text}</p>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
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
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      {post.proofUrl && (
                        <a
                          href={post.proofUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          style={{ color: 'var(--coral)', fontWeight: 700, textDecoration: 'none' }}
                        >
                          Posted ↗
                        </a>
                      )}
                      {savedIds.has(post.id) && <Bookmark size={12} fill="currentColor" />}
                      {owner ? owner.name : 'Unclaimed'}
                    </span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Floating Bulk Action Bar (Uxerflow microinteraction) */}
      {selectedRowIds.size > 0 && (
        <div className="floating-bulk-bar" role="region" aria-label="Bulk actions">
          <strong style={{ fontSize: 12.5 }}>{selectedRowIds.size} Selected</strong>
          <button type="button" className="btn coral" style={{ padding: '6px 12px' }} onClick={onBulkClaim}>
            Claim Selected
          </button>
          <button type="button" className="btn" style={{ padding: '6px 12px' }} onClick={onBulkBookmark}>
            <Bookmark size={13} /> Save
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: 6, border: 0 }}
            aria-label="Clear selection"
            onClick={onClearChecked}
          >
            <X size={14} />
          </button>
        </div>
      )}
    </>
  );
};

/** Predicted viral chance with the reasons as a tooltip, and the real outcome once known. */
const ViralChance: React.FC<{ post: TweetPost; threshold: number }> = ({ post, threshold }) => {
  if (post.viralChance === null || post.viralChance === undefined) {
    return <span style={{ fontSize: 12, color: 'var(--muted)' }}>—</span>;
  }
  const pct = Math.round(post.viralChance * 100);
  const hot = post.viralChance >= threshold;
  const why = (post.scoreReasons || [])
    .map((r) => `${r.impact > 0 ? '▲' : '▼'} ${r.label}`)
    .join(' · ');
  return (
    <div title={why || undefined}>
      <span
        style={{
          fontSize: 12.5,
          fontWeight: 750,
          color: hot ? 'var(--coral)' : 'var(--ink-secondary)',
          display: 'block',
        }}
      >
        {hot ? '🔥 ' : ''}
        {pct}%
      </span>
      {post.isViral !== null && post.isViral !== undefined ? (
        <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>{post.isViral ? 'Went viral' : 'Did not go viral'}</span>
      ) : (
        post.starred && <span style={{ fontSize: 10.5, color: 'var(--coral)' }}>★ Starred</span>
      )}
    </div>
  );
};
