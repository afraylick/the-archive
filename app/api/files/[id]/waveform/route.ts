import { readRecords, saveRecords } from '@/lib/recordings';
import { recordingAccess } from '@/lib/recording-access';
import { getIndexedWaveform } from '@/lib/archive-index';
import { NextRequest, NextResponse } from 'next/server';
import { getUploadPath, isSafeStorageId } from '@/lib/storage';
import { generateServerWaveform } from '@/lib/server-waveform';
import { WAVEFORM_CACHE_VERSION } from '@/lib/waveform';
import fs from 'fs';

interface AudioFileRecord {
  id: string;
  waveformPeaks?: number[][];
  waveformDuration?: number;
  waveformCacheVersion?: number;
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const accessError = recordingAccess(req, (await params).id, 'edit');
  if (accessError) return accessError;
  const { id } = await params;

  try {
    if (!isSafeStorageId(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
    const filePath = getUploadPath(id);
    if (!fs.existsSync(filePath)) {
      return NextResponse.json({ error: 'Audio file not found' }, { status: 404 });
    }

    const generated = await generateServerWaveform(filePath);
    const latestAccess = recordingAccess(req, id, 'edit');
    if (latestAccess) return latestAccess;
    const current = readRecords<AudioFileRecord>(id);
    const file = current.find(item => item.id === id);
    if (!file || !fs.existsSync(filePath)) {
      return NextResponse.json({ error: 'File was deleted during generation' }, { status: 404 });
    }
    file.waveformPeaks = generated.waveformPeaks;
    file.waveformDuration = generated.waveformDuration;
    file.waveformCacheVersion = WAVEFORM_CACHE_VERSION;
    saveRecords(current, id);

    return NextResponse.json({
      waveformPeaks: generated.waveformPeaks,
      waveformDuration: generated.waveformDuration,
      waveformCacheVersion: WAVEFORM_CACHE_VERSION,
      generator: generated.generator,
    });
  } catch (error) {
    console.error('Server waveform generation failed for', id, error);
    return NextResponse.json({ error: 'Waveform generation failed' }, { status: 500 });
  }
}


export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const accessError = recordingAccess(req, (await params).id, 'read');
  if (accessError) return accessError;
  const { id } = await params;
  if (!isSafeStorageId(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  try {
    const waveform = getIndexedWaveform(id);
    if (!waveform) return NextResponse.json({ error: 'Recording not found' }, { status: 404 });
    return NextResponse.json(waveform, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'Failed to load waveform' }, { status: 500 });
  }
}
