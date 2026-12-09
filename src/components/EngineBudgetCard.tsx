import React, { useEffect, useState } from 'react';
import { Activity, Gauge } from 'lucide-react';
import { BudgetCategory, EngineBudget, EngineSettings, EngineWorkerStatus } from '../types';

interface EngineBudgetCardProps {
  budget: EngineBudget | null;
  settings: EngineSettings | null;
  worker: EngineWorkerStatus | null;
  isAdmin: boolean;
  onSaveCap: (dailyReadCap: number) => void;
}

const CATEGORY_LABELS: Record<BudgetCategory, { label: string; hint: string }> = {
  starred: { label: '★ Starred', hint: 'Can also use anything the others leave unused' },
  watchlist: { label: 'Watchlists', hint: 'Watchlist polling and the app’s watchlist fetch' },
  recheck: { label: 'Re-checks', hint: 'Fresh numbers on promising posts (from step 1)' },
  discovery: { label: 'Discovery & search', hint: 'Keyword search, regional trends, finding new accounts' },
  ops: { label: 'Verification', hint: 'Confirming hand-off replies went live' },
};

const ORDER: BudgetCategory[] = ['starred', 'watchlist', 'recheck', 'discovery', 'ops'];

/** Today's X read budget (from the server ledger) plus the worker's status. */
export const EngineBudgetCard: React.FC<EngineBudgetCardProps> = ({ budget, settings, worker, isAdmin, onSaveCap }) => {
  const [capInput, setCapInput] = useState('');
  useEffect(() => {
    if (settings) setCapInput(String(settings.dailyReadCap));
  }, [settings?.dailyReadCap]);

  if (!budget) {
    return (
      <div className="kpi-card" style={{ marginBottom: 16, color: 'var(--muted)', fontSize: 13 }}>
        Loading today’s read budget…
      </div>
    );
  }

  const pct = budget.cap > 0 ? Math.min(100, Math.round((budget.used / budget.cap) * 100)) : 100;
  const capNum = Number(capInput);
  const capValid = Number.isFinite(capNum) && capNum >= 0 && Math.floor(capNum) === capNum;

  return (
    <div className="bento-2col" style={{ marginBottom: 16 }}>
      <div className="kpi-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
          <strong style={{ fontSize: 14.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Gauge size={15} /> Today’s X read budget
          </strong>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>UTC day {budget.day}</span>
        </div>
        <div style={{ fontSize: 26, fontWeight: 800 }}>
          {budget.used.toLocaleString()}{' '}
          <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--muted)' }}>
            / {budget.cap.toLocaleString()} reads · ${budget.spentUsd.toFixed(2)} of ${budget.capUsd.toFixed(2)}
          </span>
        </div>
        <div className="striped-budget-track">
          <div className="striped-budget-fill" style={{ width: `${pct}%` }} />
        </div>
        <p style={{ margin: 0, fontSize: 12, color: 'var(--ink-secondary)' }}>
          Every read is logged on the server. When a share runs out, that kind of read stops until tomorrow; starred
          accounts are never stopped before the others.
        </p>

        {isAdmin && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (capValid) onSaveCap(capNum);
            }}
            style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
          >
            <label style={{ fontSize: 12, fontWeight: 650 }} htmlFor="daily-read-cap">
              Daily cap (reads)
            </label>
            <input
              id="daily-read-cap"
              className="btn"
              style={{ width: 110, textAlign: 'left', fontWeight: 400 }}
              inputMode="numeric"
              value={capInput}
              onChange={(e) => setCapInput(e.target.value.replace(/[^\d]/g, ''))}
            />
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>
              ≈ ${capValid ? (capNum * budget.costPerReadUsd).toFixed(2) : '—'}/day
            </span>
            <button
              type="submit"
              className="btn dark"
              style={{ padding: '5px 11px', fontSize: 12 }}
              disabled={!capValid || capNum === settings?.dailyReadCap}
            >
              Save
            </button>
          </form>
        )}
      </div>

      <div className="kpi-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14.5 }}>Where today’s reads went</strong>
          <span
            style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5, color: worker?.alive ? 'var(--ink)' : 'var(--muted)' }}
            title={worker?.lastHeartbeat ? `Last heartbeat ${new Date(worker.lastHeartbeat).toLocaleTimeString()}` : 'No heartbeat yet'}
          >
            <Activity size={13} style={{ color: worker?.alive ? 'var(--coral)' : 'var(--muted)' }} />
            Engine worker {worker?.alive ? 'running' : 'not running'}
          </span>
        </div>
        {ORDER.map((cat) => {
          const c = budget.categories[cat];
          const limit = cat === 'starred' ? Math.max(c.cap, c.used) : c.cap;
          const w = limit > 0 ? Math.min(100, Math.round((c.used / limit) * 100)) : 0;
          return (
            <div key={cat} title={CATEGORY_LABELS[cat].hint}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                <span style={{ fontWeight: 650 }}>
                  {CATEGORY_LABELS[cat].label} <span style={{ color: 'var(--muted)', fontWeight: 400 }}>{c.share}%</span>
                </span>
                <span style={{ color: 'var(--muted)' }}>
                  {c.used.toLocaleString()} / {c.cap.toLocaleString()}
                  {cat === 'starred' ? ' + spare' : ''}
                </span>
              </div>
              <div className="striped-budget-track" style={{ height: 8, marginTop: 4 }}>
                <div className="striped-budget-fill" style={{ width: `${w}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
