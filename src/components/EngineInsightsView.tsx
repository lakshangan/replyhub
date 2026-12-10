import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Brain, Flame, RefreshCw, Star, TrendingDown, TrendingUp } from 'lucide-react';
import { TweetPost } from '../types';
import { EngineInsights, learning, LearningDay, PatternRow } from '../utils/engineClient';

interface EngineInsightsViewProps {
  posts: TweetPost[];
  isAdmin: boolean;
  viralThreshold: number;
  onOpenPost: (id: number) => void;
  onSaveThreshold: (t: number) => void;
  onNotify: (msg: string) => void;
  onLearned: () => void;
}

const DIMENSIONS: Array<{ key: string; label: string }> = [
  { key: 'topic', label: 'Topics' },
  { key: 'hook', label: 'Hooks' },
  { key: 'format', label: 'Formats' },
  { key: 'hour', label: 'Time of day' },
  { key: 'tier', label: 'Account size' },
];

const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`);

/** Small two-line chart: ranking accuracy (AUC) and early-catch rate per day. */
const LearningCurveChart: React.FC<{ days: LearningDay[] }> = ({ days }) => {
  const points = days.filter((d) => (d.accuracy?.n ?? 0) > 0);
  if (points.length < 2) {
    return (
      <div style={{ fontSize: 12.5, color: 'var(--muted)', padding: '28px 0', textAlign: 'center' }}>
        The learning curve appears after two days of graded predictions.
        {points.length === 1 && ' One day recorded so far.'}
      </div>
    );
  }
  const W = 560;
  const H = 170;
  const pad = { l: 34, r: 10, t: 10, b: 24 };
  const x = (i: number) => pad.l + (i * (W - pad.l - pad.r)) / Math.max(1, points.length - 1);
  const y = (v: number) => pad.t + (1 - v) * (H - pad.t - pad.b);
  const line = (get: (d: LearningDay) => number | null | undefined) =>
    points
      .map((d, i) => ({ i, v: get(d) }))
      .filter((p) => p.v !== null && p.v !== undefined)
      .map((p, k) => `${k === 0 ? 'M' : 'L'}${x(p.i).toFixed(1)},${y(p.v as number).toFixed(1)}`)
      .join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Learning curve: accuracy by day">
      {[0, 0.25, 0.5, 0.75, 1].map((g) => (
        <g key={g}>
          <line x1={pad.l} x2={W - pad.r} y1={y(g)} y2={y(g)} stroke="var(--line, rgba(127,127,127,0.18))" strokeWidth={1} />
          <text x={pad.l - 6} y={y(g) + 4} fontSize={10} textAnchor="end" fill="var(--muted)">
            {Math.round(g * 100)}%
          </text>
        </g>
      ))}
      <path d={line((d) => d.accuracy.auc)} fill="none" stroke="var(--ink)" strokeWidth={2} />
      <path d={line((d) => d.accuracy.earlyCatchRate)} fill="none" stroke="var(--coral)" strokeWidth={2} strokeDasharray="5 4" />
      {points.map((d, i) =>
        i === 0 || i === points.length - 1 || i % Math.ceil(points.length / 6) === 0 ? (
          <text key={d.day} x={x(i)} y={H - 6} fontSize={10} textAnchor="middle" fill="var(--muted)">
            {d.day.slice(5)}
          </text>
        ) : null
      )}
    </svg>
  );
};

export const EngineInsightsView: React.FC<EngineInsightsViewProps> = ({
  posts,
  isAdmin,
  viralThreshold,
  onOpenPost,
  onSaveThreshold,
  onNotify,
  onLearned,
}) => {
  const [data, setData] = useState<EngineInsights | null>(null);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [dimension, setDimension] = useState('topic');
  const [threshold, setThreshold] = useState(Math.round(viralThreshold * 100));

  useEffect(() => setThreshold(Math.round(viralThreshold * 100)), [viralThreshold]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await learning.insights());
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not load insights');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void load();
  }, [load]);

  const radar = useMemo(
    () =>
      posts
        .filter((p) => p.ageMin <= 180 && p.status !== 'Replied' && p.viralChance !== null && p.viralChance !== undefined)
        .sort((a, b) => (b.viralChance ?? 0) - (a.viralChance ?? 0))
        .slice(0, 8),
    [posts]
  );

  const runNow = async () => {
    setRunning(true);
    try {
      const res = await learning.runNow();
      setData(res.insights);
      onNotify('Daily learning finished');
      onLearned();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Learning run failed');
    } finally {
      setRunning(false);
    }
  };

  const model = data?.model;
  const learned = model && model.kind !== 'heuristic';
  const latestAcc = data?.learningCurve.length ? data.learningCurve[data.learningCurve.length - 1].accuracy : null;
  const rows: PatternRow[] = data?.latest?.patterns?.dimensions?.[dimension] || [];
  const progress = data ? Math.min(100, Math.round(((data.totals.labelled || 0) / data.minSamples) * 100)) : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Status */}
      <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
        <div className="kpi-card coral-featured">
          <div className="kpi-label">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Brain size={14} /> Model in use
            </span>
          </div>
          <div className="kpi-num" style={{ fontSize: 22 }}>
            {learned ? `Learned #${model?.id}` : 'Starting model'}
          </div>
          <div className="kpi-trend">
            {learned
              ? `${model?.samples.toLocaleString()} examples · ${model?.positives} viral`
              : `Learns from our data after ${data?.minSamples ?? 150} labelled posts (${progress}%)`}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label"><span>Posts learned from</span></div>
          <div className="kpi-num">{(data?.totals.labelled ?? 0).toLocaleString()}</div>
          <div className="kpi-trend">
            {(data?.totals.viral ?? 0).toLocaleString()} went viral · {(data?.totals.snapshots ?? 0).toLocaleString()} snapshots
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label"><span>Ranking accuracy (latest day)</span></div>
          <div className="kpi-num">{latestAcc?.auc !== undefined && latestAcc?.auc !== null ? latestAcc.auc.toFixed(2) : '—'}</div>
          <div className="kpi-trend">0.5 = guessing · 1.0 = perfect</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label"><span>Viral posts caught within 30 min</span></div>
          <div className="kpi-num">{pct(latestAcc?.earlyCatchRate)}</div>
          <div className="kpi-trend">
            {latestAcc?.medianMinutesToAlert !== null && latestAcc?.medianMinutesToAlert !== undefined
              ? `median alert ${latestAcc.medianMinutesToAlert} min after posting`
              : 'measured once outcomes are known'}
          </div>
        </div>
      </div>

      <div className="bento-2col">
        {/* Radar */}
        <div className="kpi-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <strong style={{ fontSize: 14.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Flame size={15} style={{ color: 'var(--coral)' }} /> About to go viral (last 3 hours)
          </strong>
          {radar.length === 0 && (
            <div style={{ fontSize: 12.5, color: 'var(--muted)', padding: '12px 0' }}>
              No recent posts scored yet. Fetch live posts or start the worker.
            </div>
          )}
          {radar.map((p) => {
            const hot = (p.viralChance ?? 0) >= viralThreshold;
            return (
              <button
                key={p.id}
                type="button"
                className="ai-chip"
                style={{ textAlign: 'left', display: 'flex', gap: 10, alignItems: 'flex-start' }}
                onClick={() => onOpenPost(p.id)}
              >
                <span style={{ minWidth: 44, fontWeight: 800, color: hot ? 'var(--coral)' : 'var(--ink-secondary)' }}>
                  {Math.round((p.viralChance ?? 0) * 100)}%
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <strong>
                    {p.starred && <Star size={11} fill="currentColor" style={{ color: 'var(--coral)', marginRight: 4 }} />}
                    {p.authorName}
                  </strong>{' '}
                  <span style={{ color: 'var(--muted)' }}>
                    {p.handle} · {p.timeAgo}
                  </span>
                  <span style={{ display: 'block', fontSize: 11.5, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {p.text}
                  </span>
                  {p.scoreReasons && p.scoreReasons.length > 0 && (
                    <span style={{ display: 'block', fontSize: 11, color: 'var(--ink-secondary)', marginTop: 2 }}>
                      {p.scoreReasons
                        .filter((r) => r.impact > 0)
                        .slice(0, 3)
                        .map((r) => r.label)
                        .join(' · ')}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>

        {/* Learning curve */}
        <div className="kpi-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 14.5 }}>Learning curve</strong>
            <button type="button" className="btn" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => void load()} disabled={loading}>
              <RefreshCw size={12} className={loading ? 'spin-icon' : ''} /> Refresh
            </button>
          </div>
          <LearningCurveChart days={data?.learningCurve || []} />
          <div style={{ display: 'flex', gap: 14, fontSize: 11.5, color: 'var(--muted)' }}>
            <span><span style={{ display: 'inline-block', width: 14, borderTop: '2px solid var(--ink)', verticalAlign: 'middle', marginRight: 5 }} />Ranking accuracy</span>
            <span><span style={{ display: 'inline-block', width: 14, borderTop: '2px dashed var(--coral)', verticalAlign: 'middle', marginRight: 5 }} />Caught within 30 min</span>
          </div>
          {data?.latest?.summary && (
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-secondary)', lineHeight: 1.5 }}>
              <strong>{data.latest.day}:</strong> {data.latest.summary}
            </p>
          )}
        </div>
      </div>

      {/* Patterns */}
      <div className="feed-card-shell">
        <div className="feed-tabs-bar" style={{ padding: '10px 16px', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <strong style={{ fontSize: 14, marginRight: 6 }}>Latest day vs the 7 days before</strong>
            {DIMENSIONS.map((d) => (
              <button
                key={d.key}
                type="button"
                className={`btn ${dimension === d.key ? 'dark' : ''}`}
                style={{ padding: '5px 11px', fontSize: 12 }}
                onClick={() => setDimension(d.key)}
              >
                {d.label}
              </button>
            ))}
          </div>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>
            {data?.latest?.patterns?.latestCount ?? 0} posts vs {data?.latest?.patterns?.previousCount ?? 0}
          </span>
        </div>
        <div className="table-wrapper" tabIndex={0} role="region" aria-label="Pattern comparison">
          <table className="data-table">
            <thead>
              <tr>
                <th>{DIMENSIONS.find((d) => d.key === dimension)?.label.replace(/s$/, '')}</th>
                <th>Posts (latest)</th>
                <th>Went viral</th>
                <th>Viral rate (latest)</th>
                <th>Viral rate (7 days before)</th>
                <th title="How much more often than average (1.0 = average)">Lift</th>
                <th>Trend</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ color: 'var(--muted)', textAlign: 'center', padding: 22 }}>
                    Patterns appear after the first daily learning run with labelled posts.
                  </td>
                </tr>
              )}
              {rows.map((r) => (
                <tr key={r.value}>
                  <td><strong>{r.value}</strong></td>
                  <td>{r.latest.n}</td>
                  <td>{r.latest.viral}</td>
                  <td>{pct(r.latest.rate)}</td>
                  <td style={{ color: 'var(--muted)' }}>{r.previous.n ? pct(r.previous.rate) : '—'}</td>
                  <td>{r.lift !== null ? `${r.lift.toFixed(2)}×` : '—'}</td>
                  <td>
                    {r.change > 0.3 ? (
                      <span style={{ color: 'var(--coral)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <TrendingUp size={13} /> Rising
                      </span>
                    ) : r.change < -0.3 ? (
                      <span style={{ color: 'var(--muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <TrendingDown size={13} /> Cooling
                      </span>
                    ) : (
                      <span style={{ color: 'var(--muted)' }}>Steady</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="bento-2col">
        {/* Accounts */}
        <div className="kpi-card">
          <strong style={{ fontSize: 14.5 }}>Accounts that go viral most often</strong>
          <div className="table-wrapper" style={{ marginTop: 8 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Posts</th>
                  <th>Viral</th>
                  <th>Hit rate</th>
                </tr>
              </thead>
              <tbody>
                {(data?.latest?.accounts || []).length === 0 && (
                  <tr>
                    <td colSpan={4} style={{ color: 'var(--muted)', textAlign: 'center', padding: 18 }}>
                      Appears once posts have outcomes.
                    </td>
                  </tr>
                )}
                {(data?.latest?.accounts || []).map((a) => (
                  <tr key={a.handle}>
                    <td>
                      {a.starred && <Star size={11} fill="currentColor" style={{ color: 'var(--coral)', marginRight: 4 }} />}
                      <strong>{a.name}</strong> <span style={{ color: 'var(--muted)' }}>{a.handle}</span>
                    </td>
                    <td>{a.labeledPosts}</td>
                    <td>{a.viralHits}</td>
                    <td>{pct(a.hitRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Controls */}
        <div className="kpi-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <strong style={{ fontSize: 14.5 }}>How the engine works</strong>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: 'var(--ink-secondary)', lineHeight: 1.6 }}>
            <li>Every post is scored the moment it is seen, and again at 5, 15, 30, 60 and 120 minutes (starred posts always; others while they look promising).</li>
            <li>About 24 hours later it checks whether each post really went viral, compared with that account’s usual numbers.</li>
            <li>Every night it grades its own predictions, compares the day with the week before, and retrains. A new model is only used if it beats the current one.</li>
          </ul>
          {isAdmin && (
            <>
              <label style={{ fontSize: 12, fontWeight: 650 }} htmlFor="viral-threshold">
                Flag as “likely viral” from {threshold}%
              </label>
              <input
                id="viral-threshold"
                type="range"
                min={5}
                max={95}
                step={5}
                value={threshold}
                onChange={(e) => setThreshold(Number(e.target.value))}
                onMouseUp={() => threshold !== Math.round(viralThreshold * 100) && onSaveThreshold(threshold / 100)}
                onKeyUp={() => threshold !== Math.round(viralThreshold * 100) && onSaveThreshold(threshold / 100)}
                onTouchEnd={() => threshold !== Math.round(viralThreshold * 100) && onSaveThreshold(threshold / 100)}
              />
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                Lower = more alerts and earlier, more false alarms. Higher = fewer, surer alerts.
              </span>
              <button type="button" className="btn dark" onClick={() => void runNow()} disabled={running}>
                <Brain size={14} /> {running ? 'Learning…' : 'Run daily learning now'}
              </button>
            </>
          )}
          {data?.lastRun && (
            <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              Last run {new Date(data.lastRun.at).toLocaleString()} ({data.lastRun.ms} ms)
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
