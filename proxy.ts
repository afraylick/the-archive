import { allowsRequest } from './lib/request-policy';
import { NextResponse, type NextRequest } from 'next/server';
import { getUserFromSessionToken, SESSION_COOKIE } from './lib/auth';

const PUBLIC_PATHS = ['/login', '/api/session'];
const ADMIN_PATHS = ['/users', '/api/users'];
const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "form-action 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'",
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=()',
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

const withSecurityHeaders = (response: NextResponse) => {
  for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
    response.headers.set(header, value);
  }
  return response;
};

const isPublicPath = (pathname: string) => (
  PUBLIC_PATHS.some(path => pathname === path || pathname.startsWith(`${path}/`))
);

const isAdminPath = (pathname: string) => (
  ADMIN_PATHS.some(path => pathname === path || pathname.startsWith(`${path}/`))
);

// Next requires an absolute Location. Only substitute a verified public Host.
function redirectTarget(request: NextRequest, path: string) {
  const host = request.headers.get('host');
  if (host && process.env.ARCHIVE_ALLOWED_HOSTS?.trim()) {
    const protocol = process.env.NODE_ENV === 'production' ? 'https:' : request.nextUrl.protocol;
    return new URL(path, `${protocol}//${host}`);
  }
  return new URL(path, request.url);
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (!allowsRequest(request)) {
    return withSecurityHeaders(NextResponse.json({ error: 'Host or origin rejected' }, { status: 403 }));
  }

  if (isPublicPath(pathname)) {
    return withSecurityHeaders(NextResponse.next());
  }

  const user = getUserFromSessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!user) {
    if (pathname.startsWith('/api/')) {
      return withSecurityHeaders(NextResponse.json({ error: 'Authentication required' }, { status: 401 }));
    }

    const loginUrl = redirectTarget(request, '/login');
    loginUrl.searchParams.set('next', `${pathname}${request.nextUrl.search}`);
    return withSecurityHeaders(NextResponse.redirect(loginUrl));
  }

  if (isAdminPath(pathname) && !user.isAdmin) {
    if (pathname.startsWith('/api/')) {
      return withSecurityHeaders(NextResponse.json({ error: 'Admin access required' }, { status: 403 }));
    }

    return withSecurityHeaders(NextResponse.redirect(redirectTarget(request, '/')));
  }

  return withSecurityHeaders(NextResponse.next());
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|api/upload$|api/files/[^/]+/(?:stems|uploads)$|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico)$).*)',
  ],
};
