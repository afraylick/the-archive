import { type RefObject, useEffect, useMemo, useState } from 'react';
import type WaveSurfer from 'wavesurfer.js';

export const modes = {
  next: { label: 'Play through', description: 'Play the next song', next: 'repeat', icon: 'M3 5v14l10-7z M11 5l10 7-10 7' },
  repeat: { label: 'Repeat', description: 'Repeat this song', next: 'stop', icon: 'M17 2l4 4-4 4M3 12v-2a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 12v2a4 4 0 0 1-4 4H3' },
  stop: { label: 'Play once', description: 'Stop after this song', next: 'next', icon: 'M4 5v14l11-7z M20 5v14' },
} as const;
export type EndMode = keyof typeof modes;

function waveformPath(peaks?: number[]) {
  if (!peaks?.length) return 'M0 22H320';
  const count = 107;
  const bars = Array.from({ length: count }, (_, i) => {
    const start = Math.floor(i * peaks.length / count);
    const end = Math.floor((i + 1) * peaks.length / count);
    let amplitude = 0;
    for (let j = start; j < end; j++) amplitude = Math.max(amplitude, Math.abs(peaks[j]));
    return amplitude;
  });
  const scale = 19 / (Math.max(...bars) || 1);
  return bars.map((bar, i) => {
    const height = Math.max(1, Math.round(bar * scale));
    return `M${1 + i * 3} ${22 - height}v${2 * height}`;
  }).join('');
}

interface MiniPlayerProps {
  trackId: string;
  playerRef: RefObject<WaveSurfer | null>;
  name: string;
  tags: string;
  peaks?: number[];
  progress: number;
  time: string;
  playing: boolean;
  volume: number;
  mode: EndMode;
  onCycle: () => void;
  onToggle: () => void;
  onLocate: () => void;
  onSeek: (fraction: number) => void;
  onVolume: (volume: number) => void;
  onMuteToggle: () => void;
}

export function MiniPlayer({ trackId, playerRef, name, tags, peaks, progress, time, playing, volume, mode, onCycle, onToggle, onLocate, onSeek, onVolume, onMuteToggle }: MiniPlayerProps) {
  const path = useMemo(() => waveformPath(peaks), [peaks]);
  const current = modes[mode];
  const [expansion, setExpansion] = useState(1);
  // Separate the controls before growing the waveform between them.
  const rows = Math.min(1, expansion * 104 / 44);
  const detail = Math.max(0, (expansion * 104 - 44) / 60);
  const inset = 1 - detail;
  const compact = detail === 0;

  useEffect(() => {
    const waveform = playerRef.current?.getWrapper();
    if (!waveform) return;
    const mobile = window.matchMedia('(width < 48rem)');
    // Exclude the compact player and bottom gap. A fixed margin keeps the
    // visibility boundary stable while the player itself changes height.
    // Start expanding at 60% obscured and finish when the waveform leaves.
    const visibleStart = 0.4;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const observer = new IntersectionObserver(entries => {
      const visible = entries[entries.length - 1].intersectionRatio;
      const amount = Math.max(0, 1 - visible / visibleStart);
      setExpansion(!mobile.matches ? 1 : reducedMotion.matches ? Math.round(amount) : amount);
    }, {
      rootMargin: '0px 0px -70px 0px',
      threshold: Array.from({ length: 401 }, (_, i) => i / 1000),
    });
    const update = () => {
      if (mobile.matches) observer.observe(waveform);
      else {
        observer.disconnect();
        setExpansion(1);
      }
    };
    update();
    mobile.addEventListener('change', update);
    return () => {
      mobile.removeEventListener('change', update);
      observer.disconnect();
    };
  }, [playerRef, trackId]);

  return (
    <aside aria-label="Now playing" className="fixed bottom-3 left-3 z-50 w-[min(360px,calc(100vw-1.5rem))] rounded-2xl border border-[var(--archive-edge)] bg-linear-to-br from-[var(--archive-pane-hover)] to-[var(--archive-pane-deep)] shadow-2xl shadow-black/50 sm:bottom-4 sm:left-4"
      style={{ padding: `${6 + expansion * 6}px ${8 + expansion * 8}px` }}>
      <div className="flex items-center justify-between gap-1"
        style={{ paddingLeft: `calc(${28 * inset}% + ${8 * inset}px)`, paddingRight: 48 * inset }}>
        <div className="min-w-0">
          <button type="button" onClick={onLocate} title={name} className="block max-w-full truncate text-left font-semibold text-foreground hover:text-accent"
            style={{ height: 44 - detail * 20, fontSize: 14 + detail * 2 }}>{name}</button>
          <p aria-hidden={compact} className="truncate text-[13px] leading-5 text-muted-foreground"
            style={{ height: detail * 20, opacity: detail }}>{tags}</p>
        </div>
        <button type="button" onClick={onCycle} title={`${current.label} — ${current.description}`}
          aria-label={`Playback mode: ${current.label}. Switch to ${modes[current.next].label}`}
          className="grid size-11 shrink-0 place-items-center rounded-lg text-[var(--archive-accent-light)] hover:bg-accent/10">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d={current.icon}/>
          </svg>
        </button>
      </div>
      <div role="slider" inert={compact} tabIndex={0} aria-label={`Seek ${name}`} aria-valuenow={Math.round(progress)} aria-valuetext={time}
        className="relative cursor-pointer touch-pan-y overflow-hidden rounded focus-visible:outline-accent"
          style={{ height: detail * 44, marginBlock: detail * 8, opacity: detail }}
        onPointerDown={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.button === 0 && rect.width) onSeek((event.clientX - rect.left) / rect.width);
        }}
        onKeyDown={event => {
          const targets: Record<string, number> = { Home: 0, End: 100, ArrowLeft: progress - 1, ArrowDown: progress - 1, ArrowRight: progress + 1, ArrowUp: progress + 1 };
          if (Object.hasOwn(targets, event.key)) {
            event.preventDefault();
            onSeek(targets[event.key] / 100);
          }
        }}>
        <svg aria-hidden="true" viewBox="0 0 320 44" preserveAspectRatio="none" className="h-full w-full" fill="none" strokeWidth="2" strokeLinecap="round">
          <path d={path} stroke="var(--archive-faint)"/>
          <path d={path} stroke="var(--accent)" style={{ clipPath: `inset(0 ${100 - progress}% 0 0)` }}/>
        </svg>
        <span className="absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-foreground" style={{ left: `${progress}%` }}/>
      </div>
      {/* Slide the two rows together, leaving the title and mode accessible between the controls. */}
      <div className="pointer-events-none relative flex items-center gap-3 text-muted-foreground"
        style={{ marginTop: -44 * (1 - rows) }}>
        <div className="pointer-events-auto mr-auto flex min-w-0 items-center"
          style={{ width: `calc(${28 * inset}% + ${128 * detail}px)` }}>
          <button type="button" onClick={onMuteToggle} aria-label={volume ? 'Mute' : 'Unmute'}
            title={volume ? 'Mute' : 'Unmute'}
            className="-ml-2 grid h-11 w-9 shrink-0 place-items-center rounded-lg hover:bg-accent/10 hover:text-foreground">
            <svg aria-hidden="true" className="size-5 shrink-0" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" fill="none" strokeLinejoin="round" strokeLinecap="round">
              <path d="M2 9h4l5-4v14l-5-4H2z"/>
              <path d={volume ? 'M15 9q3 3 0 6M18 6q6 6 0 12' : 'M16 9l6 6m0-6-6 6'}/>
            </svg>
          </button>
          <input type="range" min="0" max="1" step="0.01" value={volume} aria-label={`Volume for ${name}`}
            onChange={event => onVolume(event.currentTarget.valueAsNumber)} className="h-1 min-w-0 w-full cursor-pointer accent-muted-foreground"/>
        </div>
        <span aria-hidden={compact} className="shrink-0 text-xs tabular-nums"
          style={{ opacity: detail }}>{time}</span>
        <button type="button" onClick={onToggle} aria-label={`${playing ? 'Pause' : 'Play'} ${name}`}
          className="pointer-events-auto grid size-11 shrink-0 place-items-center rounded-full bg-[var(--archive-primary)] text-white hover:bg-[var(--archive-primary-hover)]">
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
            <path d={playing ? 'M5 3h5v18H5zM14 3h5v18h-5z' : 'M6 3v18l15-9z'}/>
          </svg>
        </button>
      </div>
    </aside>
  );
}
