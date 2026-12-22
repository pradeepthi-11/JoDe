import {
  DEFAULT_GOOGLE_SCOPES,
  FCM_MESSAGING_SCOPE,
  getGoogleAccessToken,
  isServiceAccountConfigured,
  ServiceAccountConfigError,
} from './auth/googleOAuth.js';
import { requireFirebaseAuth } from './middleware/requireAuth.js';
import {
  listCallerDevices,
  registerDeviceToken,
  unregisterDeviceToken,
  verifyDeviceCredentials,
} from './services/deviceTokenService.js';
import {
  createFirestoreRestClient,
  FirestoreRestError,
} from './services/firestoreRest.js';
import {
  activateRemoteSession,
  createRemoteSession,
  stopRemoteSession,
  updateRemoteSessionRhythm,
  verifySessionForReceiver,
} from './services/sessionApiService.js';
import { createFriendRequestViaWorker } from './services/friendApiService.js';
import { ApiError } from './utils/errors.js';
import { jsonResponse, readOptionalJsonBody } from './utils/http.js';

function nowMonotonicMs() {
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function handleRouteError(error) {
  if (
    error instanceof ApiError ||
    error instanceof FirestoreRestError
  ) {
    return jsonResponse(error.status, {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
      },
    });
  }

  if (error instanceof ServiceAccountConfigError) {
    return jsonResponse(503, {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
      },
    });
  }

  console.error('Worker unhandled error:', error?.name || 'Error');
  return jsonResponse(500, {
    ok: false,
    error: {
      code: 'internal-error',
      message: 'Internal worker error.',
    },
  });
}

function buildDbClient({ env, fetchImpl, nowMs, firestoreClientFactory }) {
  if (typeof firestoreClientFactory === 'function') {
    return firestoreClientFactory({ env, fetchImpl, nowMs });
  }
  const projectId = env?.FIREBASE_PROJECT_ID || null;
  return createFirestoreRestClient({
    projectId,
    fetchImpl,
    getAccessToken: () =>
      getGoogleAccessToken(env, {
        expectedProjectId: projectId,
        scope: DEFAULT_GOOGLE_SCOPES,
        fetchImpl,
        nowMs,
      }),
  });
}

/**
 * Builds the JoDe Cloudflare Worker fetch handler with optional injected
 * time/fetch/Firestore client hooks for deterministic unit testing.
 */
export function createWorkerHandler({
  fetchImpl = globalThis.fetch,
  nowMs = () => Date.now(),
  jwksUrl,
  clockSkewSeconds,
  firestoreClientFactory,
} = {}) {
  return {
    async fetch(request, env) {
      try {
        const url = new URL(request.url);
        const path = url.pathname;
        const method = request.method.toUpperCase();
        const projectId = env?.FIREBASE_PROJECT_ID || null;
        const currentNowMs = typeof nowMs === 'function' ? nowMs() : nowMs;
        const reqReceivedUtcMs = Date.now();
        const reqStartMonoMs = nowMonotonicMs();

        // Public liveness check (zero secrets, zero private user/device data)
        if (method === 'GET' && (path === '/health' || path === '/')) {
          return jsonResponse(200, {
            ok: true,
            service: 'jode-worker',
            phase: 3,
            environment: env?.ENVIRONMENT || 'development',
            firebaseProjectId: projectId,
            fcmCredentialsConfigured: isServiceAccountConfigured(env, projectId),
            timestamp: new Date(currentNowMs).toISOString(),
          });
        }

        const fcmContext = {
          projectId,
          fetchImpl,
          getFcmAccessToken: () =>
            getGoogleAccessToken(env, {
              expectedProjectId: projectId,
              scope: FCM_MESSAGING_SCOPE,
              fetchImpl,
              nowMs: currentNowMs,
            }),
        };

        // Native background/killed-app verification & STOP endpoints authenticated via
        // registered per-device credentials (or Bearer Firebase ID token when available).
        const deviceActionMatch = path.match(
          /^\/v1\/sessions\/([^/]+)\/(verify-device|device-stop)$/
        );
        if (deviceActionMatch) {
          const sessionId = decodeURIComponent(deviceActionMatch[1]);
          const action = deviceActionMatch[2];
          const db = buildDbClient({
            env,
            fetchImpl,
            nowMs: currentNowMs,
            firestoreClientFactory,
          });

          let callerUid = null;
          const devAuthStartMono = nowMonotonicMs();
          if (request.headers.get('Authorization')) {
            const authResult = await requireFirebaseAuth(request, env, {
              fetchImpl,
              nowMs: currentNowMs,
              jwksUrl,
              clockSkewSeconds,
            });
            if (!authResult.ok) {
              return authResult.response;
            }
            callerUid = authResult.auth.uid;
          } else {
            const verifiedDev = await verifyDeviceCredentials({
              db,
              uid: request.headers.get('X-JoDe-Uid'),
              deviceId: request.headers.get('X-JoDe-Device-Id'),
              deviceSecret: request.headers.get('X-JoDe-Device-Secret'),
            });
            callerUid = verifiedDev.uid;
          }
          const devAuthMs = Math.max(
            0,
            Math.round(nowMonotonicMs() - devAuthStartMono)
          );

          if (action === 'verify-device' && method === 'GET') {
            const result = await verifySessionForReceiver({
              db,
              callerUid,
              sessionId,
              nowMs: currentNowMs,
              timingContext: {
                requestReceivedUtcMs: reqReceivedUtcMs,
                requestStartMonoMs: reqStartMonoMs,
                authMs: devAuthMs,
              },
            });
            return jsonResponse(200, result);
          }

          if (action === 'device-stop' && method === 'POST') {
            const bodyResult = await readOptionalJsonBody(request);
            if (!bodyResult.ok) {
              return jsonResponse(400, {
                ok: false,
                error: { code: 'invalid-body', message: bodyResult.error },
              });
            }
            const result = await stopRemoteSession({
              db,
              callerUid,
              sessionId,
              body: bodyResult.data,
              nowMs: currentNowMs,
              fcm: fcmContext,
            });
            return jsonResponse(200, result);
          }
        }

        // Device-authenticated sign-out cleanup so offline sign-outs can still release stale
        // fcmTokenClaims/{tokenHash} later even after another account signs in.
        const deviceDeletePreAuthMatch = path.match(/^\/v1\/devices\/([^/]+)$/);
        if (method === 'DELETE' && deviceDeletePreAuthMatch) {
          const targetDeviceId = decodeURIComponent(deviceDeletePreAuthMatch[1]);
          const requestedUid = url.searchParams.get('uid');
          const db = buildDbClient({
            env,
            fetchImpl,
            nowMs: currentNowMs,
            firestoreClientFactory,
          });

          let callerUid = null;
          if (request.headers.get('Authorization')) {
            const authResult = await requireFirebaseAuth(request, env, {
              fetchImpl,
              nowMs: currentNowMs,
              jwksUrl,
              clockSkewSeconds,
            });
            if (!authResult.ok) {
              return authResult.response;
            }
            callerUid = authResult.auth.uid;
          } else {
            const verifiedDev = await verifyDeviceCredentials({
              db,
              uid: request.headers.get('X-JoDe-Uid'),
              deviceId: request.headers.get('X-JoDe-Device-Id'),
              deviceSecret: request.headers.get('X-JoDe-Device-Secret'),
            });
            if (verifiedDev.deviceId !== targetDeviceId) {
              return jsonResponse(403, {
                ok: false,
                error: {
                  code: 'forbidden-device-access',
                  message: 'Not authorized to remove another device.',
                },
              });
            }
            callerUid = verifiedDev.uid;
          }

          const result = await unregisterDeviceToken({
            db,
            callerUid,
            deviceId: targetDeviceId,
            requestedUid,
          });
          return jsonResponse(200, result);
        }

        // All /v1/* endpoints require verified Firebase ID token authentication
        if (!path.startsWith('/v1/')) {
          return jsonResponse(404, {
            ok: false,
            error: {
              code: 'not-found',
              message: 'Route not found.',
            },
          });
        }

        const authStartMono = nowMonotonicMs();
        const authResult = await requireFirebaseAuth(request, env, {
          fetchImpl,
          nowMs: currentNowMs,
          jwksUrl,
          clockSkewSeconds,
        });
        const authMs = Math.max(
          0,
          Math.round(nowMonotonicMs() - authStartMono)
        );
        if (!authResult.ok) {
          return authResult.response;
        }
        const callerUid = authResult.auth.uid;

        // Phase 1 Auth inspection routes
        if (method === 'GET' && path === '/v1/auth/me') {
          return jsonResponse(200, {
            ok: true,
            authenticatedUid: callerUid,
            emailVerified: authResult.auth.emailVerified,
            signInProvider: authResult.auth.signInProvider,
            tokenExpiresAt: authResult.auth.expiresAt,
          });
        }

        if (method === 'POST' && path === '/v1/auth/verify') {
          const bodyResult = await readOptionalJsonBody(request);
          if (!bodyResult.ok) {
            return jsonResponse(400, {
              ok: false,
              error: { code: 'invalid-body', message: bodyResult.error },
            });
          }
          const body = bodyResult.data;
          const clientTriedUidOverride =
            typeof body.uid === 'string' ||
            typeof body.userId === 'string' ||
            typeof body.senderUid === 'string';

          return jsonResponse(200, {
            ok: true,
            authenticatedUid: callerUid,
            emailVerified: authResult.auth.emailVerified,
            ignoredClientClaimedUid: clientTriedUidOverride,
          });
        }

        const db = buildDbClient({
          env,
          fetchImpl,
          nowMs: currentNowMs,
          firestoreClientFactory,
        });

        // Explicit cross-user private resource guard (e.g. /v1/users/:uid/devices or /preferences)
        const crossUserMatch = path.match(
          /^\/v1\/users\/([^/]+)\/(devices|preferences)/
        );
        if (crossUserMatch) {
          const targetUid = decodeURIComponent(crossUserMatch[1]);
          if (targetUid !== callerUid) {
            return jsonResponse(403, {
              ok: false,
              error: {
                code: 'forbidden-cross-user-access',
                message: 'Not authorized to access another user private resources.',
              },
            });
          }
        }

        // Device token registration routes (E)
        if (method === 'POST' && path === '/v1/devices/register') {
          const bodyResult = await readOptionalJsonBody(request);
          if (!bodyResult.ok) {
            return jsonResponse(400, {
              ok: false,
              error: { code: 'invalid-body', message: bodyResult.error },
            });
          }
          const result = await registerDeviceToken({
            db,
            callerUid,
            body: bodyResult.data,
          });
          return jsonResponse(200, result);
        }

        if (method === 'GET' && path === '/v1/devices') {
          const requestedUid = url.searchParams.get('uid');
          const result = await listCallerDevices({
            db,
            callerUid,
            requestedUid,
          });
          return jsonResponse(200, result);
        }

        // Friend request route (creates Firestore record + dispatches receiver FCM push)
        if (method === 'POST' && path === '/v1/friend-requests') {
          const bodyResult = await readOptionalJsonBody(request);
          if (!bodyResult.ok) {
            return jsonResponse(400, {
              ok: false,
              error: { code: 'invalid-body', message: bodyResult.error },
            });
          }
          const result = await createFriendRequestViaWorker({
            db,
            callerUid,
            body: bodyResult.data,
            nowMs: currentNowMs,
            fcm: fcmContext,
          });
          return jsonResponse(201, result);
        }

        // Remote Continuous Wave session routes (A, B, C, D)
        if (method === 'POST' && path === '/v1/sessions') {
          const bodyResult = await readOptionalJsonBody(request);
          if (!bodyResult.ok) {
            return jsonResponse(400, {
              ok: false,
              error: { code: 'invalid-body', message: bodyResult.error },
            });
          }
          const result = await createRemoteSession({
            db,
            callerUid,
            body: bodyResult.data,
            nowMs: currentNowMs,
            fcm: fcmContext,
            timingContext: {
              requestReceivedUtcMs: reqReceivedUtcMs,
              requestStartMonoMs: reqStartMonoMs,
              authMs,
            },
          });
          return jsonResponse(201, result);
        }

        const sessionVerifyMatch = path.match(
          /^\/v1\/sessions\/([^/]+)\/verify$/
        );
        if (method === 'GET' && sessionVerifyMatch) {
          const result = await verifySessionForReceiver({
            db,
            callerUid,
            sessionId: decodeURIComponent(sessionVerifyMatch[1]),
            nowMs: currentNowMs,
            timingContext: {
              requestReceivedUtcMs: reqReceivedUtcMs,
              requestStartMonoMs: reqStartMonoMs,
              authMs,
            },
          });
          return jsonResponse(200, result);
        }

        const sessionActionMatch = path.match(
          /^\/v1\/sessions\/([^/]+)\/(activate|rhythm|stop)$/
        );
        if (sessionActionMatch) {
          const sessionId = decodeURIComponent(sessionActionMatch[1]);
          const action = sessionActionMatch[2];

          const bodyResult = await readOptionalJsonBody(request);
          if (!bodyResult.ok) {
            return jsonResponse(400, {
              ok: false,
              error: { code: 'invalid-body', message: bodyResult.error },
            });
          }

          if (action === 'activate' && method === 'POST') {
            const result = await activateRemoteSession({
              db,
              callerUid,
              sessionId,
              body: bodyResult.data,
              nowMs: currentNowMs,
            });
            return jsonResponse(200, result);
          }

          if (action === 'rhythm' && method === 'PATCH') {
            const result = await updateRemoteSessionRhythm({
              db,
              callerUid,
              sessionId,
              body: bodyResult.data,
              nowMs: currentNowMs,
              fcm: fcmContext,
            });
            return jsonResponse(200, result);
          }

          if (action === 'stop' && method === 'POST') {
            const result = await stopRemoteSession({
              db,
              callerUid,
              sessionId,
              body: bodyResult.data,
              nowMs: currentNowMs,
              fcm: fcmContext,
            });
            return jsonResponse(200, result);
          }
        }

        return jsonResponse(404, {
          ok: false,
          error: {
            code: 'not-found',
            message: 'Route not found.',
          },
        });
      } catch (err) {
        return handleRouteError(err);
      }
    },
  };
}

export default createWorkerHandler();
