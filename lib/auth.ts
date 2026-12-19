import { allowsRequest } from './request-policy';
import { readArchives, canAccessArchive, DEFAULT_ARCHIVE_ACCOUNT_LIMIT } from './archives';
import { getTaskLimiter } from './task-limiter';
import { writeJsonAtomic } from '@/lib/json-storage';
import { createHmac, timingSafeEqual, randomBytes, scrypt } from 'crypto';
import fs from 'fs';
import path from 'path';
import type { NextRequest } from 'next/server';
import { getArchiveSettings } from './archive-settings';
import { getStorageRoot } from './storage';
import { BUILT_IN_USER_IDS, canEditAccount, canChangeAccountRole, type UserRole } from './roles';

export type UserId = string;

export interface ArchiveUser {
  id: UserId;
  name: string;
  isAdmin: boolean;
  role: UserRole;
  lastLoginAt?: string;
  archiveScopeId?: string;
}

export const SESSION_COOKIE = 'archive_session';
const DEFAULT_DEV_SECRET = 'songie-local-dev-secret';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;

const LEGACY_USERS: ArchiveUser[] = [
  { id: 'adam', name: 'Adam', isAdmin: true, role: 'owner' },
  { id: 'maurer', name: 'Maurer', isAdmin: false, role: 'member' },
  { id: 'wills', name: 'Wills', isAdmin: false, role: 'member' },
  { id: 'jordi', name: 'Jordi', isAdmin: false, role: 'member' },
  { id: 'roland', name: 'Roland', isAdmin: false, role: 'member' },
];

const CLEAN_USERS: ArchiveUser[] = [
  { id: 'adam', name: 'Owner', isAdmin: true, role: 'owner' },
];

const isProduction = () => process.env.NODE_ENV === 'production';

const getSecret = () => {
  const secret = process.env.ARCHIVE_AUTH_SECRET?.trim();
  if (secret) return secret;
  if (isProduction()) {
    throw new Error('ARCHIVE_AUTH_SECRET must be set in production.');
  }
  return DEFAULT_DEV_SECRET;
};
const getCredentialMarker = () => path.join(getStorageRoot(), 'credentials-initialized.json');
const getUsersFile = () => path.join(getStorageRoot(), 'users.json');
const getAccountsFile = () => path.join(getStorageRoot(), 'accounts.json');
const getRetiredIdsFile = () => path.join(getStorageRoot(), 'retired-user-ids.json');
const readRetiredUserIds = (): string[] => {
  const ids = readJsonFile<unknown>(getRetiredIdsFile(), []);
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('Invalid retired account storage');
  return ids;
};
// Never import credentials from a checkout into a separate archive by accident.
const legacyFile = (name: string) => {
  const dir = process.env.ARCHIVE_LEGACY_AUTH_DIR;
  return dir && path.resolve(dir) !== path.resolve(getStorageRoot()) ? path.join(dir, name) : undefined;
};

// Existing credential/account files must never silently become empty stores.
const readJsonFile = <T,>(filePath: string, fallback: T): T => {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw new Error('Account storage is unreadable; restore it from backup');
  }
};

const authLimiter = () => getTaskLimiter('auth', 1, 16);
const validHash = (value: unknown): value is string => typeof value === 'string' && (
  /^[A-Za-z0-9_-]{43}$/.test(value) || /^scrypt-v1\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(value)
);
const derivePassword = (passcode: string, salt: string) => new Promise<Buffer>((resolve, reject) => {
  scrypt(passcode, Buffer.from(salt, 'hex'), 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
    if (error) reject(error);
    else resolve(key);
  });
});
export const hashPasscode = async (passcode: string) => {
  const salt = randomBytes(16).toString('hex');
  return `scrypt-v1$${salt}$${(await derivePassword(passcode, salt)).toString('hex')}`;
};
const hashPasscodeWithSecret = (passcode: string, secret: string) => (
  createHmac('sha256', secret).update(passcode).digest('base64url')
);
const matchesHash = async (stored: string, passcode: string) => {
  if (stored.startsWith('scrypt-v1$')) {
    const [, salt, key] = stored.split('$');
    return timingSafeEqual(Buffer.from(key, 'hex'), await derivePassword(passcode, salt));
  }
  return timingSafeEqualText(stored, hashPasscodeWithSecret(passcode, getSecret())) ||
    timingSafeEqualText(stored, hashPasscodeWithSecret(passcode, DEFAULT_DEV_SECRET));
};

const timingSafeEqualText = (a: string, b: string) => {
  const aBuffer = Buffer.from(a);
  const bBuffer = Buffer.from(b);
  return aBuffer.length === bBuffer.length && timingSafeEqual(aBuffer, bBuffer);
};

const validatePasscode = (passcode: string) => {
  if (typeof passcode !== 'string' || passcode.length > 1024) throw new Error('Invalid password');
  const cleanPasscode = passcode.trim();
  if (!cleanPasscode) throw new Error('Password is required');
  if (isProduction() && cleanPasscode.length < 8) {
    throw new Error('Password must be at least 8 characters');
  }
  return cleanPasscode;
};

const parseConfiguredCodes = (): Partial<Record<UserId, string>> => {
  if (!process.env.ARCHIVE_ACCOUNT_CODES) return {};
  const codes = JSON.parse(process.env.ARCHIVE_ACCOUNT_CODES);
  if (!codes || typeof codes !== 'object' || Array.isArray(codes) || Object.values(codes).some(code => typeof code !== 'string' || !code || code.length > 1024)) throw new Error('Invalid account configuration');
  return codes;
};

export const getUserById = (id: string | undefined) => (
  getAllUsers().find(user => user.id === id)
);

const readCustomUsers = () => {
  const legacy = legacyFile('accounts.json');
  const legacyUsers = legacy ? readJsonFile<ArchiveUser[]>(legacy, []) : [];
  const storageUsers = readJsonFile<ArchiveUser[]>(getAccountsFile(), []);
  const usersById = new Map<string, ArchiveUser>();

  if (![legacyUsers, storageUsers].every(users => Array.isArray(users) && users.every(user => user && typeof user.id === 'string' && typeof user.name === 'string' && typeof user.isAdmin === 'boolean' && (user.role === undefined || ['owner', 'admin', 'member'].includes(user.role)) && (user.archiveScopeId === undefined || typeof user.archiveScopeId === 'string')))) throw new Error('Invalid account storage');

  [...legacyUsers, ...storageUsers]
    .filter(user => user.id && user.name)
    .forEach(user => usersById.set(user.id, user));

  return Array.from(usersById.values());
};

const writeCustomUsers = (users: ArchiveUser[]) => {
  const accountsFile = getAccountsFile();
  const dir = path.dirname(accountsFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  writeJsonAtomic(accountsFile, users);
};

const getAllUsers = () => {
  const builtInUsers = getArchiveSettings().legacyDefaults ? LEGACY_USERS : CLEAN_USERS;
  const retired = new Set(readRetiredUserIds());
  const customUsers = readCustomUsers().filter(user => user.id !== 'bobs' && !retired.has(user.id));
  const customIds = new Set(customUsers.map(user => user.id));
  return [
    ...builtInUsers.filter(user => !customIds.has(user.id)),
    ...customUsers,
  ].map(user => {
    // The original production administrator remains the Owner even when a
    // legacy display-name override stores isAdmin:false or has no role field.
    const role: UserRole = user.id === 'adam' ? 'owner' : user.archiveScopeId ? 'member' : user.role || (user.isAdmin ? 'admin' : 'member');
    return { ...user, role, isAdmin: role !== 'member' };
  });
};

export const getPublicUsers = () => getAllUsers().map(user => ({
  id: user.id,
  name: user.name,
  isAdmin: user.isAdmin,
  role: user.role,
  ...(user.archiveScopeId ? { archiveScopeId: user.archiveScopeId } : {}),
}));

/** Archive-only accounts and their account directory stay inside their assigned archive. */
export const getUsersForViewer = (viewer: ArchiveUser | null) => {
  if (!viewer) return [];
  const archives = readArchives();
  if (viewer.archiveScopeId) {
    const archive = archives.find(a => a.id === viewer.archiveScopeId && canAccessArchive(a, viewer));
    return archive ? getPublicUsers().filter(user => user.id === archive.ownerId || archive.memberIds.includes(user.id)) : [];
  }
  return getPublicUsers().filter(user => !user.archiveScopeId || viewer.isAdmin || archives.some(a => a.id === user.archiveScopeId && canAccessArchive(a, viewer)));
};
const canManageScopedAccount = (actor: ArchiveUser, target: ArchiveUser) => Boolean(target.archiveScopeId && readArchives().some(a => a.id === target.archiveScopeId && !a.deletingAt && a.ownerId === actor.id));

/** Login history is only included by the administrative member endpoint. */
export const getUserLastLogins = () => Object.fromEntries(getAllUsers().map(user => [
  user.id,
  typeof user.lastLoginAt === 'string' && Number.isFinite(Date.parse(user.lastLoginAt)) ? user.lastLoginAt : null,
]));

export const recordUserLogin = (userId: UserId) => {
  const user = getUserById(userId);
  if (!user) throw new Error('User not found');
  const stored = readCustomUsers();
  const updated = { ...user, lastLoginAt: new Date().toISOString() };
  const index = stored.findIndex(account => account.id === userId);
  if (index < 0) stored.push(updated);
  else stored[index] = updated;
  writeCustomUsers(stored);
};

const readPasswordHashes = () => {
  const read = (file: string) => {
    const value = readJsonFile<Partial<Record<UserId, string>>>(file, {});
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.values(value).some(hash => !validHash(hash))) throw new Error('Invalid password storage');
    return value;
  };
  const marker = readJsonFile<{ version?: number } | null>(getCredentialMarker(), null);
  const hasMarker = fs.existsSync(getCredentialMarker());
  if (hasMarker && (!marker || marker.version !== 1)) throw new Error('Invalid credential marker');
  if (hasMarker && !fs.existsSync(getUsersFile())) throw new Error('Password storage is missing; restore it from backup');
  const primary = read(getUsersFile());
  if (!hasMarker && fs.existsSync(getUsersFile())) writeJsonAtomic(getCredentialMarker(), { version: 1 });
  // Primary values override legacy hashes. Never fall back on an unreadable primary.
  const legacy = legacyFile('users.json');
  return legacy ? { ...read(legacy), ...primary } : primary;
};
const getStoredPasswordHash = (userId: UserId) => readPasswordHashes()[userId];
const writePasswordHashes = (hashes: Partial<Record<UserId, string>>) => {
  // Write the marker first: interrupted initialization must fail closed.
  if (!fs.existsSync(getCredentialMarker())) writeJsonAtomic(getCredentialMarker(), { version: 1 });
  writeJsonAtomic(getUsersFile(), hashes);
};

const configuredPasscode = (id: string, hashes: Partial<Record<UserId, string>>) => {
  if (hashes[id]) return undefined;
  // Explicit operator configuration supports installations that previously used codes.
  // Missing/corrupt files can never reactivate the publicly known admin password.
  return parseConfiguredCodes()[id];
};
const verify = async (id: string, passcode: string, hashes = readPasswordHashes()) => {
  if (typeof passcode !== 'string' || !passcode || passcode.length > 1024) return false;
  const stored = hashes[id];
  if (stored) return matchesHash(stored, passcode);
  const configured = configuredPasscode(id, hashes);
  return Boolean(configured && timingSafeEqualText(passcode, configured));
};
export const verifyPasscode = (userId: string, passcode: string) => authLimiter().run(async () => (
  Boolean(getUserById(userId)) && await verify(userId, passcode)
));

export const getUserByPasscode = (passcode: string) => authLimiter().run(async () => {
  if (typeof passcode !== 'string' || !passcode || passcode.length > 1024) return undefined;
  const hashes = readPasswordHashes();
  for (const user of getAllUsers()) {
    if (!await verify(user.id, passcode, hashes)) continue;
    const stored = hashes[user.id];
    if (!stored?.startsWith('scrypt-v1$')) {
      const upgraded = await hashPasscode(passcode);
      const latest = readPasswordHashes();
      if (latest[user.id] !== stored || !getUserById(user.id)) return undefined;
      latest[user.id] = upgraded;
      writePasswordHashes(latest);
    }
    if (!getUserById(user.id)) return undefined;
    if (stored?.startsWith('scrypt-v1$') && getStoredPasswordHash(user.id) !== stored) return undefined;
    return user;
  }
  return undefined;
});

const passcodeInUse = async (passcode: string, exceptUserId?: string) => {
  const hashes = readPasswordHashes();
  for (const user of getAllUsers()) {
    if (user.id !== exceptUserId && await verify(user.id, passcode, hashes)) return true;
  }
  return false;
};
export const isPasscodeInUse = (passcode: string, exceptUserId?: string) => authLimiter().run(() => passcodeInUse(passcode, exceptUserId));

export const setUserPasscode = (userId: UserId, passcode: string, actorId?: UserId) => authLimiter().run(async () => {
  const checkAccess = () => {
    const target = getUserById(userId);
    if (!target) throw new Error('User not found');
    if (actorId) {
      const actor = getUserById(actorId);
      if (!actor || !canEditAccount(actor, target) && !canManageScopedAccount(actor, target)) throw new Error('You cannot manage this account');
    }
  };
  checkAccess();
  const cleanPasscode = validatePasscode(passcode);
  if (await passcodeInUse(cleanPasscode, userId)) throw new Error('Password is already in use');
  const hashed = await hashPasscode(cleanPasscode);
  checkAccess();
  const hashes = readPasswordHashes();
  hashes[userId] = hashed;
  writePasswordHashes(hashes);
});

const getUserIdFromName = (name: string) => {
  const baseId = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'user';
  const existingIds = new Set([...getAllUsers().map(user => user.id), ...readArchives().flatMap(archive => [archive.ownerId, ...archive.memberIds]), ...readRetiredUserIds(), 'bobs']);
  let id = baseId;
  let suffix = 2;
  while (existingIds.has(id)) {
    id = `${baseId}-${suffix}`;
    suffix += 1;
  }
  return id;
};

export const createUser = (name: string, passcode: string, actorId?: UserId, archiveScopeId?: string) => authLimiter().run(async () => {
  const checkAccess = () => {
    if (archiveScopeId) {
      const actor = actorId && getUserById(actorId);
      const archive = readArchives().find(a => a.id === archiveScopeId);
      if (!actor || actor.archiveScopeId || !archive || archive.deletingAt || archive.ownerId !== actor.id) throw new Error('Only the Archive Admin can create its accounts');
      if (getPublicUsers().filter(user => user.archiveScopeId === archiveScopeId).length >= (archive.accountLimit ?? DEFAULT_ARCHIVE_ACCOUNT_LIMIT)) throw new Error('This archive has reached its account limit');
    } else if (actorId && !getUserById(actorId)?.isAdmin) throw new Error('Admin access required');
  };
  checkAccess();
  const cleanName = name.trim();
  if (!cleanName || cleanName.length > 80) throw new Error('Enter a user name up to 80 characters');
  const cleanPasscode = validatePasscode(passcode);
  if (await passcodeInUse(cleanPasscode)) throw new Error('Password is already in use');
  const hashed = await hashPasscode(cleanPasscode);
  checkAccess();
  readArchives();
  const user: ArchiveUser = { id: getUserIdFromName(cleanName), name: cleanName, isAdmin: false, role: 'member', ...(archiveScopeId ? { archiveScopeId } : {}) };
  if (archiveScopeId) {
    // Invite first: an interrupted credential/account write can leave only an unusable reserved ID.
    const archives = readArchives();
    archives.find(a => a.id === archiveScopeId)!.memberIds.push(user.id);
    writeJsonAtomic(path.join(getStorageRoot(), 'archives.json'), archives);
  }
  const hashes = readPasswordHashes();
  hashes[user.id] = hashed;
  writePasswordHashes(hashes);
  writeCustomUsers([...readCustomUsers(), user]);
  return user;
});

export const renameUser = (userId: UserId, name: string) => {
  const cleanName = name.trim();
  if (!cleanName) throw new Error('User name is required');

  const users = getAllUsers();
  const user = users.find(candidate => candidate.id === userId);
  if (!user) throw new Error('User not found');
  if (users.some(candidate => candidate.id !== userId && candidate.name.toLowerCase() === cleanName.toLowerCase())) {
    throw new Error('User name is already in use');
  }

  const storedUsers = readCustomUsers();
  const renamedUser = { ...user, name: cleanName };
  const storedIndex = storedUsers.findIndex(candidate => candidate.id === userId);
  if (storedIndex >= 0) storedUsers[storedIndex] = renamedUser;
  else storedUsers.push(renamedUser);
  writeCustomUsers(storedUsers);
  return renamedUser;
};

export const setUserRole = (actorId: UserId, userId: UserId, role: 'admin' | 'member') => {
  const actor = getUserById(actorId);
  const target = getUserById(userId);
  if (!actor || !target || !canChangeAccountRole(actor, target)) throw new Error('Only Owners can change member roles');
  if (target.archiveScopeId && role !== 'member') throw new Error('Archive-only accounts cannot become site administrators');
  if (role !== 'admin' && role !== 'member') throw new Error('Role must be Admin or Member');
  const updated = { ...target, role, isAdmin: role === 'admin' };
  const stored = readCustomUsers();
  const index = stored.findIndex(user => user.id === userId);
  if (index < 0) stored.push(updated);
  else stored[index] = updated;
  writeCustomUsers(stored);
  return updated;
};

export const deleteUser = (userId: UserId) => {
  if (readArchives().some(archive => archive.ownerId === userId)) throw new Error('Delete the archive before removing its Archive Admin account');
  if (getUserById(userId)?.role === 'owner') throw new Error('Owner accounts cannot be deleted');
  if (BUILT_IN_USER_IDS.has(userId)) throw new Error('Built-in accounts cannot be deleted');

  const customUsers = readCustomUsers();
  const nextUsers = customUsers.filter(user => user.id !== userId);
  if (nextUsers.length === customUsers.length) throw new Error('User not found');
  // Never let a replacement account inherit archive or collection grants.
  writeJsonAtomic(getRetiredIdsFile(), [...new Set([...readRetiredUserIds(), userId])]);
  writeCustomUsers(nextUsers);

  const usersFile = getUsersFile();
  const hashes = readPasswordHashes();
  delete hashes[userId];
  if (!fs.existsSync(path.dirname(usersFile))) {
    fs.mkdirSync(path.dirname(usersFile), { recursive: true });
  }
  writeJsonAtomic(usersFile, hashes);
};

/** Retire IDs before removing credentials, including accounts loaded from legacy storage. */
export const removeArchiveAccounts = (archiveId: string, plannedIds: string[]) => {
  const ids = new Set([...plannedIds, ...readCustomUsers().filter(user => user.archiveScopeId === archiveId).map(user => user.id)].filter(id => !BUILT_IN_USER_IDS.has(id)));
  writeJsonAtomic(getRetiredIdsFile(), [...new Set([...readRetiredUserIds(), ...ids])]);
  writeCustomUsers(readCustomUsers().filter(user => !ids.has(user.id)));
  const hashes = readPasswordHashes();
  for (const id of ids) delete hashes[id];
  writePasswordHashes(hashes);
};

const signSession = (userId: string, expiresAt: number, hash: string) => (
  createHmac('sha256', getSecret()).update(JSON.stringify(['v3', userId, expiresAt, hash])).digest('base64url')
);

export const createSessionToken = (userId: UserId) => {
  const hash = getStoredPasswordHash(userId);
  if (!hash || !getUserById(userId)) throw new Error('Account has no stored credential');
  const expiresAt = Date.now() + SESSION_TTL_MS;
  return `v3.${userId}.${expiresAt}.${signSession(userId, expiresAt, hash)}`;
};

export const getUserFromSessionToken = (token: string | undefined) => {
  if (!token) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 4 || parts[0] !== 'v3') return null;
    const [, userId, expiry, signature] = parts;
    const expiresAt = Number(expiry);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + SESSION_TTL_MS) return null;
    const user = getUserById(userId);
    const hash = getStoredPasswordHash(userId);
    if (!user || !hash || (user.archiveScopeId && !readArchives().some(archive => archive.id === user.archiveScopeId && !archive.deletingAt))) return null;
    return timingSafeEqualText(signature, signSession(userId, expiresAt, hash)) ? user : null;
  } catch {
    return null; // Unreadable credentials invalidate sessions as well as logins.
  }
};

export const getSessionUser = (req: NextRequest) => (
  allowsRequest(req) ? getUserFromSessionToken(req.cookies.get(SESSION_COOKIE)?.value) : null
);
