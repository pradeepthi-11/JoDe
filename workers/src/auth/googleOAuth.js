import { bytesToBase64Url, utf8ToBase64Url } from '../utils/encoding.js';

export const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const FCM_MESSAGING_SCOPE =
  'https://www.googleapis.com/auth/firebase.messaging';
export const FIRESTORE_DATASTORE_SCOPE =
  'https://www.googleapis.com/auth/datastore';
export const DEFAULT_GOOGLE_SCOPES = `${FIRESTORE_DATASTORE_SCOPE} ${FCM_MESSAGING_SCOPE}`;

const textEncoder = new TextEncoder();
const accessTokenCache = new Map();

export function clearGoogleAccessTokenCache() {
  accessTokenCache.clear();
}

export class ServiceAccountConfigError extends Error {
  constructor(message, code = 'service-account-config-error') {
    super(message);
    this.name = 'ServiceAccountConfigError';
    this.code = code;
  }
}

/**
 * Safely parses and validates server-side Firebase service account JSON
 * without ever echoing private keys or credential blobs in error messages.
 */
export function parseServiceAccountConfig(env, expectedProjectId = null) {
  const rawJson = env?.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    throw new ServiceAccountConfigError(
      'Firebase service account secret is not configured.',
      'missing-service-account'
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new ServiceAccountConfigError(
      'Firebase service account secret is not valid JSON.',
      'invalid-service-account-json'
    );
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof parsed.client_email !== 'string' ||
    !parsed.client_email.includes('@') ||
    typeof parsed.private_key !== 'string' ||
    !parsed.private_key.includes('BEGIN PRIVATE KEY') ||
    typeof parsed.project_id !== 'string' ||
    !parsed.project_id.trim()
  ) {
    throw new ServiceAccountConfigError(
      'Firebase service account secret is missing required fields.',
      'incomplete-service-account'
    );
  }

  if (expectedProjectId && parsed.project_id !== expectedProjectId) {
    throw new ServiceAccountConfigError(
      'Service account project_id does not match configured FIREBASE_PROJECT_ID.',
      'project-id-mismatch'
    );
  }

  return {
    projectId: parsed.project_id,
    clientEmail: parsed.client_email,
    privateKeyPem: parsed.private_key,
    tokenUri:
      typeof parsed.token_uri === 'string' &&
      parsed.token_uri.startsWith('https://')
        ? parsed.token_uri
        : GOOGLE_OAUTH_TOKEN_URL,
  };
}

/**
 * Non-throwing readiness check safe for /health output (returns booleans only).
 */
export function isServiceAccountConfigured(env, expectedProjectId = null) {
  try {
    parseServiceAccountConfig(env, expectedProjectId);
    return true;
  } catch {
    return false;
  }
}

function pemToPkcs8Bytes(pemKey) {
  const normalizedPem = pemKey
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');

  const binary = atob(normalizedPem);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function importServiceAccountSigningKey(privateKeyPem) {
  const derBytes = pemToPkcs8Bytes(privateKeyPem);
  return crypto.subtle.importKey(
    'pkcs8',
    derBytes.buffer,
    {
      name: 'RSASSA-PKCS1-v1_5',
      hash: { name: 'SHA-256' },
    },
    false,
    ['sign']
  );
}

/**
 * Builds and signs an RS256 OAuth2 JWT assertion for Google service-to-service auth
 * (FCM HTTP v1 / Firestore REST) using Web Crypto APIs.
 */
export async function createGoogleServiceAssertion(
  serviceAccount,
  { scope = FCM_MESSAGING_SCOPE, nowMs = Date.now(), ttlSeconds = 3600 } = {}
) {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + Math.min(3600, Math.max(60, ttlSeconds));

  const headerSegment = utf8ToBase64Url(
    JSON.stringify({ alg: 'RS256', typ: 'JWT' })
  );
  const payloadSegment = utf8ToBase64Url(
    JSON.stringify({
      iss: serviceAccount.clientEmail,
      sub: serviceAccount.clientEmail,
      aud: serviceAccount.tokenUri || GOOGLE_OAUTH_TOKEN_URL,
      scope,
      iat,
      exp,
    })
  );

  const unsignedJwt = `${headerSegment}.${payloadSegment}`;
  const privateKey = await importServiceAccountSigningKey(
    serviceAccount.privateKeyPem
  );
  const signatureBuffer = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    privateKey,
    textEncoder.encode(unsignedJwt)
  );

  return `${unsignedJwt}.${bytesToBase64Url(new Uint8Array(signatureBuffer))}`;
}

/**
 * Exchanges a signed service-account JWT assertion for an OAuth 2.0 Bearer token
 * and caches it in isolate memory for ~58 minutes. (Not invoked during /health or Phase 1 auth routes.)
 */
export async function getGoogleAccessToken(
  env,
  {
    expectedProjectId = env?.FIREBASE_PROJECT_ID || null,
    scope = FCM_MESSAGING_SCOPE,
    fetchImpl = globalThis.fetch,
    nowMs = Date.now(),
  } = {}
) {
  const account = parseServiceAccountConfig(env, expectedProjectId);
  const cacheKey = `${account.projectId}:${account.clientEmail}:${scope}`;
  const cached = accessTokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs + 120_000) {
    return cached.accessToken;
  }

  const assertion = await createGoogleServiceAssertion(account, {
    scope,
    nowMs,
  });

  const tokenUrl = account.tokenUri || GOOGLE_OAUTH_TOKEN_URL;
  const response = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${encodeURIComponent(assertion)}`,
  });

  if (!response.ok) {
    throw new ServiceAccountConfigError(
      'Unable to obtain Google OAuth access token.',
      'oauth-exchange-failed'
    );
  }

  const data = await response.json();
  if (!data || typeof data.access_token !== 'string' || !data.access_token) {
    throw new ServiceAccountConfigError(
      'Google OAuth response did not contain an access token.',
      'oauth-missing-token'
    );
  }

  const expiresInSec =
    typeof data.expires_in === 'number' && data.expires_in > 180
      ? data.expires_in
      : 3600;

  accessTokenCache.set(cacheKey, {
    accessToken: data.access_token,
    expiresAtMs: nowMs + expiresInSec * 1000,
  });

  return data.access_token;
}
