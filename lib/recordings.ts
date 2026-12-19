import fs from 'node:fs';
import path from 'node:path';
import { databaseName, openDatabase, storageFormat } from './archive-db.mjs';
import { readArchive, writeJsonAtomic } from './json-storage';
import { getDataFilePath, getStorageRoot } from './storage';

type Store = ReturnType<typeof openDatabase>;
const state = globalThis as typeof globalThis & { songieStore?: { key: string; db: Store } };

export function recordingStore() {
  const root = getStorageRoot();
  if (storageFormat(root) === 'json') {
    if (process.env.ARCHIVE_STORAGE_FORMAT === 'sqlite') throw new Error('Configured database missing');
    return null;
  }
  const stat = fs.statSync(path.join(root, databaseName));
  const key = `${root}:${stat.dev}:${stat.ino}`;
  if (state.songieStore?.key !== key) {
    state.songieStore?.db.close();
    state.songieStore = undefined;
    state.songieStore = { key, db: openDatabase(root) };
  }
  return state.songieStore.db;
}

// For read-modify-write operations, JSON needs the full file while SQLite
// needs only the affected row. Never await between reading and committing.
export function readRecords<T>(id?: string): T[] {
  const db = recordingStore();
  if (!db) return readArchive<T>();
  if (id === undefined) return db.records() as T[];
  const record = db.read(id);
  return record ? [record] : [];
}

export function saveRecords(records: unknown[], id?: string, clearWaveform = false) {
  const db = recordingStore();
  if (db) db.save(records, { id, clearWaveform });
  else writeJsonAtomic(getDataFilePath(), records);
}

export function appendRecords(records: unknown[]) {
  const db = recordingStore();
  if (db) db.save(records, { append: true });
  else writeJsonAtomic(getDataFilePath(), [...readArchive(), ...records]);
}
