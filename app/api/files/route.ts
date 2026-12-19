import { recordingStore } from '@/lib/recordings';
import { readArchives, selectedArchive, canReadRecording, canEditRecording, archiveForRecording, recordingArchiveId } from '@/lib/archives';
import { readCollections, canAccessCollection, collectionTrackIds, collectionKeys } from '@/lib/collections';
import { getArchiveIndex } from '@/lib/archive-index';
import { getArchivePalette } from '@/lib/archive-palettes';
import { getLegacyCommentId } from '@/lib/comment-id';
import { NextResponse } from 'next/server';
import { getSessionUser, type UserId } from '@/lib/auth';
import fs from 'fs';
import type { NextRequest } from 'next/server';
import { getDataFilePath, getUploadPath, isSafeStorageId } from '@/lib/storage';

interface AudioFileRecord {
  id: string;
  archiveId?: string;
  trashedAt?: string;
  projectId?: string;
  defaultVersionId?: string;
  variationType?: 'linked';
  linkedAt?: string;
  linkedBy?: string;
  uploadedBy?: string;
  uploadedByName?: string;
  interactionUserIds?: string[];
  name?: string;
  originalName?: string;
  instrument?: string;
  vibe?: string;
  instruments?: string[];
  vibes?: string[];
  finish?: string;
  collections?: string[];
  colorTags?: string[];
  waveformPeaks?: number[][];
  waveformDuration?: number;
  waveformCacheVersion?: number;
  year?: number;
  createdAt?: string;
  uploadedAt?: string;
  rating?: number;
  myRating?: number;
  userRating?: number;
  ratings?: Partial<Record<UserId, number>>;
  ratingUpdatedAt?: Partial<Record<UserId, string>>;
  likedBy?: string[];
  stems?: {
    id: string;
    name: string;
    uploadedAt: string;
  };
  notes?: string;
  comments?: {
    id?: string;
    text: string;
    timestamp?: number;
    userId?: string;
    userName?: string;
    createdAt?: string;
  }[];
}

const TAG_NORMALIZATIONS: Record<string, string> = {
  'electric guitar': 'E. Guitar',
  'e. guitar': 'E. Guitar',
  'acoustic guitar': 'Acoustic',
};

const normalizeTag = (tag: string) => TAG_NORMALIZATIONS[tag.toLowerCase()] || tag;

const getRating = (file: AudioFileRecord, userId: UserId) => file.ratings?.[userId] || 0;

const getInteractionUserIds = (versions: AudioFileRecord[]) => {
  const userIds = new Set<string>();

  versions.forEach(version => {
    Object.entries(version.ratings || {}).forEach(([userId, rating]) => {
      if ((rating || 0) > 0) userIds.add(userId);
    });
    (Array.isArray(version.likedBy) ? version.likedBy : []).forEach(userId => userIds.add(userId));
    (Array.isArray(version.comments) ? version.comments : []).forEach(comment => {
      if (comment.userId) userIds.add(comment.userId);
    });
    if (version.projectId && version.uploadedBy) {
      userIds.add(version.uploadedBy);
    }
  });

  return Array.from(userIds);
};

const getUploadedAtFromId = (id: string | undefined) => {
  const timestampText = id?.match(/^(\d{12,})-/)?.[1];
  if (!timestampText) return undefined;

  const timestamp = Number(timestampText);
  if (!Number.isFinite(timestamp)) return undefined;

  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

const sanitizeFileForUser = (file: AudioFileRecord, userId: UserId, isAdmin: boolean, showAllRatings = isAdmin, ownerId = archiveForRecording(file)?.ownerId || 'adam') => {
  const ratings = file.ratings || {};
  const ratingUpdatedAt = file.ratingUpdatedAt || {};
  const visibleRatings = showAllRatings
    ? ratings
    : {
        [ownerId]: ratings[ownerId] || (ownerId === 'adam' ? file.myRating || 0 : 0),
        [userId]: getRating(file, userId),
      };
  const visibleRatingUpdatedAt = showAllRatings
    ? ratingUpdatedAt
    : {
        [ownerId]: ratingUpdatedAt[ownerId] || '',
        [userId]: ratingUpdatedAt[userId] || '',
      };

  return {
    ...file,
    liked: file.likedBy?.includes(userId) || false,
    likedBy: isAdmin ? (file.likedBy || []) : file.likedBy?.includes(userId) ? [userId] : [],
    ratings: visibleRatings,
    ratingUpdatedAt: visibleRatingUpdatedAt,
    myRating: ratings.adam || file.myRating || 0,
    userRating: getRating(file, userId),
  };
};

export async function GET(req: NextRequest) {
  try {
    const user = getSessionUser(req);
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const collections = readCollections();
    const accessibleCollections = collections.filter(collection => canAccessCollection(collection, user));
    const namesByKey = new Map(accessibleCollections.flatMap(collection => collectionKeys(collection).map(key => [key, collection.name] as const)));
    const collectionId = req.nextUrl.searchParams.get('collection');
    const selectedCollection = collectionId ? accessibleCollections.find(collection => collection.id === collectionId) : undefined;
    if (collectionId && !selectedCollection) return NextResponse.json({ error: 'Collection not found or unavailable' }, { status: 404 });
    const selectedIds = new Set(selectedCollection ? collectionTrackIds(selectedCollection) : []);
    const archiveSnapshot = readArchives();
    const archive = selectedArchive(user, req.nextUrl.searchParams.get('archive'));
    const sanitize = (file: AudioFileRecord) => {
      const source = archiveForRecording(file, archiveSnapshot);
      const canEdit = canEditRecording(file, user, archiveSnapshot);
      const ownerId = source?.ownerId || 'adam';
      const showAll = canEdit || Boolean(selectedCollection?.visibility === 'private' && selectedIds.has(file.id));
      return {
        ...sanitizeFileForUser(file, user.id, canEdit, showAll, ownerId),
        archiveId: recordingArchiveId(file),
        archiveName: source?.name,
        archiveOwnerId: ownerId,
        archivePalette: getArchivePalette(source?.palette).id,
        canEdit,
        canUploadVersion: canReadRecording(file, user, archiveSnapshot),
        collections: [...new Set((file.collections || []).flatMap(key => namesByKey.has(key) ? [namesByKey.get(key)!] : []))],
      };
    };
    const view = req.nextUrl.searchParams.get('view');
    const focused = view === 'player' ? req.nextUrl.searchParams.get('id') : null;
    if (view === 'player' && !focused) return NextResponse.json({ error: 'Recording required' }, { status: 400 });
    const dataFile = getDataFilePath();
    const db = recordingStore();
    if (!db && !fs.existsSync(dataFile) && view !== 'tags' && view !== 'player') {
      return NextResponse.json([]);
    }
    const lightweight = view === 'metadata' || view === 'picker' || view === 'tags' || view === 'player';
    const records = lightweight
      ? getArchiveIndex().metadata as unknown as AudioFileRecord[]
      : (db ? db.records('full') : JSON.parse(fs.readFileSync(dataFile, 'utf8'))) as AudioFileRecord[];
    const allAccessible = req.nextUrl.searchParams.get('scope') === 'accessible';
    // Filter before filesystem checks and normalization. Copy only the fields
    // changed below so browsing never modifies the shared metadata index.
    const visible = records.filter(file => !file.trashedAt && (selectedCollection
      ? selectedIds.has(file.id)
      : canReadRecording(file, user, archiveSnapshot) && (allAccessible || archive?.id === recordingArchiveId(file)))
    );
    // The upload form needs unique choices, and the player needs only one
    // recording. Keep other songs' notes, ratings and comments off the wire.
    const choices = () => ({
      instruments: [...new Set(visible.flatMap(f => f.instruments || (f.instrument ? [f.instrument] : [])).filter(Boolean).map(normalizeTag))],
      vibes: [...new Set(visible.flatMap(f => f.vibes || (f.vibe ? [f.vibe] : [])).filter(Boolean))],
      collections: [...new Set(visible.flatMap(f => f.collections || []).flatMap(key => namesByKey.has(key) ? [namesByKey.get(key)!] : []))],
    });
    if (view === 'tags') return NextResponse.json(choices());
    let data = visible.filter(file => (!focused || file.id === focused) && isSafeStorageId(file.id) && fs.existsSync(getUploadPath(file.id))).map(record => {
      const file: AudioFileRecord = { ...record, ratings: { ...record.ratings } };
      if (file.rating !== undefined && file.myRating === undefined) {
        file.myRating = file.rating;
        file.userRating = 0;
        delete file.rating;
      }
      if (!file.ratings) {
        file.ratings = {};
      }
      file.ratings.adam = file.ratings.adam || file.myRating || 0;
      if (!Array.isArray(file.instruments)) {
        file.instruments = file.instrument ? [file.instrument] : [];
      }
      if (!Array.isArray(file.vibes)) {
        file.vibes = file.vibe ? [file.vibe] : [];
      }
      file.instruments = Array.from(new Set(file.instruments.filter(Boolean).map(normalizeTag)));
      file.vibes = Array.from(new Set(file.vibes.filter(Boolean)));
      if (!Array.isArray(file.colorTags)) {
        file.colorTags = [];
      }
      if (!Array.isArray(file.collections)) {
        file.collections = [];
      }
      file.collections = Array.from(new Set(file.collections.filter(Boolean)));
      if (!Array.isArray(file.likedBy)) {
        file.likedBy = [];
      }
      file.likedBy = Array.from(new Set(file.likedBy.filter(Boolean)));
      if (file.notes === undefined) {
        file.notes = file.comments?.filter(comment => !comment.userId).map(comment => comment.text).join('\n') || '';
      }
      file.comments = Array.isArray(file.comments)
        ? file.comments.filter(comment => comment.userId && comment.text).map((comment, index) => ({
            ...comment,
            id: comment.id || getLegacyCommentId(file.id, index, comment),
            userName: comment.userName || comment.userId || 'Unknown',
            createdAt: comment.createdAt || file.uploadedAt || file.createdAt || new Date(0).toISOString(),
          }))
        : [];
      if (!file.createdAt) {
        const fallbackYear = file.year || new Date(file.uploadedAt || Date.now()).getFullYear();
        file.createdAt = new Date(Date.UTC(fallbackYear, 0, 1)).toISOString();
      }
      if (!file.uploadedAt) {
        file.uploadedAt = getUploadedAtFromId(file.id) || file.createdAt || new Date().toISOString();
      }
      file.instrument = file.instruments[0] || '';
      file.vibe = file.vibes[0] || '';
      file.finish = file.finish || '';
      file.myRating = file.ratings.adam || 0;
      file.userRating = getRating(file, user.id);
      return file;
    });

    if (focused) {
      if (!data.length) return NextResponse.json({ error: 'Recording unavailable' }, { status: 404 });
      const recording = sanitize(data[0]);
      // Only expose linkage in the normal, grouped library response.
      return NextResponse.json({ file: { ...recording, projectId: undefined, defaultVersionId: undefined }, ...choices() });
    }
    // A version shared alone cannot reveal its unshared parent or siblings.
    const visibleIds = new Set(data.map(file => file.id));
    data = data.map(file => file.projectId && !visibleIds.has(file.projectId) ? { ...file, projectId: undefined, defaultVersionId: file.id } : file);
    const projects = data.filter(file => !file.projectId);
    const versions = new Map<string, AudioFileRecord[]>();
    for (const file of data) {
      if (file.projectId) {
        const group = versions.get(file.projectId) || [];
        group.push(file);
        versions.set(file.projectId, group);
      }
    }
    const result = projects.filter(project => !selectedCollection || selectedIds.has(project.id) || (versions.get(project.id) || []).some(file => selectedIds.has(file.id))).map(project => {
      const uploads = (versions.get(project.id) || []).filter(file => !selectedCollection || selectedIds.has(file.id))
        .sort((a, b) => new Date(b.uploadedAt || 0).getTime() - new Date(a.uploadedAt || 0).getTime());

      return {
        ...sanitize(project),
        defaultVersionId: selectedCollection && !selectedIds.has(project.defaultVersionId || project.id) ? (selectedIds.has(project.id) ? project.id : uploads[0]?.id) : project.defaultVersionId,
        interactionUserIds: canEditRecording(project, user, archiveSnapshot) ? getInteractionUserIds([project, ...uploads]) : undefined,
        uploads: uploads.map(sanitize),
      };
    });
    if (selectedCollection) {
      const order = new Map(collectionTrackIds(selectedCollection).map((id, index) => [id, index]));
      const position = (project: typeof result[number]) => Math.min(...[project.id, ...project.uploads.map(file => file.id)].map(id => order.get(id) ?? Infinity));
      result.sort((a, b) => position(a) - position(b));
    }
    if (view === 'picker') {
      return NextResponse.json(result.map(({ id, name, archiveName, uploads }) => ({
        id, name, archiveName, uploads: uploads.map(({ id, name }) => ({ id, name })),
      })));
    }
    return NextResponse.json(result);
  } catch {
    return NextResponse.json({ error: 'Failed to load files' }, { status: 500 });
  }
}
