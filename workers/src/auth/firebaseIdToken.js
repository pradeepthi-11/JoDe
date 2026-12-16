import { base64UrlToBytes, decodeBase64UrlJson } from '../utils/encoding.js';

export const GOOGLE_FIREBASE_JWK_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000;
const MIN_CACHE_TTL_MS = 60 * 1000;
const MAX_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_FIREBASE_UID_LENGTH = 128;

const textEncoder = new TextEncoder();

// Isolate-level JWK cache keyed by JWK URL to keep active Worker CPU minimal.
const jwksCache = new Map();

export function clearJwksCache() {
  jwksCache.clear();
}

export class FirebaseAuthVerificationError extends Error {
  constructor(message, code = 'invalid-token', status = 401) {
    super(message);
    this.name = 'FirebaseAuthVerificationError';
    this.code = code;
    this.status = status;
  }
}

function parseMaxAgeMs(cacheControlHeader) {
  if (typeof cacheControlHeader !== 'string') {
    return DEFAULT_CACHE_TTL_MS;
  }
  const match = cacheControlHeader.match(/max-age=(\d+)/i);
  if (!match) {
    return DEFAULT_CACHE_TTL_MS;
  }
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return DEFAULT_CACHE_TTL_MS;
  }
  return Math.min(MAX_CACHE_TTL_MS, Math.max(MIN_CACHE_TTL_MS, seconds * 1000));
}

async function importRs256VerifyKey(jwk) {
  if (!jwk || jwk.kty !== 'RSA' || (jwk.alg && jwk.alg !== 'RS256')) {
    throw new FirebaseAuthVerificationError(
      'Unsupported signing key type.',
      'invalid-signing-key',
      401
    );
  }

  return crypto.subtle.importKey(
    'jwk',
    {
      ...jwk,
      ext: true,
    },
    {
      name: 'RSASSA-PKCS1-v1_5',
      hash: { name: 'SHA-256' },
    },
    false,
    ['verify']
  );
}

async function loadFirebasePublicKeys({
  jwksUrl = GOOGLE_FIREBASE_JWK_URL,
  fetchImpl = globalThis.fetch,
  nowMs = Date.now(),
  bypassCache = false,
}) {
  const cached = jwksCache.get(jwksUrl);
  if (!bypassCache && cached && cached.expiresAtMs > nowMs) {
    return {
      ...cached,
      fromCache: true,
    };
  }

  if (typeof fetchImpl !== 'function') {
    throw new FirebaseAuthVerificationError(
      'Fetch implementation unavailable for key verification.',
      'internal-auth-config',
      500
    );
  }

  const response = await fetchImpl(jwksUrl, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
  });

  if (!response.ok) {
    throw new FirebaseAuthVerificationError(
      'Unable to fetch Firebase public signing keys.',
      'jwks-unavailable',
      503
    );
  }

  const body = await response.json();
  if (!body || !Array.isArray(body.keys) || body.keys.length === 0) {
    throw new FirebaseAuthVerificationError(
      'Invalid Firebase public signing key response.',
      'jwks-invalid',
      503
    );
  }

  const keysByKid = new Map();
  for (const jwk of body.keys) {
    if (jwk && typeof jwk.kid === 'string' && jwk.kid.length > 0) {
      keysByKid.set(jwk.kid, jwk);
    }
  }

  const cacheControl =
    typeof response.headers?.get === 'function'
      ? response.headers.get('cache-control')
      : null;

  const entry = {
    keysByKid,
    cryptoKeysByKid: new Map(),
    expiresAtMs: nowMs + parseMaxAgeMs(cacheControl),
  };
  jwksCache.set(jwksUrl, entry);
  return {
    ...entry,
    fromCache: false,
  };
}

async function resolveSigningKey(kid, options) {
  let cacheEntry = await loadFirebasePublicKeys({ ...options, bypassCache: false });
  let jwk = cacheEntry.keysByKid.get(kid);

  // If Google rotated keys and this isolate served an older cached JWK set, refresh once.
  if (!jwk && cacheEntry.fromCache) {
    cacheEntry = await loadFirebasePublicKeys({ ...options, bypassCache: true });
    jwk = cacheEntry.keysByKid.get(kid);
  }

  if (!jwk) {
    throw new FirebaseAuthVerificationError(
      'Token signing key ID is not recognized.',
      'unknown-kid',
      401
    );
  }

  let cryptoKey = cacheEntry.cryptoKeysByKid.get(kid);
  if (!cryptoKey) {
    cryptoKey = await importRs256VerifyKey(jwk);
    cacheEntry.cryptoKeysByKid.set(kid, cryptoKey);
  }
  return cryptoKey;
}

/**
 * Cryptographically verifies a Firebase Authentication ID token (RS256)
 * against Google's official public JWK endpoint using Web Crypto APIs.
 */
export async function verifyFirebaseIdToken(
  token,
  {
    projectId,
    jwksUrl = GOOGLE_FIREBASE_JWK_URL,
    fetchImpl = globalThis.fetch,
    nowMs = Date.now(),
    clockSkewSeconds = 30,
  } = {}
) {
  if (!projectId || typeof projectId !== 'string') {
    throw new FirebaseAuthVerificationError(
      'Server authentication configuration is incomplete.',
      'missing-project-id',
      500
    );
  }

  if (typeof token !== 'string' || !token.trim()) {
    throw new FirebaseAuthVerificationError(
      'Missing Firebase ID token.',
      'missing-token',
      401
    );
  }

  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) {
    throw new FirebaseAuthVerificationError(
      'Malformed JWT structure.',
      'malformed-token',
      401
    );
  }

  let header;
  let payload;
  let signatureBytes;
  try {
    header = decodeBase64UrlJson(parts[0]);
    payload = decodeBase64UrlJson(parts[1]);
    signatureBytes = base64UrlToBytes(parts[2]);
  } catch {
    throw new FirebaseAuthVerificationError(
      'Malformed Firebase ID token encoding.',
      'malformed-token',
      401
    );
  }

  if (header.alg !== 'RS256') {
    throw new FirebaseAuthVerificationError(
      'Invalid token signing algorithm.',
      'invalid-alg',
      401
    );
  }

  if (typeof header.kid !== 'string' || header.kid.trim().length === 0) {
    throw new FirebaseAuthVerificationError(
      'Token header is missing key ID.',
      'missing-kid',
      401
    );
  }

  const nowSec = Math.floor(nowMs / 1000);
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;

  if (payload.aud !== projectId) {
    throw new FirebaseAuthVerificationError(
      'Token audience does not match this Firebase project.',
      'invalid-audience',
      401
    );
  }

  if (payload.iss !== expectedIssuer) {
    throw new FirebaseAuthVerificationError(
      'Token issuer does not match this Firebase project.',
      'invalid-issuer',
      401
    );
  }

  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    throw new FirebaseAuthVerificationError(
      'Token expiration claim is invalid.',
      'invalid-exp',
      401
    );
  }

  if (payload.exp <= nowSec) {
    throw new FirebaseAuthVerificationError(
      'Firebase ID token has expired.',
      'token-expired',
      401
    );
  }

  if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) {
    throw new FirebaseAuthVerificationError(
      'Token issued-at claim is invalid.',
      'invalid-iat',
      401
    );
  }

  if (payload.iat > nowSec + clockSkewSeconds) {
    throw new FirebaseAuthVerificationError(
      'Token issued-at time is in the future.',
      'future-iat',
      401
    );
  }

  if (
    payload.auth_time !== undefined &&
    (typeof payload.auth_time !== 'number' ||
      !Number.isFinite(payload.auth_time) ||
      payload.auth_time > nowSec + clockSkewSeconds)
  ) {
    throw new FirebaseAuthVerificationError(
      'Token auth_time claim is invalid.',
      'invalid-auth-time',
      401
    );
  }

  if (
    typeof payload.sub !== 'string' ||
    payload.sub.trim().length === 0 ||
    payload.sub.length > MAX_FIREBASE_UID_LENGTH
  ) {
    throw new FirebaseAuthVerificationError(
      'Token subject (UID) is missing or invalid.',
      'invalid-subject',
      401
    );
  }

  const cryptoKey = await resolveSigningKey(header.kid, {
    jwksUrl,
    fetchImpl,
    nowMs,
  });

  const signedInput = textEncoder.encode(`${parts[0]}.${parts[1]}`);
  const signatureValid = await crypto.subtle.verify(
    { name: 'RSASSA-PKCS1-v1_5' },
    cryptoKey,
    signatureBytes,
    signedInput
  );

  if (!signatureValid) {
    throw new FirebaseAuthVerificationError(
      'Firebase ID token signature verification failed.',
      'invalid-signature',
      401
    );
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : null,
    emailVerified: Boolean(payload.email_verified),
    signInProvider:
      typeof payload.firebase?.sign_in_provider === 'string'
        ? payload.firebase.sign_in_provider
        : null,
    issuedAt: payload.iat,
    expiresAt: payload.exp,
  };
}
