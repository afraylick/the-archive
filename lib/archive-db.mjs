// Shared by the Node server and offline tools. One writer per storage root.
// The database never opens implicitly in create mode on a running installation.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const databaseName = 'recordings.sqlite';
export const markerName = 'storage-format.json';
const format = 'songie-sqlite-v1';

export function storageFormat(root) {
  const database = fs.existsSync(path.join(root, databaseName));
  const marker = fs.existsSync(path.join(root, markerName));
  if (!database && !marker) return 'json';
  if (!database || !marker || fs.existsSync(path.join(root, 'data.json')) ||
      JSON.parse(fs.readFileSync(path.join(root, markerName), 'utf8')).format !== format) {
    throw new Error('Incomplete or mixed recording stores. Restore a verified archive.');
  }
  return 'sqlite';
}

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    work();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function prepareWriter(db) {
  const put = db.prepare(`INSERT INTO recordings(id, metadata) VALUES (?, ?)
    ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata
    WHERE recordings.metadata <> excluded.metadata`);
  const peaks = db.prepare(`INSERT INTO waveforms(id, samples) VALUES (?, ?)
    ON CONFLICT(id) DO UPDATE SET samples=excluded.samples WHERE waveforms.samples <> excluded.samples`);
  const remove = db.prepare('DELETE FROM waveforms WHERE id=?');
  return (record, clear = false) => {
    const { waveformPeaks, ...metadata } = record;
    if (!metadata.id || typeof metadata.id !== 'string' || metadata.id.includes('\0')) throw new Error('Invalid recording ID');
    put.run(metadata.id, JSON.stringify(metadata));
    // Absence means "unchanged" on metadata-only writes. Only explicit removal
    // or deletion of the parent is allowed to discard cached samples.
    if (clear) remove.run(metadata.id);
    else if (waveformPeaks !== undefined) peaks.run(metadata.id, JSON.stringify(waveformPeaks));
  };
}

export function createDatabase(root, records) {
  const file = path.join(root, databaseName);
  if (fs.existsSync(path.join(root, 'data.json'))) throw new Error('Use a separate migration directory');
  fs.closeSync(fs.openSync(file, 'wx', 0o600));
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA journal_mode=DELETE;
      PRAGMA synchronous=FULL;
      PRAGMA foreign_keys=ON;
      PRAGMA user_version=1;
      CREATE TABLE state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL) STRICT;
      INSERT INTO state VALUES (1, 1);
      CREATE TABLE recordings (
        position INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
        metadata TEXT NOT NULL CHECK(json_valid(metadata) AND json_extract(metadata,'$.id') IS id)
      ) STRICT;
      CREATE TABLE waveforms (
        id TEXT PRIMARY KEY REFERENCES recordings(id) ON DELETE CASCADE,
        samples TEXT NOT NULL CHECK(json_valid(samples))
      ) STRICT;`);
    const put = prepareWriter(db);
    transaction(db, () => {
      for (const record of records) put(record);
      if (db.prepare('SELECT count(*) AS n FROM recordings').get().n !== records.length) throw new Error('Duplicate recording IDs');
    });
  } finally { db.close(); }
  fs.writeFileSync(path.join(root, markerName), JSON.stringify({ format }), { mode: 0o600, flag: 'wx' });
}

export function openDatabase(root, readOnly = false) {
  if (storageFormat(root) !== 'sqlite') throw new Error('SQLite storage required');
  const file = path.join(root, databaseName);
  const db = new DatabaseSync(file, { readOnly });
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;');
    if (!readOnly) db.exec('PRAGMA synchronous=FULL');
    if (db.prepare('PRAGMA user_version').get().user_version !== 1 ||
        db.prepare('PRAGMA journal_mode').get().journal_mode !== 'delete') throw new Error('Unsupported archive database');
    const revision = db.prepare('SELECT revision FROM state WHERE singleton=1');
    if (!revision.get()) throw new Error('Missing recording store state');
    const one = db.prepare('SELECT metadata FROM recordings WHERE id=?');
    const samples = db.prepare('SELECT samples FROM waveforms WHERE id=?');
    const put = readOnly ? null : prepareWriter(db);
    return {
      close: () => db.close(),
      revision: () => revision.get().revision,
      count: () => db.prepare('SELECT count(*) AS n FROM recordings').get().n,
      verify() {
        if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
            db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Archive database integrity check failed');
      },
      read(id) {
        const row = one.get(id);
        return row ? JSON.parse(row.metadata) : undefined;
      },
      waveform(id) {
        const row = samples.get(id);
        return row ? JSON.parse(row.samples) : undefined;
      },
      records(mode = 'metadata') {
        const rows = [];
        const query = mode === 'full'
          ? 'SELECT metadata, samples FROM recordings LEFT JOIN waveforms USING(id) ORDER BY position'
          : mode === 'index'
            ? 'SELECT metadata, EXISTS(SELECT 1 FROM waveforms w WHERE w.id=r.id) AS hasPeaks FROM recordings r ORDER BY position'
            : 'SELECT metadata FROM recordings ORDER BY position';
        for (const row of db.prepare(query).iterate()) {
          const item = JSON.parse(row.metadata);
          if (mode === 'index') item.waveformAvailable = Boolean(row.hasPeaks);
          if (mode === 'full' && row.samples !== null) item.waveformPeaks = JSON.parse(row.samples);
          rows.push(item);
        }
        return rows;
      },
      save(records, options = {}) {
        if (!put || !Array.isArray(records)) throw new Error('Invalid recording write');
        const { id, clearWaveform = false, append = false } = options;
        transaction(db, () => {
          if (id !== undefined) {
            if (records.length !== 1 || records[0].id !== id || !one.get(id)) throw new Error('Missing or mismatched recording');
            put(records[0], clearWaveform);
          } else {
            const ids = new Set();
            for (const item of records) {
              if (ids.has(item.id) || (append && one.get(item.id))) throw new Error('Duplicate recording ID');
              ids.add(item.id);
              put(item);
            }
            if (!append) {
              const remove = db.prepare('DELETE FROM recordings WHERE id=?');
              for (const row of db.prepare('SELECT id FROM recordings').all()) if (!ids.has(row.id)) remove.run(row.id);
            }
          }
          db.exec('UPDATE state SET revision=revision+1 WHERE singleton=1');
        });
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
