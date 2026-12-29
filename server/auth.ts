import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

export interface VerifiedAuthUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: VerifiedAuthUser;
    }
  }
}

const storeUserContext = new AsyncLocalStorage<string | null>();

export function getActiveStoreUserId(): string | null {
  return storeUserContext.getStore() ?? null;
}

export function runWithStoreUser<T>(uid: string | null, fn: () => T): T {
  return storeUserContext.run(uid, fn);
}

const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

interface CachedJwks {
  keys: Map<string, crypto.KeyObject>;
  expiresAt: number;
}

let cachedJwks: CachedJwks | null = null;
let cachedProjectId: string | null | undefined = undefined;

function getFirebaseProjectId(): string | null {
  if (cachedProjectId !== undefined) return cachedProjectId;
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        projectId?: unknown;
      };
      if (typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
        cachedProjectId = parsed.projectId.trim();
        return cachedProjectId;
      }
    }
  } catch {
    // ignore unreadable config
  }
  cachedProjectId = null;
  return null;
}

async function fetchPublicKeyForKid(kid: string): Promise<crypto.KeyObject | null> {
  const now = Date.now();
  if (cachedJwks && cachedJwks.expiresAt > now) {
    const existing = cachedJwks.keys.get(kid);
    if (existing) return existing;
  }

  const res = await fetch(FIREBASE_JWKS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase public keys (${res.status}).`);
  }

  const cacheControl = res.headers.get('cache-control') ?? '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSeconds = maxAgeMatch ? Math.max(60, Math.min(86_400, Number(maxAgeMatch[1]))) : 3600;

  const payload = (await res.json()) as { keys?: Array<Record<string, unknown>> };
  const keys = new Map<string, crypto.KeyObject>();
  if (Array.isArray(payload.keys)) {
    for (const jwk of payload.keys) {
      if (typeof jwk.kid === 'string' && jwk.kty === 'RSA') {
        try {
          const keyObj = crypto.createPublicKey({
            key: jwk as crypto.JsonWebKey,
            format: 'jwk',
          });
          keys.set(jwk.kid, keyObj);
        } catch {
          // skip invalid JWK entry
        }
      }
    }
  }

  cachedJwks = { keys, expiresAt: now + ttlSeconds * 1000 };
  return keys.get(kid) ?? null;
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

export function isValidFirebaseUid(uid: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(uid);
}

/**
 * Cryptographically verifies a Firebase Auth ID token (RS256) against Google's
 * public JWKS certificates and the app's firebase-applet-config.json projectId.
 */
export async function verifyFirebaseIdToken(token: string): Promise<VerifiedAuthUser | null> {
  const projectId = getFirebaseProjectId();
  if (!projectId) return null;

  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  let header: { alg?: unknown; kid?: unknown };
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
    claims = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
  } catch {
    return null;
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  if (claims.iss !== expectedIssuer) return null;
  if (claims.aud !== projectId) return null;
  if (typeof claims.exp !== 'number' || claims.exp <= nowSec) return null;
  if (typeof claims.iat !== 'number' || claims.iat > nowSec + 300) return null;
  if (typeof claims.sub !== 'string' || !isValidFirebaseUid(claims.sub)) return null;

  let publicKey: crypto.KeyObject | null;
  try {
    publicKey = await fetchPublicKeyForKid(header.kid);
  } catch {
    return null;
  }
  if (!publicKey) return null;

  const signedContent = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const signature = base64UrlDecode(sigB64);
  const valid = crypto.verify('RSA-SHA256', signedContent, publicKey, signature);
  if (!valid) return null;

  return {
    uid: claims.sub,
    email: typeof claims.email === 'string' ? claims.email : '',
    emailVerified: claims.email_verified === true,
  };
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() || null : null;
}

/**
 * Attaches req.authUser when a valid verified Firebase ID token is supplied and
 * scopes loadStore()/saveStore() to that user via AsyncLocalStorage.
 */
export async function attachAuthContext(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    runWithStoreUser(null, () => next());
    return;
  }

  const verified = await verifyFirebaseIdToken(token);
  if (verified && verified.emailVerified) {
    req.authUser = verified;
    runWithStoreUser(verified.uid, () => next());
    return;
  }

  runWithStoreUser(null, () => next());
}

/**
 * Express middleware that rejects unauthenticated requests so nothing can be
 * saved or exported before signing in with a verified Google account.
 */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.authUser || !req.authUser.emailVerified) {
    res.status(401).json({
      error: 'Sign in with Google to save your changes permanently.',
      code: 'AUTH_REQUIRED',
    });
    return;
  }
  next();
}
