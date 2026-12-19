import { readRecords, appendRecords } from '@/lib/recordings';
import { reserveUploadQuota } from '@/lib/upload-quota';
import { recordingArchiveId, archiveForRecording, canEditRecording } from '@/lib/archives';
import { recordingAccess } from '@/lib/recording-access';
import { readCollections, collectionKeys, canAccessCollection, canEditCollection } from '@/lib/collections';
import { cleanupStorageFile } from '@/lib/storage';
import { receiveUpload, validateAudioUpload, UploadError } from '@/lib/stream-upload';
import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getSessionUser, type UserId } from '@/lib/auth';
import { generateServerWaveform } from '@/lib/server-waveform';
import { ensureStorageDirs, getUploadsDir, isSafeStorageId } from '@/lib/storage';
import { WAVEFORM_CACHE_VERSION } from '@/lib/waveform';

interface AudioComment {
  id: string;
  text: string;
  timestamp?: number;
  userId: string;
  userName: string;
  createdAt: string;
}

interface AudioFileRecord {
  trashedAt?: string;
  id: string;
  archiveId?: string;
  projectId?: string;
  name?: string;
  originalName?: string;
  instrument?: string;
  vibe?: string;
  instruments?: string[];
  vibes?: string[];
  finish?: string;
  collections?: string[];
  colorTags?: string[];
  year?: number;
  createdAt?: string;
  uploadedAt?: string;
  uploadedBy?: string;
  uploadedByName?: string;
  ratings?: Partial<Record<UserId, number>>;
  ratingUpdatedAt?: Partial<Record<UserId, string>>;
  likedBy?: string[];
  notes?: string;
  comments?: AudioComment[];
}

const MAX_UPLOAD_FILE_BYTES = 30 * 1024 * 1024;
const MAX_NOTES_LENGTH = 10000;
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const accessError = recordingAccess(req, (await params).id, 'archive');
  if (accessError) return accessError;
  const { id: projectId } = await params;

  let quota: ReturnType<typeof reserveUploadQuota> | undefined;
  let staged: Awaited<ReturnType<typeof receiveUpload>> | undefined;
  let uncommitted: string | undefined;
  try {
    const user = getSessionUser(req);
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (!isSafeStorageId(projectId)) {
      return NextResponse.json({ error: 'Invalid project id' }, { status: 400 });
    }

    quota = reserveUploadQuota(user.id);
    staged = await receiveUpload(req, { files: 1, fileBytes: MAX_UPLOAD_FILE_BYTES, totalBytes: MAX_UPLOAD_FILE_BYTES, fileField: 'file', onFileBytes: quota.addBytes });
    const file = staged.files[0];
    const notesValue = staged.fields.get('notes');
    if (!file || file.size === 0) return NextResponse.json({ error: 'Choose one audio file to upload' }, { status: 400 });
    if (file.size > MAX_UPLOAD_FILE_BYTES) {
      return NextResponse.json({ error: 'Audio uploads are limited to 30 MB' }, { status: 413 });
    }

    const extension = validateAudioUpload(file);

    ensureStorageDirs();
    const data = readRecords<AudioFileRecord>(projectId);
    const project = data.find(item => item.id === projectId && !item.projectId);
    if (!project) {
      return NextResponse.json({ error: 'Song project not found' }, { status: 404 });
    }

    const now = new Date();
    const storageId = `${Date.now()}-${Math.random().toString(36).slice(2, 11)}${extension}`;
    const filePath = path.join(getUploadsDir(), storageId);
    fs.renameSync(file.path, filePath);
    uncommitted = filePath;

    let generatedWaveform: Awaited<ReturnType<typeof generateServerWaveform>> | null = null;
    try {
      generatedWaveform = await generateServerWaveform(filePath);
    } catch (error) {
      console.error('Version waveform generation failed for', file.name, error);
    }

    const upload: AudioFileRecord & {
      myRating: number;
      userRating: number;
      waveformPeaks?: number[][];
      waveformDuration?: number;
      waveformCacheVersion?: number;
    } = {
      id: storageId,
      projectId,
      archiveId: recordingArchiveId(project),
      name: project.name || file.name,
      originalName: file.name.slice(0, 255),
      instrument: project.instrument || '',
      vibe: project.vibe || '',
      instruments: Array.isArray(project.instruments) ? project.instruments : [],
      vibes: Array.isArray(project.vibes) ? project.vibes : [],
      finish: project.finish || '',
      collections: Array.isArray(project.collections) ? project.collections : [],
      colorTags: Array.isArray(project.colorTags) ? project.colorTags : [],
      year: now.getFullYear(),
      createdAt: now.toISOString(),
      uploadedAt: now.toISOString(),
      uploadedBy: user.id,
      uploadedByName: user.name,
      ratings: {},
      ratingUpdatedAt: {},
      myRating: 0,
      userRating: 0,
      likedBy: [],
      notes: typeof notesValue === 'string' ? notesValue.slice(0, MAX_NOTES_LENGTH) : '',
      comments: [],
      waveformPeaks: generatedWaveform?.waveformPeaks,
      waveformDuration: generatedWaveform?.waveformDuration,
      waveformCacheVersion: generatedWaveform ? WAVEFORM_CACHE_VERSION : undefined,
    };

    const collections = readCollections();
    const editableKeys = new Set(collections.filter(collection => canAccessCollection(collection, user) && canEditCollection(collection, user)).flatMap(collectionKeys));
    upload.collections = (upload.collections || []).filter(key => editableKeys.has(key));
    const latestAccess = recordingAccess(req, projectId, 'archive');
    if (latestAccess) return latestAccess;
    quota.assertCapacity();
    const parentExists = readRecords<AudioFileRecord>(projectId).some(item => item.id === projectId && !item.projectId && !item.trashedAt);
    if (!parentExists) {
      fs.unlinkSync(filePath);
      return NextResponse.json({ error: 'Song project was deleted during upload' }, { status: 404 });
    }
    appendRecords([upload]);
    uncommitted = undefined;
    const namesByKey = new Map(collections.flatMap(collection => collectionKeys(collection).map(key => [key, collection.name] as const)));
    return NextResponse.json({ upload: { ...upload, canEdit: canEditRecording(upload, user), canUploadVersion: true, archiveOwnerId: archiveForRecording(upload)?.ownerId, collections: [...new Set((upload.collections || []).map(key => namesByKey.get(key)!))] } }, { status: 201 });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: error instanceof UploadError ? error.message : 'Upload failed' }, { status: error instanceof UploadError ? error.status : 500 });
    } finally {
    if (uncommitted) cleanupStorageFile(uncommitted);
    staged?.cleanup();
    quota?.release();
  }
}
