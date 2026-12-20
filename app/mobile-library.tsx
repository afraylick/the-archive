import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import s from './mobile-library.module.css';

const mobileQuery = '(width < 48rem)';
function subscribe(change: () => void) {
  const query = window.matchMedia(mobileQuery);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}
export function useMobileLibrary() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(mobileQuery).matches, () => false);
}

const paths = {
  library: 'M4 4v16M9 4v16m5-15 6 14',
  collections: 'M3 5h7l2 3h9v12H3z',
  activity: 'M2 12h5l3-9 4 18 3-9h5',
  inbox: 'M2 13l4-9h12l4 9v7H2zM2 13h6l2 3h4l2-3h6',
  notes: 'M5 3h14v12l-6 6H5zM13 21v-6h6M8 8h8m-8 4h4',
  comments: 'M21 11.5a9 9 0 0 1-13 8L3 21l1.4-5.2a9 9 0 1 1 16.6-4.3z',
  heart: 'M12 21C9 18 2 14 2 8a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 6-7 10-10 13z',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  close: 'M6 6l12 12M6 18 18 6',
  plus: 'M12 4v16M4 12h16',
  filters: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
};
export function MobileIcon({ name, filled }: { name: keyof typeof paths; filled?: boolean }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={name === 'more' ? 3.5 : 1.8} strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
}

export function Sheet({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className={s.sheet} ref={ref} aria-label={title} onCancel={onClose}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div>
      <header><strong>{title}</strong><button aria-label="Close" onClick={onClose}><MobileIcon name="close" /></button></header>
      {children}
    </div>
  </dialog>;
}

type Option = {
  label: string;
  selected: boolean;
  excluded: boolean;
  toggle: (exclude: boolean) => void;
};
type Group = { title: string; icon: ReactNode; options: Option[]; includeOnly?: boolean };

export function MobileFilters({ groups, quick, open, count, clear, children }: {
  groups: Group[]; quick: Option[]; open: boolean; count: number; clear: () => void; children: ReactNode;
}) {
  const [expanded, setExpanded] = useState('');
  const [exclude, setExclude] = useState(false);
  const active = [...quick, ...groups.flatMap(group => group.options)].filter(item => item.selected || item.excluded);
  const reset = <button className={s.clear} disabled={!active.length} onClick={clear}>Clear all</button>;
  function choice(option: Option, negative = false) {
    return <button key={option.label} aria-pressed={option.excluded || option.selected}
      data-excluded={option.excluded} onClick={() => option.toggle(negative)}>{option.label}</button>;
  }
  if (!open) return active.length ? <div className={s.options}>
    {active.map((option, index) => <button key={index} aria-pressed="true" data-excluded={option.excluded}
      onClick={() => option.toggle(option.excluded)}>{option.excluded && 'No '}{option.label} ×</button>)}
    {reset}
  </div> : null;

  return <section className={s.filters} id="library-filters">
    <header><strong>Filters</strong><span aria-live="polite">{count} {count === 1 ? 'song' : 'songs'}</span>{reset}</header>
    <div className={s.options}>{quick.map(option => choice(option))}</div>
    {groups.map(({title, icon, options, includeOnly}) => {
      const shown = expanded === title;
      const summary = options.filter(item => item.selected || item.excluded).map(item => (item.excluded ? '− ' : '') + item.label).join(', ');
      return <div className={s.group} key={title}>
        <button aria-expanded={shown} onClick={() => { setExpanded(shown ? '' : title); setExclude(false); }}>
          {icon}<span>{title}</span><small>{!shown && summary}</small>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d={shown ? 'M3 6l5 5 5-5' : 'M6 3l5 5-5 5'}/></svg>
        </button>
        {shown && <>
          {!includeOnly && <div className={s.mode}>
            <button aria-pressed={!exclude} onClick={() => setExclude(false)}>+ Include</button>
            <button aria-pressed={exclude} data-excluded="true" onClick={() => setExclude(true)}>− Exclude</button>
          </div>}
          <div className={s.options}>{options.map(option => choice(option, !includeOnly && exclude))}</div>
        </>}
      </div>;
    })}
    {children}
  </section>;
}
