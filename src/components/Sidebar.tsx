import React from 'react';
import {
  CheckCircle2,
  CheckSquare,
  DollarSign,
  Brain,
  Eye,
  Newspaper,
  FileEdit,
  Flame,
  Globe,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Users,
} from 'lucide-react';
import { NavPage, TeamMember } from '../types';

interface SidebarProps {
  activePage: NavPage;
  onSelectPage: (page: NavPage) => void;
  pendingApprovalCount: number;
  postedCount: number;
  actor: TeamMember;
  collapsed: boolean;
  onToggleCollapse: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activePage,
  onSelectPage,
  pendingApprovalCount,
  postedCount,
  actor,
  collapsed,
  onToggleCollapse,
}) => {
  const navItems: { id: NavPage; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'Overview', label: 'Overview', icon: <LayoutGrid size={17} /> },
    { id: 'Feed', label: 'Ranked Feed', icon: <Flame size={17} /> },
    { id: 'Regional Trends', label: 'Regional Trends', icon: <Globe size={17} /> },
    {
      id: 'Approval Queue',
      label: 'Approval Queue',
      icon: <CheckSquare size={17} />,
      badge: pendingApprovalCount || undefined,
    },
    {
      id: 'Posted Links',
      label: 'Posted Links',
      icon: <CheckCircle2 size={17} />,
      badge: postedCount || undefined,
    },
    { id: 'My Drafts', label: 'My Drafts', icon: <FileEdit size={17} /> },
    { id: 'News Signals', label: 'News Signals', icon: <Newspaper size={17} /> },
    { id: 'Engine Insights', label: 'Engine Insights', icon: <Brain size={17} /> },
    { id: 'Watchlist', label: 'Watchlist', icon: <Eye size={17} /> },
    { id: 'Accounts & Team', label: 'Accounts & Team', icon: <Users size={17} /> },
    { id: 'API Cost', label: 'API Cost & Limits', icon: <DollarSign size={17} /> },
    { id: 'Admin & Audit', label: 'Settings & Audit', icon: <Settings size={17} /> },
  ];

  return (
    <aside
      className={`atlas-rail ${collapsed ? 'collapsed' : 'expanded'}`}
      aria-label="Primary navigation"
    >
      <div className="atlas-rail-top">
        <button
          type="button"
          className="atlas-brand-btn"
          style={{ padding: 0, overflow: 'hidden', background: 'transparent' }}
          onClick={() => onSelectPage('Overview')}
          title="Echo — Home Overview"
          aria-label="Echo Home"
        >
          <img
            src="/echo-logo.jpg"
            alt="Echo"
            style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: 12 }}
          />
        </button>

        {!collapsed && (
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 15, letterSpacing: '-0.3px', lineHeight: 1.1 }}>
              Echo
            </div>
            <div style={{ fontSize: 11, color: 'var(--muted)' }}>X Viral Ops</div>
          </div>
        )}

        <button
          type="button"
          className="atlas-collapse-btn"
          onClick={onToggleCollapse}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
      </div>

      <nav className="atlas-rail-nav">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`atlas-rail-btn ${activePage === item.id ? 'active' : ''}`}
            onClick={() => onSelectPage(item.id)}
            title={item.label}
            aria-label={item.label}
          >
            <span className="rail-btn-icon">{item.icon}</span>
            {!collapsed && <span className="rail-btn-label">{item.label}</span>}
            {item.badge !== undefined && (
              <span className={collapsed ? 'rail-dot-badge' : 'rail-inline-badge'}>
                {item.badge}
              </span>
            )}
          </button>
        ))}
      </nav>

      <div
        className={`atlas-actor-pill ${collapsed ? 'collapsed' : 'expanded'}`}
        style={{ cursor: 'default' }}
        title={`Signed in as ${actor.name} (${actor.roleTitle})`}
      >
        <span className="atlas-avatar-btn" style={{ background: actor.avatarColor, flexShrink: 0 }}>
          {actor.initials}
        </span>
        {!collapsed && (
          <span style={{ textAlign: 'left', minWidth: 0, flex: 1 }}>
            <span style={{ display: 'block', fontWeight: 700, fontSize: 12.5, lineHeight: 1.2 }}>
              {actor.name}
            </span>
            <span style={{ display: 'block', fontSize: 10.5, color: 'var(--muted)' }}>
              {actor.role}
            </span>
          </span>
        )}
      </div>
    </aside>
  );
};
