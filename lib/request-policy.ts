import type { NextRequest } from 'next/server';

// Compare the browser's origin to the original Host preserved by the proxy.
// Never use client-provided forwarding headers to choose a redirect destination.
export function allowsRequest(req: NextRequest) {
  const host = req.headers.get('host')?.toLowerCase();
  const allowed = process.env.ARCHIVE_ALLOWED_HOSTS?.toLowerCase().split(',').map(h => h.trim()).filter(Boolean);
  if (process.env.ARCHIVE_ALLOWED_HOSTS?.trim() && (!host || !allowed?.includes(host))) return false;
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.get('origin');
  if (origin === null) return true; // Non-browser clients still require authentication.
  if (!host) return false;
  return origin === 'https://' + host ||
    (process.env.NODE_ENV !== 'production' && origin === 'http://' + host);
}
