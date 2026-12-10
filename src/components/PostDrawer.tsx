import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  Lock,
  RefreshCw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AdminSettings,
  ConnectedAccount,
  TeamMember,
  TweetPost,
} from '../types';
import { AiStatus } from '../utils/engineClient';
import {
  containsUrl,
  findSimilarReply,
  formatCompactNumber,
  formatCountdown,
} from '../utils/replyHelpers';

const COMMENT_TYPES = [
  {
    id: 'insight',
    label: 'Technical Insight',
    starter: 'In production, we saw the biggest win by pairing this with ',
  },
  {
    id: 'question',
    label: 'Ask Question',
    starter: 'Curious how you are handling edge cases here—are you seeing ',
  },
  {
    id: 'expand',
    label: 'Agree & Expand',
    starter: 'Spot on. Another piece that makes a huge difference is ',
  },
  {
    id: 'data',
    label: 'Benchmark / Data',
    starter: 'Our benchmarks showed a ~40% latency drop when ',
  },
  {
    id: 'followup',
    label: 'Follow-up Reply',
    starter: 'Adding a quick follow-up to our earlier note: ',
  },
] as const;

interface PostDrawerProps {
  post: TweetPost | null;
  allPosts: TweetPost[];
  actor: TeamMember;
  teamMembers: TeamMember[];
  accounts: ConnectedAccount[];
  adminSettings: AdminSettings;
  draftText: string;
  selectedAccount: string;
  nowMs: number;
  onClose: () => void;
  onChangeDraftText: (text: string) => void;
  onChangeAccount: (acc: string) => void;
  onClaim: (id: number) => void;
  onRelease: (id: number) => void;
  onSubmitForApproval: (id: number) => void;
  onApproveAndPost: (id: number, finalText: string) => void;
  onRejectDraft: (id: number, reason: string) => void;
  /** Claude reply suggestions */
  ai?: AiStatus | null;
  generatingSuggestions?: boolean;
  onGenerateSuggestions?: (id: number) => void;
}

export const PostDrawer: React.FC<PostDrawerProps> = ({
  post,
  allPosts,
  actor,
  teamMembers,
  accounts,
  adminSettings,
  draftText,
  selectedAccount,
  nowMs,
  onClose,
  onChangeDraftText,
  onChangeAccount,
  onClaim,
  onRelease,
  onSubmitForApproval,
  onApproveAndPost,
  onRejectDraft,
  ai = null,
  generatingSuggestions = false,
  onGenerateSuggestions,
}) => {
  const [rejectReason, setRejectReason] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [commentType, setCommentType] = useState<string>('insight');
  const [followupText, setFollowupText] = useState('');

  useEffect(() => {
    if (!post) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [post, onClose]);

  if (!post) return null;

  const authorizedAccounts = accounts.filter(
    (a) => a.connected && a.authorizedUserIds.includes(actor.id)
  );
  const owner = post.ownerId !== null ? teamMembers.find((m) => m.id === post.ownerId) || null : null;
  const mine = post.ownerId === actor.id;
  const lockedByOther =
    post.status === 'Claimed' && post.ownerId !== null && !mine;
  const canApprove = actor.role === 'Admin';

  const currentText =
    post.status === 'Pending approval' ? post.draftText || draftText : draftText;
  const similarPost = findSimilarReply(post, currentText, allPosts);
  const hasUrl = containsUrl(currentText);

  const handleSelectCommentType = (
    typeId: string,
    starter: string,
    isFollowup = false
  ) => {
    setCommentType(typeId);
    if (isFollowup) {
      if (!followupText.trim()) setFollowupText(starter);
    } else if (!draftText.trim() || COMMENT_TYPES.some((t) => draftText === t.starter)) {
      onChangeDraftText(starter);
    }
  };

  return (
    <div
      className="drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-panel" role="dialog" aria-label="Post details and reply composer">
        <div className="drawer-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <strong>Post #{post.id}</strong>
            <span className="status-pill pending">{post.status}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <a
              href={post.tweetUrl}
              target="_blank"
              rel="noreferrer"
              className="btn"
              style={{ padding: '5px 10px', fontSize: 12, textDecoration: 'none' }}
            >
              Open on X <ExternalLink size={12} />
            </a>
            <button
              type="button"
              className="btn"
              style={{ padding: 6 }}
              onClick={onClose}
              aria-label="Close drawer"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="drawer-body">
          {/* Native X Post Preview */}
          <div
            style={{
              border: '1px solid var(--line)',
              borderRadius: 14,
              padding: 14,
              background: 'var(--surface-subtle)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <div className="actor-avatar" style={{ background: 'var(--dark)' }}>
                {post.initials}
              </div>
              <div>
                <div style={{ fontWeight: 700 }}>{post.authorName}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {post.handle} · {post.timestampLabel}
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
            <p style={{ margin: '0 0 10px', fontSize: 13.5, lineHeight: 1.55 }}>
              {post.text}
            </p>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              {formatCompactNumber(post.likes)} Likes ·{' '}
              {formatCompactNumber(post.reposts)} Reposts ·{' '}
              {formatCompactNumber(post.views)} Views
            </div>
          </div>

          {/* Why it's viral + AI Brand Voice Suggestions */}
          <div
            style={{
              border: '1px solid #ffd5c8',
              background: 'var(--coral-soft)',
              borderRadius: 12,
              padding: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#b9380f', flex: 1 }}>
                <Sparkles size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />
                Reply suggestions from Claude (brand voice)
              </div>
              {onGenerateSuggestions && ai?.configured && (
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '3px 9px', fontSize: 11.5 }}
                  onClick={() => onGenerateSuggestions(post.id)}
                  disabled={generatingSuggestions || post.aiStatus === 'working'}
                  title={`Write 3 new replies (${ai.usage.generations}/${ai.usage.limit} runs used today)`}
                >
                  <RefreshCw size={11} className={generatingSuggestions ? 'spin-icon' : ''} />
                  {generatingSuggestions || post.aiStatus === 'working'
                    ? 'Writing…'
                    : post.aiSuggestions.length
                      ? 'New suggestions'
                      : 'Write suggestions'}
                </button>
              )}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--ink-secondary)', marginBottom: 8 }}>
              {post.why}
            </div>
            {post.scoreReasons && post.scoreReasons.length > 0 && post.viralChance !== null && post.viralChance !== undefined && (
              <div style={{ fontSize: 12, color: 'var(--ink-secondary)', marginBottom: 8 }}>
                <strong>Viral chance {Math.round(post.viralChance * 100)}%:</strong>{' '}
                {post.scoreReasons
                  .filter((r) => r.impact > 0)
                  .map((r) => r.label)
                  .join(' · ') || 'no strong signals yet'}
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {post.aiSuggestions.length === 0 && (
                <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                  {generatingSuggestions || post.aiStatus === 'working'
                    ? 'Claude is writing three replies for this post…'
                    : post.aiStatus === 'error'
                      ? `Could not write suggestions: ${post.aiError || 'unknown error'}`
                      : ai && !ai.configured
                        ? ai.provider === 'cli'
                          ? 'The Claude CLI was not found on the server. Install Claude Code there and log in.'
                          : 'Claude is not set up yet: add ANTHROPIC_API_KEY to the server’s .env to get suggestions here.'
                        : 'No suggestions yet.'}
                </div>
              )}
              {post.aiSuggestions.map((s, idx) => (
                <button
                  key={`${post.aiGeneratedAt || ''}-${idx}`}
                  type="button"
                  className="ai-chip"
                  onClick={() =>
                    post.status === 'Replied'
                      ? setFollowupText(s)
                      : onChangeDraftText(s)
                  }
                >
                  + Use {post.aiStyles?.[idx] ? post.aiStyles[idx].toLowerCase() : `suggestion ${idx + 1}`}: &ldquo;{s}&rdquo;
                  <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--muted)' }}>{s.length}/280</span>
                </button>
              ))}
              {post.aiGeneratedAt && (
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                  Written by {post.aiModel || 'Claude'} · {new Date(post.aiGeneratedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                  {' '}· always read before posting
                </span>
              )}
            </div>
          </div>

          {/* Status-based Action Area */}
          {post.status === 'Replied' ? (
            <>
              <div
                style={{
                  border: '1px solid #bbf7d0',
                  background: 'var(--green-soft)',
                  borderRadius: 12,
                  padding: 14,
                }}
              >
                <div style={{ fontWeight: 700, color: 'var(--green)', marginBottom: 6 }}>
                  ✓ Posted via {post.replyAccount} ({post.lane})
                </div>
                <p style={{ margin: '0 0 8px', fontSize: 13 }}>{post.draftText}</p>
                <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                  Drafted by <strong>{owner?.name}</strong> · Approved by{' '}
                  <strong>{teamMembers.find((m) => m.id === (post.approverId ?? 0))?.name}</strong> · {post.doneTime}
                </div>
                {(post.checkin1h || post.checkin24h) && (
                  <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid #bbf7d0', fontSize: 12 }}>
                    <div>1h Check-in: <strong>{post.checkin1h}</strong></div>
                    <div>24h Check-in: <strong>{post.checkin24h}</strong></div>
                  </div>
                )}
                {post.proofUrl && (
                  <a
                    href={post.proofUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginTop: 8, fontSize: 12, fontWeight: 700, color: 'var(--green)' }}
                  >
                    View live reply on X <ArrowUpRight size={13} />
                  </a>
                )}
              </div>

              {/* Comment Type Options & Follow-up Composer even on Replied posts */}
              <div
                style={{
                  border: '1px solid var(--line)',
                  borderRadius: 12,
                  padding: 14,
                }}
              >
                <strong style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>
                  Comment Type Options (Follow-up)
                </strong>
                <div className="comment-type-bar" role="group" aria-label="Comment type options">
                  {COMMENT_TYPES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`comment-type-pill ${commentType === t.id ? 'active' : ''}`}
                      onClick={() => handleSelectCommentType(t.id, t.starter, true)}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <textarea
                  className="reply-textarea"
                  maxLength={280}
                  placeholder="Write a follow-up comment in this style..."
                  value={followupText}
                  onChange={(e) => setFollowupText(e.target.value)}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    {followupText.length}/280
                  </span>
                  <button
                    type="button"
                    className="btn coral"
                    disabled={!followupText.trim() || adminSettings.pauseAllPosting}
                    onClick={() => {
                      onChangeDraftText(followupText);
                      onSubmitForApproval(post.id);
                      setFollowupText('');
                    }}
                  >
                    <Send size={13} /> Queue Follow-up
                  </button>
                </div>
              </div>
            </>
          ) : post.status === 'Pending approval' ? (
            <div
              style={{
                border: '1px solid var(--line)',
                borderRadius: 12,
                padding: 14,
              }}
            >
              <div style={{ fontWeight: 700, marginBottom: 6 }}>
                Pending Approver Review (Drafted by {owner?.name})
              </div>
              <p
                style={{
                  background: 'var(--surface-subtle)',
                  padding: 10,
                  borderRadius: 8,
                  fontSize: 13,
                  margin: '0 0 12px',
                }}
              >
                {post.draftText}
              </p>

              {canApprove ? (
                <>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn coral"
                      disabled={adminSettings.pauseAllPosting}
                      onClick={() => onApproveAndPost(post.id, post.draftText || '')}
                    >
                      <Send size={13} /> Approve &amp; Post ({post.eligibleForApi ? 'API' : 'X Hand-off'})
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setShowRejectBox((v) => !v)}
                    >
                      Reject with reason
                    </button>
                  </div>
                  {showRejectBox && (
                    <div style={{ marginTop: 10 }}>
                      <input
                        className="reply-textarea"
                        style={{ minHeight: 40 }}
                        placeholder="Reason for rejection..."
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn dark"
                        style={{ marginTop: 8 }}
                        onClick={() => {
                          onRejectDraft(post.id, rejectReason || 'Needs revision');
                          setRejectReason('');
                          setShowRejectBox(false);
                        }}
                      >
                        Confirm Rejection
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {post.ownerId === actor.id
                    ? 'Security rule: You cannot approve your own draft. Switch to CTO / Approver to review.'
                    : 'Waiting for an Approver (CTO / Founder) to review and publish.'}
                </div>
              )}
            </div>
          ) : (
            <div
              style={{
                border: '1px solid var(--line)',
                borderRadius: 12,
                padding: 14,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <strong style={{ fontSize: 13 }}>Reply Composer &amp; Comment Type</strong>
                {post.status === 'New' ? (
                  <button type="button" className="btn" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => onClaim(post.id)}>
                    Claim (15m lock)
                  </button>
                ) : mine ? (
                  <button type="button" className="btn" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => onRelease(post.id)}>
                    Release lock
                  </button>
                ) : null}
              </div>

              <div className="comment-type-bar" role="group" aria-label="Comment type options">
                {COMMENT_TYPES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`comment-type-pill ${commentType === t.id ? 'active' : ''}`}
                    disabled={lockedByOther}
                    onClick={() => handleSelectCommentType(t.id, t.starter, false)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {post.rejectionReason && (
                <div style={{ fontSize: 12, color: 'var(--red)', marginBottom: 8 }}>
                  Rejected: {post.rejectionReason}
                </div>
              )}

              <select
                aria-label="Select company X account"
                className="btn"
                style={{ width: '100%', marginBottom: 8 }}
                disabled={lockedByOther}
                value={selectedAccount}
                onChange={(e) => onChangeAccount(e.target.value)}
              >
                {authorizedAccounts.map((acc) => (
                  <option key={acc.id} value={acc.name}>
                    {acc.name} ({acc.repliesToday}/{acc.dailyCap} today · {acc.tokenHealth})
                  </option>
                ))}
              </select>

              <textarea
                className="reply-textarea"
                maxLength={280}
                disabled={lockedByOther}
                placeholder="Write a helpful reply in our brand voice..."
                value={draftText}
                onChange={(e) => onChangeDraftText(e.target.value)}
              />

              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--muted)', marginTop: 6 }}>
                <span>
                  {lockedByOther ? (
                    <><Lock size={11} style={{ verticalAlign: '-1px' }} /> Locked by {owner?.name} ({formatCountdown(post.lockUntil - nowMs)})</>
                  ) : post.status === 'Claimed' ? (
                    <><Clock size={11} style={{ verticalAlign: '-1px' }} /> Your lock expires in {formatCountdown(post.lockUntil - nowMs)}</>
                  ) : (
                    'Mandatory approval required before posting'
                  )}
                </span>
                <span>{draftText.length}/280</span>
              </div>

              {draftText.trim() && (
                <div style={{ marginTop: 8, fontSize: 12 }}>
                  {similarPost ? (
                    <div style={{ color: 'var(--red)', display: 'flex', gap: 5, alignItems: 'center' }}>
                      <AlertTriangle size={13} /> Too similar to published reply on #{similarPost.id}.
                    </div>
                  ) : (
                    <div style={{ color: 'var(--green)', display: 'flex', gap: 5, alignItems: 'center' }}>
                      <CheckCircle2 size={13} /> Original phrasing verified
                    </div>
                  )}
                  {hasUrl && (
                    <div style={{ color: 'var(--amber)', display: 'flex', gap: 5, alignItems: 'center', marginTop: 4 }}>
                      <AlertTriangle size={13} /> Link warning: API replies with URLs cost $0.20 instead of $0.015.
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
                <button
                  type="button"
                  className="btn coral"
                  disabled={lockedByOther || !draftText.trim() || !!similarPost || adminSettings.pauseAllPosting}
                  onClick={() => onSubmitForApproval(post.id)}
                >
                  <Send size={13} /> Submit for Approval
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
