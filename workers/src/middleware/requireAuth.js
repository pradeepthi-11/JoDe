import {
  FirebaseAuthVerificationError,
  verifyFirebaseIdToken,
} from '../auth/firebaseIdToken.js';
import { jsonResponse } from '../utils/http.js';

/**
 * Extracts a Bearer token from the Authorization header safely.
 */
export function extractBearerToken(request) {
  const authHeader = request.headers.get('Authorization');
  if (typeof authHeader !== 'string' || !authHeader.trim()) {
    return null;
  }
  const match = authHeader.trim().match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) {
    return null;
  }
  return match[1].trim();
}

/**
 * Authenticates an incoming Worker request using a Firebase Auth ID token.
 * Derives caller identity strictly from the verified JWT `sub` claim.
 */
export async function requireFirebaseAuth(request, env, options = {}) {
  const token = extractBearerToken(request);
  if (!token) {
    return {
      ok: false,
      response: jsonResponse(401, {
        ok: false,
        error: {
          code: 'missing-authorization',
          message: 'Authorization Bearer Firebase ID token is required.',
        },
      }),
    };
  }

  try {
    const auth = await verifyFirebaseIdToken(token, {
      projectId: env?.FIREBASE_PROJECT_ID,
      fetchImpl: options.fetchImpl,
      jwksUrl: options.jwksUrl,
      nowMs: typeof options.nowMs === 'function' ? options.nowMs() : options.nowMs,
      clockSkewSeconds: options.clockSkewSeconds,
    });

    return { ok: true, auth };
  } catch (error) {
    if (error instanceof FirebaseAuthVerificationError) {
      return {
        ok: false,
        response: jsonResponse(error.status, {
          ok: false,
          error: {
            code: error.code,
            message: error.message,
          },
        }),
      };
    }

    return {
      ok: false,
      response: jsonResponse(401, {
        ok: false,
        error: {
          code: 'invalid-token',
          message: 'Unable to verify Firebase ID token.',
        },
      }),
    };
  }
}
