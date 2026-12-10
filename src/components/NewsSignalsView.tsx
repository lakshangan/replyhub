import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ExternalLink, Flame, Landmark, Plus, RefreshCw, Search, Trash2, X as XIcon } from 'lucide-react';
import { TweetPost } from '../types';
import { news, NewsSource, NewsStory } from '../utils/engineClient';

interface NewsSignalsViewProps {
  posts: TweetPost[];
  isAdmin: boolean;
  onOpenPost: (id: number) => void;
  onNotify: (msg: string) => void;
  onPostsChanged: () => void;
}

const KIND_LABEL: Record<NewsSource['kind'], string> = {
  rss: 'RSS feed',
  hn: 'Hacker News',
  gnews: 'Google News search',
  page: 'Web page (new links)',
};

function ago(iso: string | null): string {
  if (!iso) return 'never';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9$#.+-]+/)
      .map((w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
      .filter((w) => w.length >= 3)
  );
}

/** X posts we already have that are about this story (2+ of its top keywords). */
function relatedPosts(story: NewsStory, posts: TweetPost[]): TweetPost[] {
  const kws = story.keywords.slice(0, 6);
  if (kws.length < 2) return [];
  return posts
    .filter((p) => {
      const w = words(p.text);
      return kws.filter((k) => w.has(k)).length >= 2;
    })
    .sort((a, b) => (b.viralChance ?? 0) - (a.viralChance ?? 0))
    .slice(0, 3);
}

export const NewsSignalsView: React.FC<NewsSignalsViewProps> = ({ posts, isAdmin, onOpenPost, onNotify, onPostsChanged }) => {
  const [stories, setStories] = useState<NewsStory[]>([]);
  const [sources, setSources] = useState<NewsSource[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [onlyHot, setOnlyHot] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [showSources, setShowSources] = useState(false);
  // add-source form
  const [kind, setKind] = useState<NewsSource['kind']>('rss');
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [prefix, setPrefix] = useState('');
  const [official, setOfficial] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await news.list();
      setStories(r.stories);
      setSources(r.sources);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not load news');
    }
  }, [onNotify]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [load]);

  const refreshNow = async () => {
    setLoading(true);
    try {
      const r = await news.refresh();
      setStories(r.stories);
      setSources(r.sources);
      onNotify('News sources read');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Refresh failed');
    } finally {
      setLoading(false);
    }
  };

  const searchX = async (s: NewsStory) => {
    setBusyId(s.id);
    try {
      const r = await news.searchX(s.id);
      setStories(r.stories);
      onPostsChanged();
      const updated = r.stories.find((x) => x.id === s.id);
      onNotify(`Searched X: ${updated?.xFound ?? 0} post(s) found and scored`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'X search failed');
    } finally {
      setBusyId(null);
    }
  };

  const dismiss = async (s: NewsStory) => {
    try {
      setStories((await news.dismiss(s.id)).stories);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not dismiss');
    }
  };

  const addSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    try {
      const r = await news.addSource({
        kind,
        url: url.trim(),
        name: name.trim() || undefined,
        linkPrefix: kind === 'page' ? prefix.trim() || undefined : undefined,
        official,
      });
      setSources(r.sources);
      setUrl('');
      setName('');
      setPrefix('');
      setOfficial(false);
      onNotify('Source added — its current items were recorded; new ones will show as news');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not add source');
    }
  };

  const visible = useMemo(() => (onlyHot ? stories.filter((s) => s.hot) : stories), [stories, onlyHot]);
  const hotCount = stories.filter((s) => s.hot).length;
  const failing = sources.filter((s) => s.enabled && s.lastError).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="kpi-card" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ fontSize: 12.5, color: 'var(--ink-secondary)', maxWidth: 640, lineHeight: 1.5 }}>
          The engine reads {sources.filter((s) => s.enabled).length} outside sources (no X cost) and groups their items into
          stories. A story gets <strong>hotter</strong> with every outlet that covers it; a statement from a major official
          body like the Fed is hot on its own. Hot stories are checked against X, and X posts about them score higher.
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className={`btn ${onlyHot ? 'dark' : ''}`} onClick={() => setOnlyHot((v) => !v)}>
            <Flame size={13} /> Hot only ({hotCount})
          </button>
          <button type="button" className="btn" onClick={() => setShowSources((v) => !v)}>
            Sources ({sources.length}{failing ? `, ${failing} failing` : ''})
          </button>
          <button type="button" className="btn dark" onClick={() => void refreshNow()} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'spin-icon' : ''} /> {loading ? 'Reading…' : 'Read sources now'}
          </button>
        </div>
      </div>

      {showSources && (
        <div className="feed-card-shell">
          {isAdmin && (
            <form
              onSubmit={(e) => void addSource(e)}
              style={{ display: 'flex', gap: 8, flexWrap: 'wrap', padding: '12px 16px', borderBottom: '1px solid var(--line, rgba(127,127,127,0.15))' }}
            >
              <select className="btn" aria-label="Source type" value={kind} onChange={(e) => setKind(e.target.value as NewsSource['kind'])}>
                {Object.entries(KIND_LABEL).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
              <input
                className="btn"
                style={{ flex: 2, minWidth: 220, textAlign: 'left', fontWeight: 400 }}
                placeholder={kind === 'gnews' ? 'Search, e.g. "SEC" OR "crypto ETF"' : 'https://…'}
                aria-label={kind === 'gnews' ? 'Search query' : 'URL'}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
              <input
                className="btn"
                style={{ flex: 1, minWidth: 140, textAlign: 'left', fontWeight: 400 }}
                placeholder="Name (optional)"
                aria-label="Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              {kind === 'page' && (
                <input
                  className="btn"
                  style={{ width: 150, textAlign: 'left', fontWeight: 400 }}
                  placeholder="Only links under, e.g. /news"
                  aria-label="Link prefix"
                  value={prefix}
                  onChange={(e) => setPrefix(e.target.value)}
                />
              )}
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={official} onChange={(e) => setOfficial(e.target.checked)} /> Official source
              </label>
              <button type="submit" className="btn dark" disabled={!url.trim()}>
                <Plus size={13} /> Add source
              </button>
            </form>
          )}
          <div className="table-wrapper" tabIndex={0} role="region" aria-label="News sources">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Source</th>
                  <th>Type</th>
                  <th>Every</th>
                  <th>Items</th>
                  <th>Last read</th>
                  <th>On</th>
                  {isAdmin && <th></th>}
                </tr>
              </thead>
              <tbody>
                {sources.map((s) => (
                  <tr key={s.id}>
                    <td>
                      {s.official && <Landmark size={12} style={{ color: 'var(--coral)', marginRight: 5, verticalAlign: '-1px' }} />}
                      <strong>{s.name}</strong>
                      {s.lastError && <span style={{ display: 'block', fontSize: 11, color: 'var(--coral)' }}>Error: {s.lastError}</span>}
                    </td>
                    <td style={{ fontSize: 12, color: 'var(--muted)' }}>{KIND_LABEL[s.kind]}</td>
                    <td style={{ fontSize: 12 }}>{s.everyMin} min</td>
                    <td>{s.itemsSeen}</td>
                    <td style={{ fontSize: 12, color: 'var(--muted)' }}>{ago(s.lastCheckedAt)}</td>
                    <td>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={s.enabled}
                        aria-label={`Read ${s.name}`}
                        className={`switch-track ${s.enabled ? 'on' : ''}`}
                        disabled={!isAdmin}
                        onClick={() =>
                          news
                            .updateSource(s.id, { enabled: !s.enabled })
                            .then((r) => setSources(r.sources))
                            .catch((err) => onNotify(err instanceof Error ? err.message : 'Failed'))
                        }
                      >
                        <span className="switch-thumb" />
                      </button>
                    </td>
                    {isAdmin && (
                      <td>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: 6 }}
                          aria-label={`Remove ${s.name}`}
                          onClick={() => {
                            if (!window.confirm(`Remove "${s.name}"? Its stories stay.`)) return;
                            news
                              .removeSource(s.id)
                              .then((r) => setSources(r.sources))
                              .catch((err) => onNotify(err instanceof Error ? err.message : 'Failed'));
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {visible.length === 0 && (
        <div className="kpi-card" style={{ color: 'var(--muted)', fontSize: 13, textAlign: 'center', padding: 28 }}>
          {stories.length === 0 ? 'No stories yet. Click “Read sources now”, or start the worker to read them automatically.' : 'No hot stories right now.'}
        </div>
      )}

      {visible.map((s) => {
        const related = relatedPosts(s, posts);
        const open = openId === s.id;
        const notOnX = s.hot && s.xPostsLocal === 0 && !s.xFound;
        return (
          <div key={s.id} className="kpi-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
              <div
                style={{ minWidth: 56, textAlign: 'center', fontWeight: 800, fontSize: 18, color: s.hot ? 'var(--coral)' : 'var(--ink-secondary)' }}
                title="Heat: grows with every outlet covering it, fades with age"
              >
                {s.hot && <Flame size={14} style={{ display: 'block', margin: '0 auto 2px' }} />}
                {s.heat.toFixed(1)}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 4 }}>
                  {s.official && (
                    <span className="status-pill new" style={{ fontSize: 10, padding: '2px 7px' }}>
                      OFFICIAL
                    </span>
                  )}
                  {notOnX && (
                    <span className="status-pill pending" style={{ fontSize: 10, padding: '2px 7px' }} title="Hot in the news but we have no X posts about it yet">
                      NOT ON X YET — GET IN EARLY
                    </span>
                  )}
                  {s.topics.map((t) => (
                    <span key={t} className="cat-pill">
                      {t}
                    </span>
                  ))}
                </div>
                <strong style={{ fontSize: 14.5 }}>{s.title}</strong>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 3 }}>
                  {s.sourceCount} outlet{s.sourceCount === 1 ? '' : 's'} · {s.itemCount} item{s.itemCount === 1 ? '' : 's'} · first seen {ago(s.firstSeenAt)} ·{' '}
                  {s.xPostsLocal} matching X post{s.xPostsLocal === 1 ? '' : 's'} we have
                  {s.xCheckedAt ? ` · X searched ${ago(s.xCheckedAt)} (${s.xFound ?? 0} found)` : ''}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  onClick={() => void searchX(s)}
                  disabled={busyId === s.id}
                  title="One small X search (about 10 reads from the discovery budget); found posts are scored"
                >
                  <Search size={12} /> {busyId === s.id ? 'Searching…' : 'Search X'}
                </button>
                <button type="button" className="btn" style={{ padding: 6 }} aria-label="Dismiss story" title="Not relevant" onClick={() => void dismiss(s)}>
                  <XIcon size={13} />
                </button>
              </div>
            </div>

            {related.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingLeft: 68 }}>
                {related.map((p) => (
                  <button key={p.id} type="button" className="ai-chip" style={{ textAlign: 'left' }} onClick={() => onOpenPost(p.id)}>
                    <strong style={{ color: (p.viralChance ?? 0) >= 0.5 ? 'var(--coral)' : undefined }}>
                      {p.viralChance !== null && p.viralChance !== undefined ? `${Math.round(p.viralChance * 100)}%` : '—'}
                    </strong>{' '}
                    {p.authorName} <span style={{ color: 'var(--muted)' }}>{p.handle} · {p.timeAgo}</span>
                    <span style={{ display: 'block', fontSize: 11.5, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {p.text}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              className="btn"
              style={{ alignSelf: 'flex-start', marginLeft: 68, padding: '3px 9px', fontSize: 11.5 }}
              onClick={() => setOpenId(open ? null : s.id)}
              aria-expanded={open}
            >
              {open ? 'Hide coverage' : `Show coverage (${s.items.length})`}
            </button>
            {open && (
              <ul style={{ margin: 0, paddingLeft: 86, fontSize: 12.5, lineHeight: 1.6 }}>
                {s.items.map((it, i) => (
                  <li key={i}>
                    {it.official && <Landmark size={11} style={{ color: 'var(--coral)', marginRight: 4, verticalAlign: '-1px' }} />}
                    <span style={{ color: 'var(--muted)' }}>{it.source}:</span>{' '}
                    {it.url ? (
                      <a href={it.url} target="_blank" rel="noopener noreferrer">
                        {it.title} <ExternalLink size={10} />
                      </a>
                    ) : (
                      it.title
                    )}
                    <span style={{ color: 'var(--muted)' }}> · {ago(it.publishedAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
};
