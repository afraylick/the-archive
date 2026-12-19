'use client';
import { archivePaletteStyle, getArchivePalette, type ArchivePaletteId } from '@/lib/archive-palettes';

import { mutateRecording, type MetadataChanges } from '@/lib/recording-mutations';

import { useEffect, useRef, useState, useMemo, use } from 'react';
import WaveSurfer from 'wavesurfer.js';
import { disposePlayer, seekAndPlay, playSafely, getPlaybackAudioUrl } from '@/lib/playback';
import { isValidWaveformCache } from '@/lib/waveform';

declare global {
  var waveSurfers: WaveSurfer[];
  var currentActiveWaveSurfer: WaveSurfer | null;
}

const MOBILE_PLACEHOLDER_WAVEFORM_PEAKS = [[0, 0]];
const MOBILE_PLACEHOLDER_DURATION = 0.001;
const TAG_LABELS: Record<string, string> = {
  'electric guitar': 'E. Guitar',
  'e. guitar': 'E. Guitar',
  'acoustic guitar': 'Acoustic',
};

const displayTag = (tag: string) => TAG_LABELS[tag.toLowerCase()] || tag.replace(/\b\w/g, char => char.toUpperCase());
const normalizeTag = (tag: string) => TAG_LABELS[tag.toLowerCase()] || tag;

const getRatingColor = (rating: number) => {
  const colors = {
    1: 'text-yellow-500',
    2: 'text-lime-500',
    3: 'text-green-500',
    4: 'text-teal-500',
    5: 'text-blue-500',
  };
  return colors[rating as keyof typeof colors] || 'text-yellow-400';
};

const StarIcon = ({ filled }: { filled: boolean }) => (
  <svg className="h-8 w-8" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M12 3.5l2.58 5.23 5.77.84-4.18 4.07.99 5.75L12 16.68l-5.16 2.71.99-5.75-4.18-4.07 5.77-.84L12 3.5z"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
    />
  </svg>
);

const RatingInput = ({ value, onChange }: { value: number; onChange: (rating: number) => void }) => {
  const [hoveredRating, setHoveredRating] = useState(0);
  const displayedRating = hoveredRating || value;

  return (
    <div className="flex space-x-1">
      {[1, 2, 3, 4, 5].map((star) => (
        <button
          key={star}
          type="button"
          aria-label={`Rate ${star} out of 5`}
          aria-pressed={star === value}
          onClick={() => onChange(star)}
          onMouseEnter={() => setHoveredRating(star)}
          onMouseLeave={() => setHoveredRating(0)}
          className={`inline-flex h-10 w-10 items-center justify-center ${star <= displayedRating ? getRatingColor(displayedRating) : 'text-muted-foreground'}`}
        >
          <StarIcon filled={star <= displayedRating} />
        </button>
      ))}
    </div>
  );
};

interface AudioFile {
  archiveId?: string;
  archivePalette?: ArchivePaletteId;
  canEdit?: boolean;
  archiveOwnerId?: string;
  id: string;
  uploads?: AudioFile[];
  name: string;
  instrument?: string;
  vibe?: string;
  instruments?: string[];
  vibes?: string[];
  finish?: string;
  waveformPeaks?: number[][];
  waveformDuration?: number;
  waveformCacheVersion?: number;
  year?: number;
  ratings?: Record<string, number>;
  myRating: number;
  userRating: number;
  comments: { text: string; timestamp?: number }[];
  uploadedAt: string;
}

interface ArchiveUser {
  id: string;
  name: string;
  isAdmin: boolean;
}

const getTags = (file: AudioFile, pluralKey: 'instruments' | 'vibes', singularKey: 'instrument' | 'vibe') => {
  const tags = file[pluralKey];
  if (Array.isArray(tags) && tags.length > 0) return tags.filter(Boolean).map(normalizeTag);
  const tag = file[singularKey];
  return tag ? [normalizeTag(tag)] : [];
};

export default function PlayerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [loadError, setLoadError] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [posting, setPosting] = useState(false);
  const [playbackError, setPlaybackError] = useState('');
  const [file, setFile] = useState<AudioFile | null>(null);
  const [currentUser, setCurrentUser] = useState<ArchiveUser | null>(null);
  const [accountUsers, setAccountUsers] = useState<ArchiveUser[]>([]);
  const [editInstruments, setEditInstruments] = useState<string[]>([]);
  const [editVibes, setEditVibes] = useState<string[]>([]);
  const [instrumentOptions, setInstrumentOptions] = useState<string[]>([]);
  const [vibeOptions, setVibeOptions] = useState<string[]>([]);
  const [editMyRating, setEditMyRating] = useState(0);
  const [newComment, setNewComment] = useState('');
  const waveformRef = useRef<HTMLDivElement>(null);
  const wavesurferRef = useRef<WaveSurfer | null>(null);
  const ownerId = file?.archiveOwnerId || 'adam';
  const canRateOwner = currentUser?.id === ownerId || (ownerId === 'adam' && currentUser?.isAdmin && file?.canEdit);
  const adminName = accountUsers.find(user => user.id === ownerId)?.name || 'Archive Admin';

  const handleUpdate = async () => {
    if (!file) return;
    try {
      const changes: MetadataChanges = {};
      if (JSON.stringify(editInstruments) !== JSON.stringify(getTags(file, 'instruments', 'instrument'))) changes.instruments = editInstruments;
      if (JSON.stringify(editVibes) !== JSON.stringify(getTags(file, 'vibes', 'vibe'))) changes.vibes = editVibes;
      if (Object.keys(changes).length) {
        const committed = await mutateRecording<AudioFile>(id, { operation: 'metadata', changes });
        setFile(prev => prev ? { ...prev, ...committed } : prev);
      }
      if (canRateOwner && editMyRating !== (file.ratings?.[ownerId] ?? file.myRating)) await updateRating(ownerId, editMyRating);
    } catch {
      alert('Failed to update recording');
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const read = async (url: string) => {
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error('Recording unavailable');
      return response.json();
    };
    void Promise.all([
      read('/api/session'),
      read(`/api/files?view=player&scope=accessible&id=${encodeURIComponent(id)}`),
      read(`/api/files/${encodeURIComponent(id)}/waveform`).catch(() => ({})),
    ]).then(([session, result, waveform]) => {
      if (signal.aborted) return;
      if (!session.user) throw new Error('Session expired');
      const f: AudioFile = { ...result.file, ...waveform };
      setCurrentUser(session.user);
      setAccountUsers(session.users);
      setInstrumentOptions([...new Set<string>([...(session.settings?.defaultInstruments || []), ...result.instruments])]);
      setVibeOptions([...new Set<string>([...(session.settings?.defaultVibes || []), ...result.vibes.map(normalizeTag)])]);
      setFile(f);
      setEditInstruments(getTags(f, 'instruments', 'instrument'));
      setEditVibes(getTags(f, 'vibes', 'vibe'));
      setEditMyRating(f.ratings?.[f.archiveOwnerId || 'adam'] ?? f.myRating);
    }).catch(() => { if (!signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [id]);

  // Global spacebar to pause/resume current audio
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || (e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest('button, input, textarea, select, a, summary')))) return;
      const player = wavesurferRef.current;
      if (!player) return;
      e.preventDefault();
      if (player.isPlaying()) player.pause();
      else playSafely(player);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const playbackId = file?.id;
  const playbackPeaks = file?.waveformPeaks;
  const playbackDuration = file?.waveformDuration;
  const playbackVersion = file?.waveformCacheVersion;
  const playbackPalette = file?.archivePalette;
  const playbackFile = useMemo(() => playbackId ? ({ id: playbackId, waveformPeaks: playbackPeaks, waveformDuration: playbackDuration, waveformCacheVersion: playbackVersion, archivePalette: playbackPalette }) : null, [playbackId, playbackPeaks, playbackDuration, playbackVersion, playbackPalette]);

  useEffect(() => {
    const file = playbackFile;
    if (file && waveformRef.current) {
      const cachedWaveform = isValidWaveformCache(file.waveformPeaks, file.waveformDuration, file.waveformCacheVersion);
      const useMobileStreamingFallback = !cachedWaveform;
      wavesurferRef.current = WaveSurfer.create({
        container: waveformRef.current,
        waveColor: '#a3a3a3',
        progressColor: getArchivePalette(file.archivePalette).accent,
        interact: false, // Disable default interact to handle click manually
        backend: 'MediaElement',
        url: getPlaybackAudioUrl(file.id),
        peaks: cachedWaveform ? file.waveformPeaks : useMobileStreamingFallback ? MOBILE_PLACEHOLDER_WAVEFORM_PEAKS : undefined,
        duration: cachedWaveform ? file.waveformDuration : useMobileStreamingFallback ? MOBILE_PLACEHOLDER_DURATION : undefined,
      });
      const mediaElement = wavesurferRef.current.getMediaElement();
      mediaElement.preload = 'metadata';
      mediaElement.setAttribute('playsinline', '');

      const player = wavesurferRef.current;
      const handleError = () => setPlaybackError('Playback failed. Try playing again or reload this page.');
      mediaElement.addEventListener('archiveplaybackerror', handleError);

      // Add to global list
      if (!globalThis.waveSurfers) globalThis.waveSurfers = [];
      globalThis.waveSurfers.push(wavesurferRef.current);

      player.on('error', handleError);
      player.on('pause', () => setPlaying(false));
      player.on('finish', () => setPlaying(false));
      player.on('play', () => {
        setPlaying(true);
        setPlaybackError('');
        globalThis.currentActiveWaveSurfer = wavesurferRef.current;
        globalThis.waveSurfers.forEach(ws => {
          if (ws !== wavesurferRef.current && ws.isPlaying()) {
            ws.pause();
          }
        });
      });

      return () => {
        mediaElement.removeEventListener('archiveplaybackerror', handleError);
        if (globalThis.currentActiveWaveSurfer === player) globalThis.currentActiveWaveSurfer = null;
        if (wavesurferRef.current) {
          // Remove from global list
          globalThis.waveSurfers = globalThis.waveSurfers.filter(ws => ws !== wavesurferRef.current);
          disposePlayer(wavesurferRef.current);
          wavesurferRef.current = null;
        }
      };
    }
  }, [playbackFile]);

  const handleAddComment = async () => {
    if (!file || !newComment.trim() || posting) return;
    setPosting(true);
    try {
      const response = await fetch(`/api/files/${encodeURIComponent(id)}/comments`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: newComment.trim() }),
      });
      if (!response.ok) throw new Error('Comment failed');
      const data = await response.json();
      setFile(prev => prev ? { ...prev, comments: data.comments } : prev);
      setNewComment(current => current === newComment ? '' : current);
    } catch {
      alert('Failed to add comment');
    } finally {
      setPosting(false);
    }
  };

  const updateRating = async (userId: string, rating: number) => {
    const res = await fetch(`/api/files/${encodeURIComponent(id)}/rating`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, rating }),
    });
    if (!res.ok) throw new Error('Rating update failed');
    if (!file) return;
    const ratingData = await res.json() as Pick<AudioFile, 'ratings' | 'myRating' | 'userRating'>;
    setFile(prev => prev ? { ...prev, ...ratingData } : prev);
  };

  if (loadError) return <div role="alert">Recording unavailable. <button onClick={() => window.location.reload()}>Retry</button></div>;
  if (!file) return <div className="bg-background text-foreground min-h-screen flex items-center justify-center">Loading...</div>;

  const instruments = getTags(file, 'instruments', 'instrument');
  const vibes = getTags(file, 'vibes', 'vibe');
  const toggleInstrument = (tag: string) => {
    setEditInstruments(prev => prev.includes(tag) ? prev.filter(item => item !== tag) : [...prev, tag]);
  };
  const toggleVibe = (tag: string) => {
    setEditVibes(prev => prev.includes(tag) ? prev.filter(item => item !== tag) : [...prev, tag]);
  };

  return (
    <div className="container mx-auto p-4 bg-background text-foreground min-h-screen" style={archivePaletteStyle(file.archivePalette)}>
      <h1 className="text-2xl font-bold mb-4 break-words">{file.name}</h1>
      {playbackError && <p role="alert">{playbackError}</p>}
      <div ref={waveformRef} className="mb-4 cursor-pointer" onClick={(e) => {
        if (wavesurferRef.current) {
          const rect = wavesurferRef.current.getWrapper().getBoundingClientRect();
          const x = e.clientX - rect.left;
          const progress = x / rect.width;
          seekAndPlay(wavesurferRef.current, progress);
        }
      }}></div>
      <div className="mb-4 flex gap-3">
        <button type="button" className="rounded bg-accent px-5 py-2 text-accent-foreground" onClick={() => {
          const player = wavesurferRef.current;
          if (player?.isPlaying()) player.pause();
          else if (player) playSafely(player);
        }}>{playing ? 'Pause' : 'Play'}</button>
        <button type="button" className="rounded border border-border px-4 py-2" onClick={() => wavesurferRef.current?.stop()}>Stop</button>
        <a className="ml-auto self-center text-accent" href={`/?archive=${encodeURIComponent(file.archiveId || 'adam')}&track=${encodeURIComponent(file.id)}`}>Back to archive</a>
      </div>
      <div className="mb-4">
        <p className="text-muted-foreground">Instrument: {instruments.map(displayTag).join(', ') || 'None'}</p>
        <p className="text-muted-foreground">Vibe: {vibes.map(displayTag).join(', ') || 'None'}</p>
        <p className="text-muted-foreground">Finish: {file.finish || 'None'}</p>
        <p className="text-muted-foreground">Year: {file.year || 'N/A'}</p>
        <p className="text-muted-foreground">{adminName}&apos;s Rating: {file.ratings?.[ownerId] ?? file.myRating}/5</p>
        {currentUser && currentUser.id !== ownerId && (
          <p className="text-muted-foreground">Your Rating: {file.ratings?.[currentUser.id] || file.userRating}/5</p>
        )}
      </div>
      {file.canEdit && <div className="mb-4">
        <label className="block text-sm font-medium mb-2 text-foreground">Instrument</label>
        <div className="flex flex-wrap gap-2">
          {instrumentOptions.map(option => (
            <button
              key={option}
              type="button"
              onClick={() => toggleInstrument(option)}
              className={`rounded px-2 py-1 text-sm transition ${editInstruments.includes(option) ? 'bg-accent text-accent-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}
            >
              {displayTag(option)}
            </button>
          ))}
        </div>
        <label className="block text-sm font-medium mb-2 mt-2 text-foreground">Vibe</label>
        <div className="flex flex-wrap gap-2">
          {vibeOptions.map(option => (
            <button
              key={option}
              type="button"
              onClick={() => toggleVibe(option)}
              className={`rounded px-2 py-1 text-sm transition ${editVibes.includes(option) ? 'bg-accent text-accent-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}
            >
              {displayTag(option)}
            </button>
          ))}
        </div>
        {canRateOwner && <><label className="block text-sm font-medium mb-2 mt-2 text-foreground">{adminName}&apos;s Rating</label>
        <RatingInput value={editMyRating} onChange={setEditMyRating} /></>}
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {accountUsers.filter(user => user.id !== ownerId && (file.ratings?.[user.id] || 0) > 0).map(user => (
            <div key={user.id}>
              <label className="block text-sm font-medium mb-2 text-foreground">{user.name}</label>
              {ownerId === 'adam' && currentUser?.isAdmin ? <RatingInput value={file.ratings?.[user.id] || 0} onChange={(rating) => { void updateRating(user.id, rating).catch(() => alert('Failed to update rating')); }} /> : <span>{file.ratings?.[user.id] || 0}/5</span>}
            </div>
          ))}
        </div>
        <button onClick={handleUpdate} className="mt-2 bg-accent text-accent-foreground px-4 py-2 rounded hover:bg-accent/80">
          Update
        </button>
      </div>}
      {currentUser && !canRateOwner && (
        <div className="mb-4">
          <label className="block text-sm font-medium mb-2 text-foreground">Your Rating</label>
          <RatingInput value={file.ratings?.[currentUser.id] || file.userRating} onChange={(rating) => { void updateRating(currentUser.id, rating).catch(() => alert('Failed to update rating')); }} />
        </div>
      )}
      {currentUser && <div className="mb-4">
        <h2 className="text-lg font-semibold text-foreground">Comments</h2>
        {file.comments.map((c, i) => (
          <p key={i} className="text-muted-foreground">{c.text}</p>
        ))}
        <textarea
          maxLength={4000} aria-label="Add a comment"
          value={newComment}
          onChange={(e) => setNewComment(e.target.value)}
          className="w-full p-2 border border-border rounded bg-background text-foreground"
          placeholder="Add a comment"
        />
        <button disabled={posting || !newComment.trim()} onClick={handleAddComment} className="mt-2 bg-accent text-accent-foreground px-4 py-2 rounded hover:bg-accent/80">
          Add Comment
        </button>
      </div>}
    </div>
  );
}
