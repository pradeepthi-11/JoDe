import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerHandler } from '../src/index.js';
import { startNodeServer } from '../src/server.js';
import { clearJwksCache } from '../src/auth/firebaseIdToken.js';
import { clearGoogleAccessTokenCache } from '../src/auth/googleOAuth.js';
import {
  createFirestoreRestClient,
  decodeFirestoreValue,
  encodeFirestoreFields,
  FirestoreRestError,
} from '../src/services/firestoreRest.js';
import {
  buildPairId,
  SESSION_SAFETY_TIMEOUT_MS,
} from '../src/constants/touchConfig.js';
import { dispatchSessionFcmMessages } from '../src/services/fcmService.js';
import { bytesToBase64Url, utf8ToBase64Url } from '../src/utils/encoding.js';

const PROJECT_ID = 'jode-1806';
const BASE_NOW_MS = 1_765_910_000_000;
const BASE_NOW_SEC = Math.floor(BASE_NOW_MS / 1000);
const textEncoder = new TextEncoder();

async function generateKeyPair() {
  const kp = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const publicJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', kp.privateKey);
  const bytes = new Uint8Array(pkcs8);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(bin).match(/.{1,64}/g)?.join('\n')}\n-----END PRIVATE KEY-----\n`;

  return {
    kid: 'p3-key',
    privateKey: kp.privateKey,
    publicJwk: { ...publicJwk, kid: 'p3-key', alg: 'RS256', use: 'sig' },
    serviceAccountJson: JSON.stringify({
      type: 'service_account',
      project_id: PROJECT_ID,
      private_key_id: 'sa-p3',
      private_key: pem,
      client_email: `firebase-adminsdk-p3@${PROJECT_ID}.iam.gserviceaccount.com`,
      token_uri: 'https://oauth2.googleapis.com/token',
    }),
  };
}

async function signJwt(uid, kp) {
  const h = utf8ToBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: kp.kid }));
  const p = utf8ToBase64Url(
    JSON.stringify({
      iss: `https://securetoken.google.com/${PROJECT_ID}`,
      aud: PROJECT_ID,
      auth_time: BASE_NOW_SEC - 60,
      sub: uid,
      iat: BASE_NOW_SEC - 30,
      exp: BASE_NOW_SEC + 3600,
    })
  );
  const sig = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    kp.privateKey,
    textEncoder.encode(`${h}.${p}`)
  );
  return `${h}.${p}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

function createPhase3Simulator(kp, getNowMs, fcmResponder) {
  const dbDocs = new Map();
  const fcmRequests = [];
  const dbRoot = `projects/${PROJECT_ID}/databases/(default)/documents`;
  let ver = 1;

  function toRestDoc(docPath, rec) {
    return {
      name: `${dbRoot}/${docPath}`,
      fields: encodeFirestoreFields(rec.data),
      createTime: rec.createTime,
      updateTime: rec.updateTime,
    };
  }

  function seedDoc(docPath, data) {
    const ts = new Date(getNowMs()).toISOString();
    ver += 1;
    dbDocs.set(docPath, {
      data: structuredClone(data),
      createTime: ts,
      updateTime: `${ts}#v${ver}`,
    });
  }

  function addFriendship(a, b) {
    const pairId = buildPairId(a, b);
    const sorted = [a, b].sort();
    seedDoc(`friendships/${pairId}`, {
      friendshipId: pairId,
      userIds: sorted,
      status: 'accepted',
    });
  }

  async function fetchImpl(url, init = {}) {
    if (url.startsWith('https://www.googleapis.com/service_accounts/v1/jwk/')) {
      return new Response(JSON.stringify({ keys: [kp.publicJwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' },
      });
    }

    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(
        JSON.stringify({ access_token: 'ya29.mock-fcm-v1', expires_in: 3600 }),
        { status: 200 }
      );
    }

    if (url === `https://fcm.googleapis.com/v1/projects/${PROJECT_ID}/messages:send`) {
      const payload = JSON.parse(init.body);
      fcmRequests.push(payload);
      if (typeof fcmResponder === 'function') {
        return fcmResponder(payload);
      }
      return new Response(JSON.stringify({ name: 'projects/jode-1806/messages/msg_1' }), {
        status: 200,
      });
    }

    if (!url.startsWith(`https://firestore.googleapis.com/v1/${dbRoot}`)) {
      return new Response('Not found', { status: 404 });
    }

    const suffix = url.slice(`https://firestore.googleapis.com/v1/${dbRoot}`.length);
    const method = (init.method || 'GET').toUpperCase();

    if (method === 'POST' && suffix === ':batchGet') {
      const { documents = [] } = JSON.parse(init.body);
      const rows = documents.map((fullName) => {
        const docPath = fullName.replace(`${dbRoot}/`, '');
        const rec = dbDocs.get(docPath);
        if (!rec) return { missing: fullName };
        return { found: toRestDoc(docPath, rec) };
      });
      return new Response(JSON.stringify(rows), { status: 200 });
    }

    if (method === 'POST' && suffix === ':runQuery') {
      const { structuredQuery } = JSON.parse(init.body);
      const colId = structuredQuery?.from?.[0]?.collectionId;
      const f = structuredQuery?.where?.fieldFilter;
      const results = [];
      for (const [docPath, rec] of dbDocs.entries()) {
        if (!docPath.startsWith(`${colId}/`) || docPath.slice(colId.length + 1).includes('/')) {
          continue;
        }
        const arr = rec.data?.[f?.field?.fieldPath];
        if (Array.isArray(arr) && arr.includes(f?.value?.stringValue)) {
          results.push({ document: toRestDoc(docPath, rec) });
        }
      }
      return new Response(JSON.stringify(results), { status: 200 });
    }

    if (method === 'POST' && suffix === ':commit') {
      const { writes = [] } = JSON.parse(init.body);
      const nowIso = new Date(getNowMs()).toISOString();
      for (const w of writes) {
        const fullName = w.update?.name || w.delete;
        const docPath = fullName.replace(`${dbRoot}/`, '');
        const existing = dbDocs.get(docPath);
        const cond = w.currentDocument;
        if (cond?.exists === false && existing) return new Response('Conflict', { status: 409 });
        if (cond?.exists === true && !existing) return new Response('Missing', { status: 409 });
        if (cond?.updateTime && (!existing || existing.updateTime !== cond.updateTime)) {
          return new Response('Conflict', { status: 409 });
        }
      }
      const writeResults = [];
      for (const w of writes) {
        ver += 1;
        const nextUpdate = `${nowIso}#v${ver}`;
        if (w.delete) {
          dbDocs.delete(w.delete.replace(`${dbRoot}/`, ''));
          writeResults.push({ updateTime: nextUpdate });
          continue;
        }
        const docPath = w.update.name.replace(`${dbRoot}/`, '');
        const existing = dbDocs.get(docPath);
        const decoded = {};
        for (const [k, v] of Object.entries(w.update.fields || {})) {
          decoded[k] = decodeFirestoreValue(v);
        }
        const nextData = w.updateMask ? { ...(existing?.data || {}) } : {};
        if (w.updateMask) {
          for (const fp of w.updateMask.fieldPaths || []) {
            if (fp in decoded) nextData[fp] = decoded[fp];
          }
        } else {
          Object.assign(nextData, decoded);
        }
        for (const tf of w.updateTransforms || []) {
          if (tf.setToServerValue === 'REQUEST_TIME') {
            nextData[tf.fieldPath] = nowIso;
          }
        }
        dbDocs.set(docPath, {
          data: nextData,
          createTime: existing?.createTime || nowIso,
          updateTime: nextUpdate,
        });
        writeResults.push({ updateTime: nextUpdate });
      }
      return new Response(JSON.stringify({ writeResults }), { status: 200 });
    }

    if (method === 'GET') {
      const clean = suffix.split('?')[0].replace(/^\/+/, '');
      const segments = clean.split('/').filter(Boolean);
      if (segments.length % 2 === 0) {
        const rec = dbDocs.get(clean);
        if (!rec) return new Response('Not found', { status: 404 });
        return new Response(JSON.stringify(toRestDoc(clean, rec)), { status: 200 });
      }
      const prefix = `${clean}/`;
      const documents = [];
      for (const [docPath, rec] of dbDocs.entries()) {
        if (docPath.startsWith(prefix) && !docPath.slice(prefix.length).includes('/')) {
          documents.push(toRestDoc(docPath, rec));
        }
      }
      return new Response(JSON.stringify({ documents }), { status: 200 });
    }

    return new Response('Unsupported', { status: 400 });
  }

  return { dbDocs, fcmRequests, seedDoc, addFriendship, fetchImpl };
}

async function createHarness(fcmResponder) {
  clearJwksCache();
  clearGoogleAccessTokenCache();
  let nowMs = BASE_NOW_MS;
  const kp = await generateKeyPair();
  const sim = createPhase3Simulator(kp, () => nowMs, fcmResponder);
  const env = {
    FIREBASE_PROJECT_ID: PROJECT_ID,
    ENVIRONMENT: 'test',
    FIREBASE_SERVICE_ACCOUNT_JSON: kp.serviceAccountJson,
  };
  const worker = createWorkerHandler({
    fetchImpl: sim.fetchImpl,
    nowMs: () => nowMs,
  });

  const tok = (uid) => signJwt(uid, kp);
  const api = async (method, path, headers = {}, body) => {
    const h = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const res = await worker.fetch(
      new Request(`https://jode-api.example${path}`, {
        method,
        headers: h,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      env
    );
    return { status: res.status, json: await res.json() };
  };

  return {
    sim,
    tok,
    api,
    advanceMs: (ms) => {
      nowMs += ms;
    },
  };
}

test('Phase 3 FCM: Multi-receiver dispatch, strict sender exclusion, privacy masking, rhythm & STOP dispatch, and device verification', async () => {
  const h = await createHarness();
  h.sim.seedDoc('users/uid-alice', { uid: 'uid-alice', displayName: 'Alice' });
  h.sim.seedDoc('users/uid-bob', { uid: 'uid-bob', displayName: 'Bob' });
  h.sim.seedDoc('users/uid-carol', { uid: 'uid-carol', displayName: 'Carol' });
  h.sim.seedDoc('users/uid-unrelated', { uid: 'uid-unrelated', displayName: 'Other' });
  h.sim.addFriendship('uid-alice', 'uid-bob');
  h.sim.addFriendship('uid-alice', 'uid-carol');

  const aliceTok = await h.tok('uid-alice');
  const bobTok = await h.tok('uid-bob');
  const carolTok = await h.tok('uid-carol');
  const unrelatedTok = await h.tok('uid-unrelated');

  // Register devices: Alice (1), Bob (2), Carol (1), Unrelated (1)
  const regAlice = await h.api(
    'POST',
    '/v1/devices/register',
    { Authorization: `Bearer ${aliceTok}` },
    { deviceId: 'alice_phone', fcmToken: 'fcm_alice_phone_secret_token_123456' }
  );
  const regBob1 = await h.api(
    'POST',
    '/v1/devices/register',
    { Authorization: `Bearer ${bobTok}` },
    { deviceId: 'bob_phone_1', fcmToken: 'fcm_bob_phone_one_secret_token_123456' }
  );
  const regBob2 = await h.api(
    'POST',
    '/v1/devices/register',
    { Authorization: `Bearer ${bobTok}` },
    { deviceId: 'bob_phone_2', fcmToken: 'fcm_bob_phone_two_secret_token_123456' }
  );
  const regCarol = await h.api(
    'POST',
    '/v1/devices/register',
    { Authorization: `Bearer ${carolTok}` },
    { deviceId: 'carol_phone', fcmToken: 'fcm_carol_phone_secret_token_123456' }
  );
  await h.api(
    'POST',
    '/v1/devices/register',
    { Authorization: `Bearer ${unrelatedTok}` },
    { deviceId: 'other_phone', fcmToken: 'fcm_other_phone_secret_token_123456' }
  );
  assert.equal(regAlice.status, 200);
  assert.ok(regBob1.json.device.deviceAuthSecret.length >= 32);

  // 1. Alice sends hidden-identity group touch to Bob & Carol
  const startRes = await h.api(
    'POST',
    '/v1/sessions',
    { Authorization: `Bearer ${aliceTok}` },
    {
      receiverUids: ['uid-bob', 'uid-carol'],
      rhythmId: 'double-beat',
      intensityId: 'heavy',
      senderIdentityVisible: false,
      customMessage: 'You received a touch!',
    }
  );
  assert.equal(startRes.status, 201);
  assert.equal(startRes.json.delivery.fcmDispatched, true);
  assert.equal(startRes.json.delivery.targetedReceiverCount, 2);
  assert.equal(startRes.json.delivery.deliveredDeviceCount, 3); // 2 Bob + 1 Carol

  // Verify ONLY Bob & Carol tokens received FCM (never Alice or Unrelated)
  const sentTokensStart = h.sim.fcmRequests.map((r) => r.message.token).sort();
  assert.deepEqual(sentTokensStart, [
    'fcm_bob_phone_one_secret_token_123456',
    'fcm_bob_phone_two_secret_token_123456',
    'fcm_carol_phone_secret_token_123456',
  ]);
  for (const r of h.sim.fcmRequests) {
    assert.equal(r.message.data.type, 'SESSION_START');
    assert.equal(r.message.data.senderIdentityVisible, 'false');
    assert.equal(r.message.data.senderDisplayName, 'Private Touch');
    assert.equal(JSON.stringify(r).includes('Alice'), false);
    assert.equal(r.message.android.priority, 'HIGH');
  }

  const sessionId = startRes.json.session.sessionId;

  // 2. Native background device verification endpoint:
  // a) Rejects wrong device secret & sender self-verification
  const badSecretVerify = await h.api(
    'GET',
    `/v1/sessions/${sessionId}/verify-device`,
    {
      'X-JoDe-Uid': 'uid-bob',
      'X-JoDe-Device-Id': 'bob_phone_1',
      'X-JoDe-Device-Secret': 'wrong_secret_000000000000000000000000',
    }
  );
  assert.equal(badSecretVerify.status, 401);

  const senderVerify = await h.api(
    'GET',
    `/v1/sessions/${sessionId}/verify-device`,
    {
      'X-JoDe-Uid': 'uid-alice',
      'X-JoDe-Device-Id': 'alice_phone',
      'X-JoDe-Device-Secret': regAlice.json.device.deviceAuthSecret,
    }
  );
  assert.equal(senderVerify.status, 403);

  const unrelatedVerify = await h.api(
    'GET',
    `/v1/sessions/${sessionId}/verify-device`,
    { Authorization: `Bearer ${unrelatedTok}` }
  );
  assert.equal(unrelatedVerify.status, 403);

  // b) Valid receiver verification succeeds with authoritative state
  const bobVerify = await h.api(
    'GET',
    `/v1/sessions/${sessionId}/verify-device`,
    {
      'X-JoDe-Uid': 'uid-bob',
      'X-JoDe-Device-Id': 'bob_phone_1',
      'X-JoDe-Device-Secret': regBob1.json.device.deviceAuthSecret,
    }
  );
  assert.equal(bobVerify.status, 200);
  assert.equal(bobVerify.json.verified, true);
  assert.equal(bobVerify.json.session.rhythmId, 'double-beat');
  assert.equal(bobVerify.json.session.senderDisplayName, 'Private Touch');

  // 3. Unauthorized rhythm update returns 403 and sends 0 FCM messages
  const reqCountBefore = h.sim.fcmRequests.length;
  const unauthRhythm = await h.api(
    'PATCH',
    `/v1/sessions/${sessionId}/rhythm`,
    { Authorization: `Bearer ${bobTok}` },
    { rhythmId: 'rapid' }
  );
  assert.equal(unauthRhythm.status, 403);
  assert.equal(h.sim.fcmRequests.length, reqCountBefore);

  // 4. Valid rhythm update dispatches SESSION_RHYTHM_UPDATE to receivers only
  h.advanceMs(2000);
  const okRhythm = await h.api(
    'PATCH',
    `/v1/sessions/${sessionId}/rhythm`,
    { Authorization: `Bearer ${aliceTok}` },
    { rhythmId: 'rapid', intensityId: 'rigid' }
  );
  assert.equal(okRhythm.status, 200);
  assert.equal(okRhythm.json.delivery.fcmDispatched, true);
  assert.equal(okRhythm.json.delivery.deliveredDeviceCount, 3);
  const lastThree = h.sim.fcmRequests.slice(-3);
  assert.equal(lastThree.every((r) => r.message.data.type === 'SESSION_RHYTHM_UPDATE'), true);
  assert.equal(lastThree.every((r) => r.message.data.rhythmId === 'rapid'), true);

  // 5. Receiver taps STOP on notification (`device-stop`) -> ends session + dispatches SESSION_STOP + frees lock
  h.advanceMs(2000);
  const devStopRes = await h.api(
    'POST',
    `/v1/sessions/${sessionId}/device-stop`,
    {
      'X-JoDe-Uid': 'uid-bob',
      'X-JoDe-Device-Id': 'bob_phone_2',
      'X-JoDe-Device-Secret': regBob2.json.device.deviceAuthSecret,
    },
    { stoppedByRole: 'receiver' }
  );
  assert.equal(devStopRes.status, 200);
  assert.equal(devStopRes.json.session.status, 'ended');
  assert.equal(devStopRes.json.delivery.fcmDispatched, true);
  assert.equal(h.sim.fcmRequests.slice(-3).every((r) => r.message.data.type === 'SESSION_STOP'), true);
  assert.equal(h.sim.dbDocs.has('activeSessionLocks/uid-alice'), false);

  // Verification fails cleanly after ended (409 session-ended)
  const endedVerify = await h.api(
    'GET',
    `/v1/sessions/${sessionId}/verify`,
    { Authorization: `Bearer ${carolTok}` }
  );
  assert.equal(endedVerify.status, 409);

  // Direct FCM dispatch guard blocks SESSION_START / SESSION_RHYTHM_UPDATE for ended sessions
  const fakeEndedDispatch = await dispatchSessionFcmMessages({
    db: { listDocuments: async () => [] },
    projectId: PROJECT_ID,
    getFcmAccessToken: async () => 'ya29.mock',
    fetchImpl: h.sim.fetchImpl,
    session: devStopRes.json.session,
    type: 'SESSION_START',
    nowMs: BASE_NOW_MS + 5000,
  });
  assert.equal(fakeEndedDispatch.fcmDispatched, false);
  assert.equal(fakeEndedDispatch.reason, 'session-ended');
});

test('Phase 3 FCM: Cleans up UNREGISTERED/invalid FCM tokens and rejects expired dispatch', async () => {
  // Bob phone_bad returns 404 UNREGISTERED; Bob phone_good succeeds; Alice token is never targeted
  const h = await createHarness((payload) => {
    if (payload.message.token === 'fcm_bad_dead_token_0000000000000000') {
      return new Response(
        JSON.stringify({
          error: {
            code: 404,
            status: 'NOT_FOUND',
            message: 'Requested entity was not found.',
            details: [{ errorCode: 'UNREGISTERED' }],
          },
        }),
        { status: 404 }
      );
    }
    return new Response(JSON.stringify({ name: 'projects/jode-1806/messages/ok' }), {
      status: 200,
    });
  });

  h.sim.seedDoc('users/uid-alice', { uid: 'uid-alice', displayName: 'Alice' });
  h.sim.addFriendship('uid-alice', 'uid-bob');
  const aliceTok = await h.tok('uid-alice');
  const bobTok = await h.tok('uid-bob');

  await h.api(
    'POST',
    '/v1/devices/register',
    { Authorization: `Bearer ${bobTok}` },
    { deviceId: 'bob_dead_dev', fcmToken: 'fcm_bad_dead_token_0000000000000000' }
  );
  await h.api(
    'POST',
    '/v1/devices/register',
    { Authorization: `Bearer ${bobTok}` },
    { deviceId: 'bob_live_dev', fcmToken: 'fcm_good_live_token_1111111111111111' }
  );

  const res = await h.api(
    'POST',
    '/v1/sessions',
    { Authorization: `Bearer ${aliceTok}` },
    { receiverUids: ['uid-bob'], rhythmId: 'pulse' }
  );
  assert.equal(res.status, 201);
  assert.equal(res.json.delivery.fcmDispatched, true);
  assert.equal(res.json.delivery.deliveredDeviceCount, 1);
  assert.equal(res.json.delivery.invalidTokensRemoved, 1);

  // Dead device & claim were pruned; live device stays intact
  assert.equal(h.sim.dbDocs.has('users/uid-bob/devices/bob_dead_dev'), false);
  assert.equal(h.sim.dbDocs.has('users/uid-bob/devices/bob_live_dev'), true);

  // Expired session rejected by both verify and dispatchSessionFcmMessages
  h.advanceMs(SESSION_SAFETY_TIMEOUT_MS + 2000);
  const expVerify = await h.api(
    'GET',
    `/v1/sessions/${res.json.session.sessionId}/verify`,
    { Authorization: `Bearer ${bobTok}` }
  );
  assert.equal(expVerify.status, 410);
  assert.equal(expVerify.json.error.code, 'session-expired');

  const expDispatch = await dispatchSessionFcmMessages({
    db: { listDocuments: async () => [] },
    projectId: PROJECT_ID,
    getFcmAccessToken: async () => 'ya29.mock',
    fetchImpl: h.sim.fetchImpl,
    session: res.json.session,
    type: 'SESSION_RHYTHM_UPDATE',
    nowMs: BASE_NOW_MS + SESSION_SAFETY_TIMEOUT_MS + 5000,
  });
  assert.equal(expDispatch.fcmDispatched, false);
  assert.equal(expDispatch.reason, 'session-expired');
});

test('Render Node HTTP server adapter serves GET /, GET /health, and rejects unauthenticated POST', async () => {
  const server = await startNodeServer({
    port: 0,
    host: '127.0.0.1',
    env: {
      FIREBASE_PROJECT_ID: PROJECT_ID,
      ENVIRONMENT: 'production',
    },
    workerHandler: createWorkerHandler(),
  });

  try {
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    const rootJson = await rootRes.json();
    assert.equal(rootJson.ok, true);
    assert.equal(rootJson.firebaseProjectId, PROJECT_ID);

    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.environment, 'production');

    const postRes = await fetch(`${baseUrl}/v1/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiverUids: ['uid-bob'] }),
    });
    assert.equal(postRes.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('FirestoreRestClient captures safe HTTP 400, 403, and 429 diagnostics without leaking credentials', async () => {
  const secretToken = 'ya29.super-secret-oauth-token-should-never-log-1234567890';
  const loggedLines = [];
  const origConsoleError = console.error;
  console.error = (...args) => {
    loggedLines.push(args.map((a) => String(a)).join(' '));
  };

  try {
    const cases = [
      {
        httpStatus: 400,
        googleCode: 400,
        googleStatus: 'INVALID_ARGUMENT',
        googleMessage: 'Invalid Write: update_transforms requires valid fields',
        expectedPublicStatus: 502,
      },
      {
        httpStatus: 403,
        googleCode: 403,
        googleStatus: 'PERMISSION_DENIED',
        googleMessage: `Missing or insufficient permissions for account admin@jode-1806.iam.gserviceaccount.com with Bearer ${secretToken}`,
        expectedPublicStatus: 403,
      },
      {
        httpStatus: 429,
        googleCode: 429,
        googleStatus: 'RESOURCE_EXHAUSTED',
        googleMessage: 'Quota exceeded for writes on project jode-1806',
        expectedPublicStatus: 502,
      },
    ];

    for (const c of cases) {
      const client = createFirestoreRestClient({
        projectId: PROJECT_ID,
        getAccessToken: async () => secretToken,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: {
                code: c.googleCode,
                status: c.googleStatus,
                message: c.googleMessage,
              },
            }),
            { status: c.httpStatus, headers: { 'Content-Type': 'application/json' } }
          ),
      });

      await assert.rejects(
        () => client.commit([client.makeSetWrite('touchSessions/sess_1', { status: 'waiting' })]),
        (err) => {
          assert.ok(err instanceof FirestoreRestError);
          assert.equal(err.code, 'firestore-commit-failed');
          assert.equal(err.message, 'Failed to commit Firestore write.');
          assert.equal(err.status, c.expectedPublicStatus);
          assert.equal(err.details.operation, 'commit');
          assert.equal(err.details.httpStatus, c.httpStatus);
          assert.equal(err.details.googleCode, c.googleCode);
          assert.equal(err.details.googleStatus, c.googleStatus);
          assert.ok(err.details.googleMessage);
          assert.equal(err.details.googleMessage.includes(secretToken), false);
          assert.equal(err.details.googleMessage.includes('admin@jode-1806'), false);
          return true;
        }
      );
    }

    // Verify getDocument, batchGetDocuments, and runQuery capture safe diagnostics on 403/400/429
    const failingReadOps = [
      { op: 'getDocument', status: 403, code: 'PERMISSION_DENIED', expectedCode: 'firestore-read-failed', fn: (c) => c.getDocument('users/u1') },
      { op: 'batchGetDocuments', status: 400, code: 'INVALID_ARGUMENT', expectedCode: 'firestore-batch-read-failed', fn: (c) => c.batchGetDocuments(['users/u1']) },
      { op: 'runQuery', status: 429, code: 'RESOURCE_EXHAUSTED', expectedCode: 'firestore-query-failed', fn: (c) => c.runQuery({ from: [{ collectionId: 'touchSessions' }] }) },
    ];
    for (const ro of failingReadOps) {
      const client = createFirestoreRestClient({
        projectId: PROJECT_ID,
        getAccessToken: async () => secretToken,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ error: { code: ro.status, status: ro.code, message: `${ro.op} failure` } }),
            { status: ro.status, headers: { 'Content-Type': 'application/json' } }
          ),
      });
      await assert.rejects(
        () => ro.fn(client),
        (err) => {
          assert.equal(err.code, ro.expectedCode);
          assert.equal(err.details.operation, ro.op);
          assert.equal(err.details.httpStatus, ro.status);
          assert.equal(err.details.googleStatus, ro.code);
          return true;
        }
      );
    }

    const combinedLogs = loggedLines.join('\n');
    assert.equal(combinedLogs.includes(secretToken), false);
    assert.equal(combinedLogs.includes('admin@jode-1806'), false);
    assert.ok(combinedLogs.includes('http=400 googleCode=400 googleStatus=INVALID_ARGUMENT'));
    assert.ok(combinedLogs.includes('http=403 googleCode=403 googleStatus=PERMISSION_DENIED'));
    assert.ok(combinedLogs.includes('http=429 googleCode=429 googleStatus=RESOURCE_EXHAUSTED'));

    // Verify HTTP 400 FAILED_PRECONDITION and HTTP 400 ABORTED classify as firestore-conflict (409)
    // while preserving HTTP 409/412 conflict behavior and diagnostic details
    for (const conflictCase of [
      {
        httpStatus: 400,
        googleCode: 400,
        googleStatus: 'FAILED_PRECONDITION',
        googleMessage: 'The stored version does not match the required base version.',
      },
      {
        httpStatus: 400,
        googleCode: 400,
        googleStatus: 'ABORTED',
        googleMessage: 'Transaction aborted due to cross-transaction contention.',
      },
      {
        httpStatus: 409,
        googleCode: 409,
        googleStatus: 'ABORTED',
        googleMessage: 'Lock conflict',
      },
      {
        httpStatus: 412,
        googleCode: 412,
        googleStatus: 'FAILED_PRECONDITION',
        googleMessage: 'Precondition failed',
      },
    ]) {
      const client = createFirestoreRestClient({
        projectId: PROJECT_ID,
        getAccessToken: async () => secretToken,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: {
                code: conflictCase.googleCode,
                status: conflictCase.googleStatus,
                message: conflictCase.googleMessage,
              },
            }),
            { status: conflictCase.httpStatus, headers: { 'Content-Type': 'application/json' } }
          ),
      });

      await assert.rejects(
        () => client.commit([client.makeSetWrite('activeSessionLocks/uid-alice', { status: 'active' })]),
        (err) => {
          assert.ok(err instanceof FirestoreRestError);
          assert.equal(err.code, 'firestore-conflict');
          assert.equal(err.status, 409);
          assert.equal(err.details.operation, 'commit');
          assert.equal(err.details.httpStatus, conflictCase.httpStatus);
          assert.equal(err.details.googleStatus, conflictCase.googleStatus);
          assert.equal(err.details.googleMessage, conflictCase.googleMessage);
          return true;
        }
      );
    }
  } finally {
    console.error = origConsoleError;
  }
});

test('Phase 3 FCM reliability: logs sanitized FCM HTTP & Google error codes without exposing secrets, and supports verified offline-signout cleanup', async () => {
  const loggedLines = [];
  const origConsoleError = console.error;
  console.error = (...args) => {
    loggedLines.push(args.map(String).join(' '));
  };

  try {
    const secretAccessToken = 'ya29.super_secret_oauth_token_value_should_never_log';
    const rawFcmToken = 'fcm_live_device_token_secret_1234567890abcdefghijklmnopqrstuvwxyz';
    const h = await createHarness((payload) => {
      if (payload.message.token === rawFcmToken) {
        return new Response(
          JSON.stringify({
            error: {
              code: 403,
              status: 'PERMISSION_DENIED',
              message: `Permission denied for token ${rawFcmToken} with email admin@jode-1806.iam.gserviceaccount.com`,
              details: [{ errorCode: 'THIRD_PARTY_AUTH_ERROR' }],
            },
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ name: 'projects/jode-1806/messages/ok' }), {
        status: 200,
      });
    });

    h.sim.seedDoc('users/uid-alice', { uid: 'uid-alice', displayName: 'Alice' });
    h.sim.seedDoc('users/uid-bob', { uid: 'uid-bob', displayName: 'Bob' });
    h.sim.addFriendship('uid-alice', 'uid-bob');
    const aliceTok = await h.tok('uid-alice');
    const bobTok = await h.tok('uid-bob');

    // Bob registers on shared_phone_1
    const bobReg = await h.api(
      'POST',
      '/v1/devices/register',
      { Authorization: `Bearer ${bobTok}` },
      { deviceId: 'shared_phone_1', fcmToken: rawFcmToken }
    );
    assert.equal(bobReg.status, 200);
    const bobDeviceSecret = bobReg.json.device.deviceAuthSecret;
    assert.ok(typeof bobDeviceSecret === 'string' && bobDeviceSecret.length >= 32);

    // 1. Direct sanitized FCM error log verification (never leaks OAuth token, FCM token, or email)
    const dispatchRes = await dispatchSessionFcmMessages({
      db: {
        listDocuments: async () => [
          {
            id: 'shared_phone_1',
            data: {
              deviceId: 'shared_phone_1',
              uid: 'uid-bob',
              fcmToken: rawFcmToken,
              tokenHash: 'fake_hash',
            },
          },
        ],
      },
      projectId: PROJECT_ID,
      getFcmAccessToken: async () => secretAccessToken,
      fetchImpl: h.sim.fetchImpl,
      session: {
        sessionId: 'sess_log_check_1',
        senderUid: 'uid-alice',
        receiverUids: ['uid-bob'],
        status: 'waiting',
        createdAt: new Date(BASE_NOW_MS).toISOString(),
        updatedAt: new Date(BASE_NOW_MS).toISOString(),
      },
      type: 'SESSION_START',
      nowMs: BASE_NOW_MS + 1000,
    });
    assert.equal(dispatchRes.fcmDispatched, true);
    assert.equal(dispatchRes.deliveredDeviceCount, 0);

    // OAuth failure is also logged with safe code only
    const oauthErrDispatch = await dispatchSessionFcmMessages({
      db: { listDocuments: async () => [] },
      projectId: PROJECT_ID,
      getFcmAccessToken: async () => {
        const e = new Error('private_key invalid');
        e.code = 'oauth-exchange-failed';
        throw e;
      },
      fetchImpl: h.sim.fetchImpl,
      session: {
        sessionId: 'sess_log_oauth_1',
        senderUid: 'uid-alice',
        receiverUids: ['uid-bob'],
        status: 'waiting',
        createdAt: new Date(BASE_NOW_MS).toISOString(),
      },
      type: 'SESSION_START',
      nowMs: BASE_NOW_MS + 1000,
    });
    assert.equal(oauthErrDispatch.reason, 'fcm-not-configured');

    const logsText = loggedLines.join('\n');
    assert.ok(
      logsText.includes(
        'delivery_failed type=SESSION_START sessionId=sess_log_check_1 http=403 fcmCode=THIRD_PARTY_AUTH_ERROR googleStatus=PERMISSION_DENIED'
      )
    );
    assert.ok(
      logsText.includes(
        'oauth_token_failed type=SESSION_START sessionId=sess_log_oauth_1 code=oauth-exchange-failed'
      )
    );
    assert.equal(logsText.includes(rawFcmToken), false);
    assert.equal(logsText.includes(secretAccessToken), false);
    assert.equal(logsText.includes('admin@jode-1806.iam.gserviceaccount.com'), false);

    // 2. Account switch security: without Bob's device secret or logout, Alice gets 403 token-ownership-conflict
    const unauthorizedHijack = await h.api(
      'POST',
      '/v1/devices/register',
      { Authorization: `Bearer ${aliceTok}` },
      { deviceId: 'shared_phone_1', fcmToken: rawFcmToken }
    );
    assert.equal(unauthorizedHijack.status, 403);
    assert.equal(unauthorizedHijack.json.error.code, 'token-ownership-conflict');

    // Wrong secret or mismatched deviceId cannot release Bob's device
    const wrongSecretDelete = await h.api(
      'DELETE',
      '/v1/devices/shared_phone_1',
      {
        'X-JoDe-Uid': 'uid-bob',
        'X-JoDe-Device-Id': 'shared_phone_1',
        'X-JoDe-Device-Secret': '0'.repeat(64),
      }
    );
    assert.equal(wrongSecretDelete.status, 401);

    const mismatchedIdDelete = await h.api(
      'DELETE',
      '/v1/devices/other_phone_2',
      {
        'X-JoDe-Uid': 'uid-bob',
        'X-JoDe-Device-Id': 'shared_phone_1',
        'X-JoDe-Device-Secret': bobDeviceSecret,
      }
    );
    assert.equal(mismatchedIdDelete.status, 403);

    // Replaying offline sign-out release with Bob's verified per-device secret frees the token claim cleanly
    const deviceAuthDelete = await h.api(
      'DELETE',
      '/v1/devices/shared_phone_1',
      {
        'X-JoDe-Uid': 'uid-bob',
        'X-JoDe-Device-Id': 'shared_phone_1',
        'X-JoDe-Device-Secret': bobDeviceSecret,
      }
    );
    assert.equal(deviceAuthDelete.status, 200);
    assert.equal(deviceAuthDelete.json.removed, true);

    // Now Alice can register the same physical phone's FCM token without permanent conflict
    const aliceRegAfterRelease = await h.api(
      'POST',
      '/v1/devices/register',
      { Authorization: `Bearer ${aliceTok}` },
      { deviceId: 'shared_phone_1', fcmToken: rawFcmToken }
    );
    assert.equal(aliceRegAfterRelease.status, 200);
  } finally {
    console.error = origConsoleError;
  }
});

test('Friend Request FCM: validates auth/receiver, prevents duplicates, excludes sender, targets multi-device receivers, respects privacy, and cleans dead tokens', async () => {
  const deadToken = 'fcm_fr_dead_token_0000000000000000000000000';
  const h = await createHarness((payload) => {
    if (payload.message.token === deadToken) {
      return new Response(
        JSON.stringify({
          error: {
            code: 404,
            status: 'NOT_FOUND',
            message: 'Requested entity was not found.',
            details: [{ errorCode: 'UNREGISTERED' }],
          },
        }),
        { status: 404 }
      );
    }
    return new Response(JSON.stringify({ name: 'projects/jode-1806/messages/fr_1' }), {
      status: 200,
    });
  });

  h.sim.seedDoc('users/uid-alice', {
    uid: 'uid-alice',
    joDeId: 'alice_1',
    displayName: 'Alice',
  });
  h.sim.seedDoc('users/uid-bob', {
    uid: 'uid-bob',
    joDeId: 'bob_2',
    displayName: 'Bob',
  });
  h.sim.seedDoc('joDeIds/alice_1', {
    uid: 'uid-alice',
    joDeId: 'alice_1',
    displayName: 'Alice',
  });
  h.sim.seedDoc('joDeIds/bob_2', {
    uid: 'uid-bob',
    joDeId: 'bob_2',
    displayName: 'Bob',
  });

  const aliceTok = await h.tok('uid-alice');
  const bobTok = await h.tok('uid-bob');

  // Register 1 device for Alice (sender) and 3 devices for Bob (2 live + 1 dead)
  await h.api(
    'POST',
    '/v1/devices/register',
    { Authorization: `Bearer ${aliceTok}` },
    { deviceId: 'alice_dev_1', fcmToken: 'fcm_fr_alice_dev_1_abcdefghijklmnop' }
  );
  await h.api(
    'POST',
    '/v1/devices/register',
    { Authorization: `Bearer ${bobTok}` },
    { deviceId: 'bob_dev_1', fcmToken: 'fcm_fr_bob_dev_1_abcdefghijklmnopq' }
  );
  await h.api(
    'POST',
    '/v1/devices/register',
    { Authorization: `Bearer ${bobTok}` },
    { deviceId: 'bob_dev_2', fcmToken: 'fcm_fr_bob_dev_2_abcdefghijklmnopq' }
  );
  await h.api(
    'POST',
    '/v1/devices/register',
    { Authorization: `Bearer ${bobTok}` },
    { deviceId: 'bob_dev_dead', fcmToken: deadToken }
  );

  // 1. Unauthenticated rejected
  const unauthRes = await h.api('POST', '/v1/friend-requests', {}, { targetUid: 'uid-bob' });
  assert.equal(unauthRes.status, 401);

  // 2. Sender spoofing rejected
  const spoofRes = await h.api(
    'POST',
    '/v1/friend-requests',
    { Authorization: `Bearer ${aliceTok}` },
    { senderUid: 'uid-bob', targetUid: 'uid-bob' }
  );
  assert.equal(spoofRes.status, 403);
  assert.equal(spoofRes.json.error.code, 'sender-spoof-rejected');

  // 3. Self request & nonexistent receiver rejected cleanly without dispatching FCM
  const selfRes = await h.api(
    'POST',
    '/v1/friend-requests',
    { Authorization: `Bearer ${aliceTok}` },
    { targetUid: 'uid-alice' }
  );
  assert.equal(selfRes.status, 400);
  const missingUserRes = await h.api(
    'POST',
    '/v1/friend-requests',
    { Authorization: `Bearer ${aliceTok}` },
    { targetUid: 'uid-nobody' }
  );
  assert.equal(missingUserRes.status, 404);
  assert.equal(h.sim.fcmRequests.length, 0);

  // 4. Valid friend request Alice -> Bob creates Firestore doc + dispatches to Bob's 3 devices (2 live + 1 pruned), never Alice
  const okRes = await h.api(
    'POST',
    '/v1/friend-requests',
    { Authorization: `Bearer ${aliceTok}` },
    { targetUid: 'uid-bob', targetJoDeId: 'bob_2' }
  );
  assert.equal(okRes.status, 201);
  assert.equal(okRes.json.pairId, 'uid-alice_uid-bob');
  assert.equal(okRes.json.status, 'pending');
  assert.equal(okRes.json.delivery.fcmDispatched, true);
  assert.equal(okRes.json.delivery.deliveredDeviceCount, 2);
  assert.equal(okRes.json.delivery.invalidTokensRemoved, 1);

  // Dead Bob device removed; live Bob devices remain; Alice never targeted
  assert.equal(h.sim.dbDocs.has('users/uid-bob/devices/bob_dev_dead'), false);
  assert.equal(h.sim.dbDocs.has('users/uid-bob/devices/bob_dev_1'), true);
  assert.equal(h.sim.dbDocs.has('users/uid-bob/devices/bob_dev_2'), true);
  assert.equal(
    h.sim.fcmRequests.some((r) => r.message.token === 'fcm_fr_alice_dev_1_abcdefghijklmnop'),
    false
  );
  const frPush = h.sim.fcmRequests[0].message;
  assert.equal(frPush.data.type, 'FRIEND_REQUEST');
  assert.equal(frPush.data.requestId, 'uid-alice_uid-bob');
  assert.equal(frPush.data.senderIdentityVisible, 'true');
  assert.equal(frPush.data.senderDisplayName, 'Alice');
  assert.equal(frPush.data.senderUid, undefined);
  assert.equal(frPush.data.receiverUid, undefined);
  assert.equal(frPush.data.senderUidHash.length, 64);

  // 5. Duplicate request is rejected with 409 and sends ZERO duplicate FCM notifications
  const prevFcmCount = h.sim.fcmRequests.length;
  const dupRes = await h.api(
    'POST',
    '/v1/friend-requests',
    { Authorization: `Bearer ${aliceTok}` },
    { targetUid: 'uid-bob', targetJoDeId: 'bob_2' }
  );
  assert.equal(dupRes.status, 409);
  assert.equal(dupRes.json.error.code, 'duplicate-pending');
  assert.equal(h.sim.fcmRequests.length, prevFcmCount);

  // 6. Privacy setting (`previewEnabled: false`) hides senderDisplayName in FCM payload on re-request after decline
  h.sim.seedDoc('friendRequests/uid-alice_uid-bob', {
    ...h.sim.dbDocs.get('friendRequests/uid-alice_uid-bob').data,
    status: 'declined',
  });
  h.sim.seedDoc('userPreferences/uid-bob', {
    uid: 'uid-bob',
    previewEnabled: false,
  });
  h.advanceMs(2000);
  const privateRes = await h.api(
    'POST',
    '/v1/friend-requests',
    { Authorization: `Bearer ${aliceTok}` },
    { targetUid: 'uid-bob', targetJoDeId: 'bob_2' }
  );
  assert.equal(privateRes.status, 201);
  const lastFrPush = h.sim.fcmRequests[h.sim.fcmRequests.length - 1].message;
  assert.equal(lastFrPush.data.senderIdentityVisible, 'false');
  assert.equal(lastFrPush.data.senderDisplayName, '');
});

test('Phase 3 Diagnostics: session creation & device verification report monotonic stage timings without altering behavior', async () => {
  const h = await createHarness(() =>
    new Response(JSON.stringify({ name: 'projects/jode-1806/messages/diag_1' }), {
      status: 200,
    })
  );

  h.sim.addFriendship('uid-alice', 'uid-bob');
  h.sim.seedDoc('users/uid-alice', {
    uid: 'uid-alice',
    displayName: 'Alice',
    joDeId: 'alice_1',
  });

  const aliceTok = await h.tok('uid-alice');
  const bobTok = await h.tok('uid-bob');

  const regRes = await h.api(
    'POST',
    '/v1/devices/register',
    { Authorization: `Bearer ${bobTok}` },
    { deviceId: 'bob_dev_1', fcmToken: 'fcm_diag_bob_token_12345678901234567890' }
  );
  assert.equal(regRes.status, 200);
  const bobSecret = regRes.json.device.deviceAuthSecret;

  const createRes = await h.api(
    'POST',
    '/v1/sessions',
    { Authorization: `Bearer ${aliceTok}` },
    { receiverUids: ['uid-bob'], rhythmId: 'pulse' }
  );
  assert.equal(createRes.status, 201);
  assert.equal(createRes.json.ok, true);
  assert.ok(createRes.json.diagnostics);
  assert.equal(createRes.json.diagnostics.sessionId, createRes.json.session.sessionId);
  assert.equal(typeof createRes.json.diagnostics.requestReceivedUtcMs, 'number');
  assert.equal(typeof createRes.json.diagnostics.fcmDispatchedUtcMs, 'number');
  assert.equal(typeof createRes.json.diagnostics.workerResponseUtcMs, 'number');

  const d = createRes.json.diagnostics.durationsMs;
  for (const key of [
    'authMs',
    'prechecksMs',
    'lockReadMs',
    'firestoreCommitMs',
    'fcmOauthMs',
    'fcmLookupMs',
    'fcmSendMs',
    'workerTotalMs',
  ]) {
    assert.equal(typeof d[key], 'number', `Expected numeric ${key}`);
    assert.ok(d[key] >= 0, `Expected non-negative ${key}`);
  }

  const startPush = h.sim.fcmRequests[0].message;
  assert.ok(Number(startPush.data.workerDispatchedAtMs) > 0);

  const verifyRes = await h.api(
    'GET',
    `/v1/sessions/${encodeURIComponent(createRes.json.session.sessionId)}/verify-device`,
    {
      'X-JoDe-Uid': 'uid-bob',
      'X-JoDe-Device-Id': 'bob_dev_1',
      'X-JoDe-Device-Secret': bobSecret,
    }
  );
  assert.equal(verifyRes.status, 200);
  assert.equal(verifyRes.json.verified, true);
  assert.equal(typeof verifyRes.json.diagnostics?.durationsMs?.authMs, 'number');
  assert.equal(typeof verifyRes.json.diagnostics?.durationsMs?.verifyDbMs, 'number');
  assert.equal(typeof verifyRes.json.diagnostics?.durationsMs?.workerTotalMs, 'number');
});
