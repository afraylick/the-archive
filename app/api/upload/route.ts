import { appendRecords } from '@/lib/recordings';
import { reserveUploadQuota } from '@/lib/upload-quota';
import { selectedArchive, canManageArchive } from '@/lib/archives';
import { resolveCollectionMemberships } from '@/lib/collections';
import { cleanupStorageFile } from '@/lib/storage';
import { receiveUpload, validateAudioUpload, UploadError } from '@/lib/stream-upload';
import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser, type UserId } from '@/lib/auth';
import { randomUUID } from 'node:crypto';
import fs from 'fs';
import { getCreatedAtWithYear, getRecordedDateFromFilename } from '@/lib/recorded-date';
import { generateServerWaveform } from '@/lib/server-waveform';
import { ensureStorageDirs, getUploadPath } from '@/lib/storage';
import { WAVEFORM_CACHE_VERSION } from '@/lib/waveform';

interface UploadMetadata {
  instrument?: string;
  vibe?: string;
  instruments?: string[];
  vibes?: string[];
  collections?: string[];
  finish?: string;
  colorTags?: string[];
  year?: number;
  createdAt?: string;
  rating?: number;
  notes?: string;
}

const MAX_UPLOAD_FILES = 200;
const MAX_UPLOAD_FILE_BYTES = 500 * 1024 * 1024;
const MAX_UPLOAD_TOTAL_BYTES = 5 * 1024 * 1024 * 1024;
const MAX_TAGS_PER_CATEGORY = 25;
const MAX_TAG_LENGTH = 80;
const MAX_NOTES_LENGTH = 10000;

interface AudioFileRecord {
  id: string;
  name: string;
  instrument: string;
  vibe: string;
  instruments: string[];
  vibes: string[];
  finish: string;
  collections: string[];
  likedBy: string[];
  stems?: {
    id: string;
    name: string;
    uploadedAt: string;
  };
  colorTags: string[];
  waveformPeaks?: number[][];
  waveformDuration?: number;
  waveformCacheVersion?: number;
  year: number;
  createdAt: string;
  ratings: Partial<Record<UserId, number>>;
  ratingUpdatedAt?: Partial<Record<UserId, string>>;
  myRating: number;
  userRating: number;
  notes: string;
  comments: {
    id: string;
    text: string;
    timestamp?: number;
    userId: string;
    userName: string;
    createdAt: string;
  }[];
  uploadedAt: string;
}

const deriveFinishFromFilename = (filename: string) => filename.toLowerCase().includes('ste-0') ? 'Recorder' : 'Voice Memo';
const cleanTagArray = (tags: unknown) => Array.isArray(tags)
  ? Array.from(new Set(tags
      .map(tag => String(tag).trim())
      .filter(Boolean)
      .slice(0, MAX_TAGS_PER_CATEGORY)
      .map(tag => tag.slice(0, MAX_TAG_LENGTH))
    ))
  : [];

export async function POST(req: NextRequest) {
  let quota: ReturnType<typeof reserveUploadQuota> | undefined;
  let staged: Awaited<ReturnType<typeof receiveUpload>> | undefined;
  const uncommitted: string[] = [];
  try {
    const user = getSessionUser(req);
    if (!user) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
    }

    const archive = selectedArchive(user, req.nextUrl.searchParams.get('archive'));
    if (!archive || !canManageArchive(archive, user)) return NextResponse.json({ error: 'Choose your own archive to upload' }, { status: 403 });
    quota = reserveUploadQuota(user.id);
    staged = await receiveUpload(req, { files: MAX_UPLOAD_FILES, fileBytes: MAX_UPLOAD_FILE_BYTES, totalBytes: MAX_UPLOAD_TOTAL_BYTES, fileField: 'files', onFileBytes: quota.addBytes });
    const files = staged.files;
    if (files.length === 0) {
      return NextResponse.json({ error: 'No files uploaded' }, { status: 400 });
    }
    if (files.length > MAX_UPLOAD_FILES) {
      return NextResponse.json({ error: `Upload is limited to ${MAX_UPLOAD_FILES} files at a time` }, { status: 413 });
    }
    const totalSize = files.reduce((sum, file) => sum + file.size, 0);
    if (files.some(file => file.size > MAX_UPLOAD_FILE_BYTES) || totalSize > MAX_UPLOAD_TOTAL_BYTES) {
      return NextResponse.json({ error: 'Upload is too large' }, { status: 413 });
    }

    ensureStorageDirs();

    const additions: AudioFileRecord[] = [];

    const results: { id: string; name: string }[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const rawMetadata = staged.fields.get(`metadata[${i}]`);
      let metadata: UploadMetadata;
      try { metadata = rawMetadata ? JSON.parse(rawMetadata) as UploadMetadata : {}; }
      catch { throw new UploadError('Invalid upload metadata'); }
      if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new UploadError('Invalid upload metadata');

      if (metadata.finish !== undefined && (typeof metadata.finish !== 'string' || metadata.finish.length > 80)) throw new UploadError('Invalid finish');
      if (metadata.createdAt !== undefined && (typeof metadata.createdAt !== 'string' || !Number.isFinite(Date.parse(metadata.createdAt)))) throw new UploadError('Invalid recorded date');
      if (metadata.notes !== undefined && (typeof metadata.notes !== 'string' || metadata.notes.length > MAX_NOTES_LENGTH)) throw new UploadError('Use up to 10,000 characters per note');
      const ext = validateAudioUpload(file);
      const filename = `${Date.now()}-${randomUUID()}${ext}`;
      const filepath = getUploadPath(filename);

      // Save file
      fs.renameSync(file.path, filepath);
      uncommitted.push(filepath);

      // Save metadata
      const instruments = Array.isArray(metadata.instruments)
        ? cleanTagArray(metadata.instruments)
        : metadata.instrument
          ? cleanTagArray([metadata.instrument])
          : [];
      const vibes = Array.isArray(metadata.vibes)
        ? cleanTagArray(metadata.vibes)
        : metadata.vibe
          ? cleanTagArray([metadata.vibe])
          : [];
      const collections = cleanTagArray(metadata.collections);
      const filenameRecordedDate = getRecordedDateFromFilename(file.name);
      const detectedCreatedAt = metadata.createdAt || filenameRecordedDate?.createdAt || new Date().toISOString();
      const detectedYear = new Date(detectedCreatedAt).getFullYear();
      const year = Number.isInteger(metadata.year) && metadata.year! >= 1900 && metadata.year! <= 2100
        ? metadata.year!
        : filenameRecordedDate?.year || detectedYear;
      const createdAt = getCreatedAtWithYear(detectedCreatedAt, year);
      const finish = metadata.finish || (filenameRecordedDate ? 'Tracked' : deriveFinishFromFilename(file.name));
      const adamRating = Number.isFinite(metadata.rating) ? Math.max(0, Math.min(5, Math.round(metadata.rating || 0))) : 0;
      let generatedWaveform: Awaited<ReturnType<typeof generateServerWaveform>> | null = null;
      try {
        generatedWaveform = await generateServerWaveform(filepath);
      } catch (error) {
        console.error('Uploaded waveform generation failed for', file.name, error);
      }
      const newEntry = {
        id: filename,
        archiveId: archive.id,
        uploadedBy: user.id,
        uploadedByName: user.name,
        name: file.name,
        instrument: instruments[0] || '',
        vibe: vibes[0] || '',
        instruments,
        vibes,
        finish,
        collections,
        likedBy: [],
        colorTags: cleanTagArray(metadata.colorTags).slice(0, 10),
        waveformPeaks: generatedWaveform?.waveformPeaks,
        waveformDuration: generatedWaveform?.waveformDuration,
        waveformCacheVersion: generatedWaveform ? WAVEFORM_CACHE_VERSION : undefined,
        year,
        createdAt,
        ratings: { [user.id]: adamRating },
        ratingUpdatedAt: adamRating > 0 ? { [user.id]: new Date().toISOString() } : {},
        myRating: user.id === 'adam' ? adamRating : 0,
        userRating: 0,
        notes: typeof metadata.notes === 'string' ? metadata.notes.slice(0, MAX_NOTES_LENGTH) : '',
        comments: [],
        uploadedAt: new Date().toISOString(),
      };
      additions.push(newEntry);
      results.push({ id: filename, name: file.name });
    }

    const latestUser = getSessionUser(req);
    const latestArchive = latestUser && selectedArchive(latestUser, archive.id);
    if (!latestUser || !latestArchive || !canManageArchive(latestArchive, latestUser)) throw new Error('Archive access changed during upload');
    const names = [...new Set(additions.flatMap(record => record.collections))];
    const keys = resolveCollectionMemberships(names, user);
    const keysByName = new Map(names.map((name, index) => [name, keys[index]]));
    additions.forEach(record => { record.collections = record.collections.map(name => keysByName.get(name)!); });
    quota.assertCapacity();
    appendRecords(additions);
    uncommitted.length = 0;

    return NextResponse.json({ message: 'Files uploaded successfully', results });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: error instanceof UploadError ? error.message : 'Upload failed' }, { status: error instanceof UploadError ? error.status : 500 });
  } finally {
    for (const file of uncommitted) cleanupStorageFile(file);
    staged?.cleanup();
    quota?.release();
  }
}
