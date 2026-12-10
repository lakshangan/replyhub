import React, { useMemo, useState } from 'react';
import { FolderPlus, Pause, Play, Plus, Star, Trash2 } from 'lucide-react';
import { Watchlist, WatchlistAccount } from '../types';
import { engine, WatchlistsResponse } from '../utils/engineClient';

interface WatchlistViewProps {
  lists: Watchlist[];
  accounts: WatchlistAccount[];
  onChanged: (data: WatchlistsResponse) => void;
  onNotify: (msg: string) => void;
}

type Filter = 'all' | 'starred' | 'unsorted' | 'discovered' | number;

const TIER_LABEL: Record<WatchlistAccount['tier'], string> = {
  S: 'S · starred',
  A: 'A · top',
  B: 'B',
  C: 'C · discovered',
};

function everyLabel(min: number): string {
  return min >= 60 ? `every ${Math.round(min / 60)}h` : `every ${min} min`;
}

function untilLabel(iso: string | null): string {
  if (!iso) return 'on next pass';
  const min = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
  return min <= 0 ? 'due now' : `in ${min} min`;
}

function relTime(iso: string | null): string {
  if (!iso) return 'Not yet';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export const WatchlistView: React.FC<WatchlistViewProps> = ({ lists, accounts, onChanged, onNotify }) => {
  const [handle, setHandle] = useState('');
  const [name, setName] = useState('');
  const [listId, setListId] = useState<string>('');
  const [starNew, setStarNew] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [newListName, setNewListName] = useState('');
  const [showNewList, setShowNewList] = useState(false);
  const [busy, setBusy] = useState(false);

  const starredCount = accounts.filter((a) => a.starred).length;
  const discovered = accounts.filter((a) => a.source === 'discovered');
  const unsorted = accounts.filter((a) => a.watchlistId === null && a.source !== 'discovered');

  const visible = useMemo(() => {
    if (filter === 'all') return accounts.filter((a) => a.source !== 'discovered');
    if (filter === 'starred') return accounts.filter((a) => a.starred);
    if (filter === 'unsorted') return unsorted;
    if (filter === 'discovered') return discovered;
    return accounts.filter((a) => a.watchlistId === filter);
  }, [accounts, filter, unsorted, discovered]);

  const selectedList = typeof filter === 'number' ? lists.find((l) => l.id === filter) || null : null;

  const run = async (fn: () => Promise<WatchlistsResponse>, okMsg?: string) => {
    setBusy(true);
    try {
      onChanged(await fn());
      if (okMsg) onNotify(okMsg);
      return true;
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Something went wrong');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!handle.trim()) return;
    const ok = await run(
      () =>
        engine.addAccount({
          handle: handle.trim(),
          name: name.trim() || undefined,
          watchlistId: listId ? Number(listId) : null,
          starred: starNew,
        }),
      `Added ${handle.trim().startsWith('@') ? handle.trim() : `@${handle.trim()}`}${starNew ? ' and starred it' : ''}`
    );
    if (ok) {
      setHandle('');
      setName('');
      setStarNew(false);
    }
  };

  const handleCreateList = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newListName.trim()) return;
    setBusy(true);
    try {
      const res = await engine.createList(newListName.trim());
      onChanged(res);
      setFilter(res.id);
      setListId(String(res.id));
      setNewListName('');
      setShowNewList(false);
      onNotify(`Created list "${newListName.trim()}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not create list');
    } finally {
      setBusy(false);
    }
  };

  const chip = (key: Filter, label: string, count: number, extra?: React.ReactNode) => (
    <button
      key={String(key)}
      type="button"
      className={`btn ${filter === key ? 'dark' : ''}`}
      style={{ padding: '5px 11px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}
      onClick={() => setFilter(key)}
    >
      {extra}
      {label} <span style={{ opacity: 0.6 }}>{count}</span>
    </button>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="kpi-card">
        <strong style={{ fontSize: 15 }}>Watchlists &amp; Starred Accounts</strong>
        <p style={{ margin: '4px 0 12px', fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.5 }}>
          The engine worker checks accounts in this order: <strong>★ Starred</strong> every 2 min (never slowed
          down) → <strong>Watchlist</strong> accounts that often go viral every 5 min, the rest every 15 min →{' '}
          <strong>Discovered</strong> suggestions hourly. It only asks X for posts newer than its last look, so a
          quiet account costs nothing. Star the few accounts where being first matters most.
        </p>

        <form onSubmit={(e) => void handleAdd(e)} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            className="btn"
            style={{ width: 170, textAlign: 'left', fontWeight: 400 }}
            placeholder="@handle or x.com link"
            aria-label="X handle"
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
          />
          <input
            className="btn"
            style={{ flex: 1, minWidth: 150, textAlign: 'left', fontWeight: 400 }}
            placeholder="Display name (optional)"
            aria-label="Display name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <select className="btn" aria-label="Watchlist" value={listId} onChange={(e) => setListId(e.target.value)}>
            <option value="">Unsorted</option>
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`btn ${starNew ? 'coral' : ''}`}
            aria-pressed={starNew}
            onClick={() => setStarNew((v) => !v)}
            title="Star this account"
          >
            <Star size={14} fill={starNew ? 'currentColor' : 'none'} /> Star
          </button>
          <button type="submit" className="btn dark" disabled={busy || !handle.trim()}>
            <Plus size={14} /> Add account
          </button>
        </form>
      </div>

      <div className="feed-card-shell">
        <div className="feed-tabs-bar" style={{ padding: '10px 16px', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {chip('all', 'All', accounts.filter((a) => a.source !== 'discovered').length)}
            {chip('starred', 'Starred', starredCount, <Star size={12} fill="currentColor" />)}
            {lists.map((l) =>
              chip(l.id, l.enabled ? l.name : `${l.name} (paused)`, accounts.filter((a) => a.watchlistId === l.id).length)
            )}
            {unsorted.length > 0 && chip('unsorted', 'Unsorted', unsorted.length)}
            {discovered.length > 0 && chip('discovered', 'Discovered', discovered.length)}
            {showNewList ? (
              <form onSubmit={(e) => void handleCreateList(e)} style={{ display: 'inline-flex', gap: 6 }}>
                <input
                  autoFocus
                  className="btn"
                  style={{ width: 160, textAlign: 'left', fontWeight: 400, padding: '5px 10px', fontSize: 12 }}
                  placeholder="New list name"
                  aria-label="New list name"
                  value={newListName}
                  onChange={(e) => setNewListName(e.target.value)}
                />
                <button type="submit" className="btn dark" style={{ padding: '5px 10px', fontSize: 12 }} disabled={busy}>
                  Create
                </button>
                <button type="button" className="btn" style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => setShowNewList(false)}>
                  Cancel
                </button>
              </form>
            ) : (
              <button
                type="button"
                className="btn"
                style={{ padding: '5px 11px', fontSize: 12 }}
                onClick={() => setShowNewList(true)}
              >
                <FolderPlus size={13} /> New list
              </button>
            )}
          </div>

          {selectedList && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn"
                style={{ padding: '5px 11px', fontSize: 12 }}
                disabled={busy}
                onClick={() =>
                  void run(
                    () => engine.updateList(selectedList.id, { enabled: !selectedList.enabled }),
                    selectedList.enabled
                      ? `Paused "${selectedList.name}" (starred accounts in it keep running)`
                      : `Resumed "${selectedList.name}"`
                  )
                }
              >
                {selectedList.enabled ? <Pause size={13} /> : <Play size={13} />}
                {selectedList.enabled ? 'Pause list' : 'Resume list'}
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '5px 11px', fontSize: 12 }}
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(`Delete the list "${selectedList.name}"? Its accounts are kept as Unsorted.`)) return;
                  void run(() => engine.deleteList(selectedList.id), `Deleted "${selectedList.name}"`).then((ok) => {
                    if (ok) setFilter('all');
                  });
                }}
              >
                <Trash2 size={13} /> Delete list
              </button>
            </div>
          )}
        </div>

        <div className="table-wrapper" tabIndex={0} role="region" aria-label="Watched accounts">
          <table className="data-table">
            <thead>
              <tr>
                <th aria-label="Starred"></th>
                <th>Account</th>
                <th>List</th>
                <th>Tier</th>
                <th>Posts today</th>
                <th>Posts seen</th>
                <th>Reads spent</th>
                <th>Checked</th>
                <th>Watching</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 && (
                <tr>
                  <td colSpan={10} style={{ color: 'var(--muted)', textAlign: 'center', padding: 24 }}>
                    {filter === 'starred' ? 'No starred accounts yet. Star the accounts you most want to be first on.' : 'No accounts here yet.'}
                  </td>
                </tr>
              )}
              {visible.map((a) => (
                <tr key={a.id} style={a.enabled && a.listEnabled ? undefined : { opacity: a.starred ? 1 : 0.55 }}>
                  <td>
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: 6, color: a.starred ? 'var(--coral)' : 'var(--muted)' }}
                      aria-label={a.starred ? `Unstar ${a.handle}` : `Star ${a.handle}`}
                      aria-pressed={a.starred}
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () => engine.updateAccount(a.id, { starred: !a.starred }),
                          a.starred ? `Unstarred ${a.handle}` : `Starred ${a.handle} — checked first from now on`
                        )
                      }
                    >
                      <Star size={14} fill={a.starred ? 'currentColor' : 'none'} />
                    </button>
                  </td>
                  <td>
                    <strong>{a.name}</strong>{' '}
                    <a href={`https://x.com/${a.handle.slice(1)}`} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--muted)' }}>
                      {a.handle}
                    </a>
                  </td>
                  <td>
                    <select
                      className="btn"
                      style={{ padding: '3px 8px', fontSize: 12 }}
                      aria-label={`List for ${a.handle}`}
                      value={a.watchlistId ?? ''}
                      disabled={busy}
                      onChange={(e) =>
                        void run(
                          () => engine.updateAccount(a.id, { watchlistId: e.target.value ? Number(e.target.value) : null }),
                          `Moved ${a.handle}`
                        )
                      }
                    >
                      <option value="">{a.source === 'discovered' ? 'Discovered' : 'Unsorted'}</option>
                      {lists.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <span
                      className="cat-pill"
                      title="S = starred (every 2 min), A = goes viral often (5 min), B = watchlist (15 min), C = discovered (hourly). Slower in hours the account rarely posts."
                    >
                      {TIER_LABEL[a.starred ? 'S' : a.tier]}
                    </span>
                    <span style={{ display: 'block', fontSize: 10.5, color: 'var(--muted)', marginTop: 3 }}>
                      {everyLabel(a.checkEveryMin)}
                    </span>
                  </td>
                  <td>{a.postsToday}</td>
                  <td>{a.postsSeen}</td>
                  <td>{a.readsSpent}</td>
                  <td style={{ color: 'var(--muted)', fontSize: 12 }}>
                    {relTime(a.lastCheckedAt)}
                    {a.enabled && (a.listEnabled || a.starred) && (
                      <span style={{ display: 'block', fontSize: 10.5 }}>next {untilLabel(a.nextCheckAt)}</span>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={a.enabled}
                      aria-label={`Watch ${a.handle}`}
                      className={`switch-track ${a.enabled ? 'on' : ''}`}
                      disabled={busy}
                      onClick={() => void run(() => engine.updateAccount(a.id, { enabled: !a.enabled }))}
                    >
                      <span className="switch-thumb" />
                    </button>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: 6 }}
                      aria-label={`Remove ${a.handle}`}
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm(`Stop watching ${a.handle}? Posts already collected are kept.`)) return;
                        void run(() => engine.removeAccount(a.id), `Removed ${a.handle}`);
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
