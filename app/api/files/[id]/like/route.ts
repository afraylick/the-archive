import { readRecords, saveRecords } from '@/lib/recordings';
import { recordingAccess } from '@/lib/recording-access';
import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';

interface AudioFileRecord {
  id: string;
  likedBy?: string[];
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const accessError = recordingAccess(req, (await params).id, 'read');
  if (accessError) return accessError;
  const { id } = await params;

  try {
    const user = getSessionUser(req);
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const { liked } = await req.json() as { liked?: boolean };
    if (typeof liked !== 'boolean') return NextResponse.json({ error: 'Choose like or unlike' }, { status: 400 });
    const denied = recordingAccess(req, id, 'read');
    if (denied) return denied;
    const data = readRecords<AudioFileRecord>(id);
    const index = data.findIndex(file => file.id === id);

    if (index === -1) {
      return NextResponse.json({ error: 'File not found' }, { status: 404 });
    }
    const likedBy = new Set(Array.isArray(data[index].likedBy) ? data[index].likedBy : []);
    if (liked) {
      likedBy.add(user.id);
    } else {
      likedBy.delete(user.id);
    }

    const nextLikedBy = Array.from(likedBy);
    data[index] = { ...data[index], likedBy: nextLikedBy };
    saveRecords(data, id);

    return NextResponse.json({
      liked: nextLikedBy.includes(user.id),
      likedBy: nextLikedBy.includes(user.id) ? [user.id] : [],
    });
  } catch {
    return NextResponse.json({ error: 'Like update failed' }, { status: 500 });
  }
}
