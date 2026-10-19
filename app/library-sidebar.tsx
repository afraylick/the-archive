'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import s from './library-sidebar.module.css';

function LibrarySidebarToggle({ collapsed, activeFilterCount, onToggle }: { collapsed: boolean; activeFilterCount: number; onToggle: () => void }) {
  const label = collapsed ? 'Show sidebar' : 'Hide sidebar';
  const description = `${label}${activeFilterCount > 0 ? ` (${activeFilterCount} active filters)` : ''}`;
  return <button
    type="button"
    className={s.toggle}
    onClick={onToggle}
    aria-label={description}
    aria-expanded={!collapsed}
    aria-controls="library-sidebar"
    title={description}
  >
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={collapsed ? 'm10 7 5 5-5 5' : 'm14 7-5 5 5 5'} />
    </svg>
  </button>;
}

export function LibrarySidebar({ children, playerVisible, collapsed, activeFilterCount, onToggle }: { children: ReactNode; playerVisible: boolean; collapsed: boolean; activeFilterCount: number; onToggle: () => void }) {
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(idle.current), []);
  return <div className={s.shell} data-collapsed={collapsed}>
    <LibrarySidebarToggle collapsed={collapsed} activeFilterCount={activeFilterCount} onToggle={onToggle} />
    <div id="library-sidebar" className={`${s.sidebar} w-full md:max-h-[calc(100dvh-2rem)] md:overflow-y-auto md:pr-3 ${playerVisible ? 'md:pb-44' : 'md:pb-2'}`} onScroll={event => {
    const sidebar = event.currentTarget;
    sidebar.dataset.scrolling = 'true';
    clearTimeout(idle.current);
    idle.current = setTimeout(() => { delete sidebar.dataset.scrolling; }, 900);
    }}>{children}</div>
  </div>;
}
