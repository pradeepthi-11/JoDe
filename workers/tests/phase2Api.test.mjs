import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerHandler } from '../src/index.js';
import { clearJwksCache } from '../src/auth/firebaseIdToken.js';
import { clearGoogleAccessTokenCache } from '../src/auth/googleOAuth.js';
import {
  decodeFirestoreValue,
  encodeFirestoreFields,
} from '../src/services/firestoreRest.js';
import {
  buildPairId,
  SESSION_SAFETY_TIMEOUT_MS,
} from '../src/constants/touchConfig.js';
import { bytesToBase64Url, utf8ToBase64Url } from '../src/utils/encoding.js';

const PROJECT_ID = 'jode-1806';
const BASE_NOW_MS = 1_765_890_000_000;
const BASE_NOW_SEC = Math.floor(BASE_NOW_MS / 1000);
const textEncoder = new TextEncoder();

async function generateTestRsaKeyPair(kid = 'phase2-key-1') {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
  const bytes = new Uint8Array(pkcs8);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  const b64 = btoa(bin).match(/.{1,64}/g)?.join('\n') || '';
  const serviceAccountJson = JSON.stringify({
    type: 'service_account',
    project_id: PROJECT_ID,
    private_key_id: 'sa-key-p2',
    private_key: `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`,
    client_email: `firebase-adminsdk-p2@${PROJECT_ID}.iam.gserviceaccount.com`,
    token_uri: 'https://oauth2.googleapis.com/token',
  });

  return {
    kid,
    privateKey: keyPair.privateKey,
    publicJwk: { ...publicJwk, kid, alg: 'RS256', use: 'sig' },
    serviceAccountJson,
  };
}

async function signUserJwt(uid, keyPair, overrides = {}) {
  const header = { alg: 'RS256', typ: 'JWT', kid: keyPair.kid };
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    auth_time: BASE_NOW_SEC - 120,
    sub: uid,
    iat: BASE_NOW_SEC - 60,
    exp: BASE_NOW_SEC + 3600,
    email: `${uid}@example.com`,
    email_verified: true,
    firebase: { sign_in_provider: 'password' },
    ...overrides,
  };
  const h = utf8ToBase64Url(JSON.stringify(header));
  const p = utf8ToBase64Url(JSON.stringify(payload));
  const unsigned = `${h}.${p}`;
  const sig = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    keyPair.privateKey,
    textEncoder.encode(unsigned)
  );
  return `${unsigned}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

/**
 * Simulates Google JWK endpoint, OAuth token endpoint, and Firestore REST API v1
 * (:batchGet, :runQuery, :commit with preconditions & REQUEST_TIME transforms, GET/list).
 */
function createMockFirebaseNetwork(keyPair, getNowMs) {
  const dbDocs = new Map();
  const dbRoot = `projects/${PROJECT_ID}/databases/(default)/documents`;
  let versionCounter = 1;

  function toRestDoc(docPath, record) {
    return {
      name: `${dbRoot}/${docPath}`,
      fields: encodeFirestoreFields(record.data),
      createTime: record.createTime,
      updateTime: record.updateTime,
    };
  }

  function seedDoc(docPath, data) {
    const ts = new Date(getNowMs()).toISOString();
    versionCounter += 1;
    dbDocs.set(docPath, {
      data: structuredClone(data),
      createTime: ts,
      updateTime: `${ts}#v${versionCounter}`,
    });
  }

  function addFriendship(uidA, uidB) {
    const pairId = buildPairId(uidA, uidB);
    const sorted = [uidA, uidB].sort();
    seedDoc(`friendships/${pairId}`, {
      friendshipId: pairId,
      userIds: sorted,
      user1Uid: sorted[0],
      user2Uid: sorted[1],
      status: 'accepted',
    });
  }

  async function fetchImpl(url, init = {}) {
    if (url.startsWith('https://www.googleapis.com/service_accounts/v1/jwk/')) {
      return new Response(JSON.stringify({ keys: [keyPair.publicJwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' },
      });
    }

    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(
        JSON.stringify({ access_token: 'ya29.mock-phase2-token', expires_in: 3600 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (!url.startsWith(`https://firestore.googleapis.com/v1/${dbRoot}`)) {
      return new Response('Not found', { status: 404 });
    }

    const authHeader = init.headers?.Authorization || '';
    if (!authHeader.startsWith('Bearer ya29.')) {
      return new Response('Unauthorized', { status: 403 });
    }

    const suffix = url.slice(`https://firestore.googleapis.com/v1/${dbRoot}`.length);
    const method = (init.method || 'GET').toUpperCase();

    // :batchGet
    if (method === 'POST' && suffix === ':batchGet') {
      const { documents = [] } = JSON.parse(init.body);
      const rows = documents.map((fullName) => {
        const docPath = fullName.replace(`${dbRoot}/`, '');
        const rec = dbDocs.get(docPath);
        if (!rec) {
          return { missing: fullName, readTime: new Date(getNowMs()).toISOString() };
        }
        return {
          found: toRestDoc(docPath, rec),
          readTime: new Date(getNowMs()).toISOString(),
        };
      });
      return new Response(JSON.stringify(rows), { status: 200 });
    }

    // :runQuery (supports ARRAY_CONTAINS on top-level collection)
    if (method === 'POST' && suffix === ':runQuery') {
      const { structuredQuery } = JSON.parse(init.body);
      const colId = structuredQuery?.from?.[0]?.collectionId;
      const filter = structuredQuery?.where?.fieldFilter;
      const fieldPath = filter?.field?.fieldPath;
      const targetVal = filter?.value?.stringValue;

      const results = [];
      for (const [docPath, rec] of dbDocs.entries()) {
        if (!docPath.startsWith(`${colId}/`) || docPath.slice(colId.length + 1).includes('/')) {
          continue;
        }
        if (filter?.op === 'ARRAY_CONTAINS') {
          const arr = rec.data?.[fieldPath];
          if (Array.isArray(arr) && arr.includes(targetVal)) {
            results.push({ document: toRestDoc(docPath, rec) });
          }
        }
      }
      return new Response(JSON.stringify(results), { status: 200 });
    }

    // :commit (validates preconditions and applies writes atomically)
    if (method === 'POST' && suffix === ':commit') {
      const { writes = [] } = JSON.parse(init.body);
      const nowIso = new Date(getNowMs()).toISOString();

      // Precondition verification phase
      for (const w of writes) {
        const fullName = w.update?.name || w.delete;
        const docPath = fullName.replace(`${dbRoot}/`, '');
        const existing = dbDocs.get(docPath);
        const cond = w.currentDocument;
        if (cond?.exists === false && existing) {
          return new Response('Already exists', { status: 409 });
        }
        if (cond?.exists === true && !existing) {
          return new Response('Missing doc', { status: 409 });
        }
        if (cond?.updateTime && (!existing || existing.updateTime !== cond.updateTime)) {
          return new Response('Precondition mismatch', { status: 409 });
        }
      }

      // Commit phase
      const writeResults = [];
      for (const w of writes) {
        versionCounter += 1;
        const nextUpdateTime = `${nowIso}#v${versionCounter}`;
        if (w.delete) {
          const docPath = w.delete.replace(`${dbRoot}/`, '');
          dbDocs.delete(docPath);
          writeResults.push({ updateTime: nextUpdateTime });
          continue;
        }

        const docPath = w.update.name.replace(`${dbRoot}/`, '');
        const existing = dbDocs.get(docPath);
        const decodedPatch = {};
        for (const [k, v] of Object.entries(w.update.fields || {})) {
          decodedPatch[k] = decodeFirestoreValue(v);
        }

        const nextData = w.updateMask
          ? { ...(existing?.data || {}) }
          : {};
        if (w.updateMask) {
          for (const fp of w.updateMask.fieldPaths || []) {
            if (fp in decodedPatch) {
              nextData[fp] = decodedPatch[fp];
            }
          }
        } else {
          Object.assign(nextData, decodedPatch);
        }

        for (const tf of w.updateTransforms || []) {
          if (tf.setToServerValue === 'REQUEST_TIME') {
            nextData[tf.fieldPath] = nowIso;
          }
        }

        dbDocs.set(docPath, {
          data: nextData,
          createTime: existing?.createTime || nowIso,
          updateTime: nextUpdateTime,
        });
        writeResults.push({ updateTime: nextUpdateTime });
      }
      return new Response(JSON.stringify({ writeResults }), { status: 200 });
    }

    // Single document GET or subcollection LIST
    if (method === 'GET') {
      const cleanSuffix = suffix.split('?')[0].replace(/^\/+/, '');
      const segments = cleanSuffix.split('/').filter(Boolean);
      if (segments.length % 2 === 0) {
        const rec = dbDocs.get(cleanSuffix);
        if (!rec) return new Response('Not found', { status: 404 });
        return new Response(JSON.stringify(toRestDoc(cleanSuffix, rec)), { status: 200 });
      }
      const prefix = `${cleanSuffix}/`;
      const documents = [];
      for (const [docPath, rec] of dbDocs.entries()) {
        if (docPath.startsWith(prefix) && !docPath.slice(prefix.length).includes('/')) {
          documents.push(toRestDoc(docPath, rec));
        }
      }
      return new Response(JSON.stringify({ documents }), { status: 200 });
    }

    return new Response('Unsupported method', { status: 400 });
  }

  return { dbDocs, seedDoc, addFriendship, fetchImpl };
}

async function setupHarness() {
  clearJwksCache();
  clearGoogleAccessTokenCache();
  let nowMs = BASE_NOW_MS;
  const keyPair = await generateTestRsaKeyPair();
  const mockNet = createMockFirebaseNetwork(keyPair, () => nowMs);
  const env = {
    FIREBASE_PROJECT_ID: PROJECT_ID,
    ENVIRONMENT: 'test',
    FIREBASE_SERVICE_ACCOUNT_JSON: keyPair.serviceAccountJson,
  };
  const worker = createWorkerHandler({
    fetchImpl: mockNet.fetchImpl,
    nowMs: () => nowMs,
  });

  const tok = (uid, overrides) => signUserJwt(uid, keyPair, overrides);
  const callApi = async (method, path, token, body) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await worker.fetch(
      new Request(`https://jode-api.example${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      env
    );
    return { status: res.status, json: await res.json() };
  };

  return {
    keyPair,
    mockNet,
    env,
    tok,
    callApi,
    advanceMs: (ms) => {
      nowMs += ms;
    },
    getNowMs: () => nowMs,
  };
}

test('Phase 2: Session creation validates auth, friendships, spoofing, duplicates, >8 receivers, invalid rhythm, and privacy', async () => {
  const h = await setupHarness();
  h.mockNet.seedDoc('users/uid-alice', { uid: 'uid-alice', displayName: 'Alice' });
  h.mockNet.addFriendship('uid-alice', 'uid-bob');
  h.mockNet.addFriendship('uid-alice', 'uid-carol');

  const aliceTok = await h.tok('uid-alice');

  // 1. Missing auth
  const noAuth = await h.callApi('POST', '/v1/sessions', null, {
    receiverUids: ['uid-bob'],
  });
  assert.equal(noAuth.status, 401);

  // 2. Invalid / expired token
  const expTok = await h.tok('uid-alice', { exp: BASE_NOW_SEC - 10 });
  const expRes = await h.callApi('POST', '/v1/sessions', expTok, {
    receiverUids: ['uid-bob'],
  });
  assert.equal(expRes.status, 401);
  assert.equal(expRes.json.error.code, 'token-expired');

  // 3. Sender UID spoofing
  const spoofRes = await h.callApi('POST', '/v1/sessions', aliceTok, {
    senderUid: 'uid-bob',
    receiverUids: ['uid-carol'],
  });
  assert.equal(spoofRes.status, 403);
  assert.equal(spoofRes.json.error.code, 'sender-spoof-rejected');

  // 4. Non-friend receiver rejected
  const strangerRes = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-stranger'],
  });
  assert.equal(strangerRes.status, 403);
  assert.equal(strangerRes.json.error.code, 'not-friend');

  // 5. Duplicate receiver rejected
  const dupRes = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob', 'uid-bob'],
  });
  assert.equal(dupRes.status, 400);
  assert.equal(dupRes.json.error.code, 'duplicate-receiver');

  // 6. More than 8 receivers rejected
  const nineFriends = Array.from({ length: 9 }, (_, i) => `uid-f${i}`);
  nineFriends.forEach((f) => h.mockNet.addFriendship('uid-alice', f));
  const tooManyRes = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: nineFriends,
  });
  assert.equal(tooManyRes.status, 400);
  assert.equal(tooManyRes.json.error.code, 'too-many-recipients');

  // 7. Invalid rhythm / intensity values rejected
  const badRhythmRes = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob'],
    rhythmId: 'earthquake',
  });
  assert.equal(badRhythmRes.status, 400);
  assert.equal(badRhythmRes.json.error.code, 'invalid-rhythm');

  // 8. Recipient privacy preferences ('nobody' / 'selected') enforced on backend
  h.mockNet.seedDoc('userPreferences/uid-bob', {
    uid: 'uid-bob',
    incomingPermissionMode: 'nobody',
  });
  const nobodyRes = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob'],
  });
  assert.equal(nobodyRes.status, 403);
  assert.equal(nobodyRes.json.error.code, 'recipient-not-permitting');

  h.mockNet.seedDoc('userPreferences/uid-bob', {
    uid: 'uid-bob',
    incomingPermissionMode: 'selected',
    allowedSenderUids: ['uid-carol'],
  });
  const selectedDeniedRes = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob'],
  });
  assert.equal(selectedDeniedRes.status, 403);

  // Allow Alice in selected list & test hidden sender identity masking
  h.mockNet.seedDoc('userPreferences/uid-bob', {
    uid: 'uid-bob',
    incomingPermissionMode: 'selected',
    allowedSenderUids: ['uid-alice'],
  });
  const okHiddenRes = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob', 'uid-carol'],
    rhythmId: 'double-beat',
    intensityId: 'heavy',
    senderIdentityVisible: false,
    customMessage: 'Thinking of you',
  });
  assert.equal(okHiddenRes.status, 201);
  assert.equal(okHiddenRes.json.session.senderUid, 'uid-alice');
  assert.equal(okHiddenRes.json.session.senderDisplayName, 'Private Touch');
  assert.equal(okHiddenRes.json.session.senderIdentityVisible, false);
  assert.equal(okHiddenRes.json.delivery.fcmDispatched, false);

  // Concurrent duplicate outgoing session blocked
  const conflictRes = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob'],
  });
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.json.error.code, 'active-session-conflict');
});

test('Phase 2: Activation, rhythm updates, STOP idempotency, unauthorized callers, and 120s expiry enforcement', async () => {
  const h = await setupHarness();
  h.mockNet.seedDoc('users/uid-alice', { uid: 'uid-alice', displayName: 'Alice' });
  h.mockNet.addFriendship('uid-alice', 'uid-bob');
  h.mockNet.addFriendship('uid-alice', 'uid-carol');

  const aliceTok = await h.tok('uid-alice');
  const bobTok = await h.tok('uid-bob');
  const carolTok = await h.tok('uid-carol');
  const eveTok = await h.tok('uid-eve');

  const created = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob', 'uid-carol'],
    rhythmId: 'steady',
  });
  assert.equal(created.status, 201);
  const sessionId = created.json.session.sessionId;

  // Unauthorized receiver activation attempts:
  // a) Sender tries to activate their own receiver status
  const senderAct = await h.callApi(
    'POST',
    `/v1/sessions/${sessionId}/activate`,
    aliceTok,
    {}
  );
  assert.equal(senderAct.status, 403);
  assert.equal(senderAct.json.error.code, 'not-session-receiver');

  // b) Bob tries to activate Carol via body spoofing
  const spoofAct = await h.callApi(
    'POST',
    `/v1/sessions/${sessionId}/activate`,
    bobTok,
    { receiverUid: 'uid-carol' }
  );
  assert.equal(spoofAct.status, 403);
  assert.equal(spoofAct.json.error.code, 'receiver-spoof-rejected');

  // c) Non-participant Eve tries to activate
  const eveAct = await h.callApi(
    'POST',
    `/v1/sessions/${sessionId}/activate`,
    eveTok,
    {}
  );
  assert.equal(eveAct.status, 403);

  // Valid receiver activation by Bob
  const bobAct = await h.callApi(
    'POST',
    `/v1/sessions/${sessionId}/activate`,
    bobTok,
    {}
  );
  assert.equal(bobAct.status, 200);
  assert.deepEqual(bobAct.json.session.activeReceiverUids, ['uid-bob']);

  // Valid receiver activation by Carol adds only Carol
  const carolAct = await h.callApi(
    'POST',
    `/v1/sessions/${sessionId}/activate`,
    carolTok,
    {}
  );
  assert.equal(carolAct.status, 200);
  assert.deepEqual(carolAct.json.session.activeReceiverUids, ['uid-bob', 'uid-carol']);

  // Unauthorized rhythm update (receiver Bob or stranger Eve)
  const bobRhythm = await h.callApi(
    'PATCH',
    `/v1/sessions/${sessionId}/rhythm`,
    bobTok,
    { rhythmId: 'rapid' }
  );
  assert.equal(bobRhythm.status, 403);
  const eveRhythm = await h.callApi(
    'PATCH',
    `/v1/sessions/${sessionId}/rhythm`,
    eveTok,
    { rhythmId: 'rapid' }
  );
  assert.equal(eveRhythm.status, 403);

  // Invalid rhythm value from valid sender rejected
  const invalidRhythm = await h.callApi(
    'PATCH',
    `/v1/sessions/${sessionId}/rhythm`,
    aliceTok,
    { rhythmId: 'buzz-max' }
  );
  assert.equal(invalidRhythm.status, 400);
  assert.equal(invalidRhythm.json.error.code, 'invalid-rhythm');

  // Valid rhythm update by sender
  const okRhythm = await h.callApi(
    'PATCH',
    `/v1/sessions/${sessionId}/rhythm`,
    aliceTok,
    { rhythmId: 'pulse', intensityId: 'rigid' }
  );
  assert.equal(okRhythm.status, 200);
  assert.equal(okRhythm.json.session.rhythmId, 'pulse');
  assert.equal(okRhythm.json.session.intensityId, 'rigid');

  // Unauthorized STOP by Eve rejected
  const eveStop = await h.callApi(
    'POST',
    `/v1/sessions/${sessionId}/stop`,
    eveTok,
    {}
  );
  assert.equal(eveStop.status, 403);

  // Valid STOP by receiver Bob
  const bobStop = await h.callApi(
    'POST',
    `/v1/sessions/${sessionId}/stop`,
    bobTok,
    { stoppedByRole: 'receiver' }
  );
  assert.equal(bobStop.status, 200);
  assert.equal(bobStop.json.alreadyEnded, false);
  assert.equal(bobStop.json.session.status, 'ended');

  // Repeated STOP by sender Alice succeeds idempotently
  const repeatStop = await h.callApi(
    'POST',
    `/v1/sessions/${sessionId}/stop`,
    aliceTok,
    { stoppedByRole: 'sender' }
  );
  assert.equal(repeatStop.status, 200);
  assert.equal(repeatStop.json.alreadyEnded, true);
  assert.equal(repeatStop.json.session.status, 'ended');

  // Stopped session cannot be restarted or updated
  const restartAct = await h.callApi(
    'POST',
    `/v1/sessions/${sessionId}/activate`,
    carolTok,
    {}
  );
  assert.equal(restartAct.status, 409);
  assert.equal(restartAct.json.error.code, 'session-ended');

  const endedRhythm = await h.callApi(
    'PATCH',
    `/v1/sessions/${sessionId}/rhythm`,
    aliceTok,
    { rhythmId: 'rapid' }
  );
  assert.equal(endedRhythm.status, 409);

  // 120-second timeout enforcement on a fresh session
  h.advanceMs(1000);
  const s2 = await h.callApi('POST', '/v1/sessions', bobTok, {
    receiverUids: ['uid-alice'],
    rhythmId: 'steady',
  });
  assert.equal(s2.status, 201);
  const s2Id = s2.json.session.sessionId;

  h.advanceMs(SESSION_SAFETY_TIMEOUT_MS + 1000);

  const expiredAct = await h.callApi(
    'POST',
    `/v1/sessions/${s2Id}/activate`,
    aliceTok,
    {}
  );
  assert.equal(expiredAct.status, 410);
  assert.equal(expiredAct.json.error.code, 'session-expired');

  const expiredRhythm = await h.callApi(
    'PATCH',
    `/v1/sessions/${s2Id}/rhythm`,
    bobTok,
    { rhythmId: 'rapid' }
  );
  assert.equal(expiredRhythm.status, 410);

  // Stopping an expired session transitions cleanly to ended (timeout) and cannot restart
  const expiredStop = await h.callApi(
    'POST',
    `/v1/sessions/${s2Id}/stop`,
    aliceTok,
    {}
  );
  assert.equal(expiredStop.status, 200);
  assert.equal(expiredStop.json.expired, true);
  assert.equal(expiredStop.json.session.status, 'ended');
  assert.equal(expiredStop.json.session.stoppedByRole, 'timeout');
});

test('Phase 2: Device token registration, multi-device ownership isolation, and cross-user access blocks', async () => {
  const h = await setupHarness();
  const aliceTok = await h.tok('uid-alice');
  const bobTok = await h.tok('uid-bob');
  const carolTok = await h.tok('uid-carol');

  // 1. Register multiple devices for Bob
  const bobPhone1 = await h.callApi('POST', '/v1/devices/register', bobTok, {
    deviceId: 'bob_pixel_8',
    fcmToken: 'fcm_token_bob_device_one_abcdef123456',
    platform: 'android',
  });
  assert.equal(bobPhone1.status, 200);
  assert.equal(bobPhone1.json.device.registered, true);
  // Raw FCM token must never be echoed back
  assert.equal(JSON.stringify(bobPhone1.json).includes('fcm_token_bob'), false);

  const bobPhone2 = await h.callApi('POST', '/v1/devices/register', bobTok, {
    deviceId: 'bob_tablet_2',
    fcmToken: 'fcm_token_bob_device_two_uvwxyz789012',
    platform: 'android',
  });
  assert.equal(bobPhone2.status, 200);

  const bobList = await h.callApi('GET', '/v1/devices', bobTok);
  assert.equal(bobList.status, 200);
  assert.equal(bobList.json.devices.length, 2);
  assert.equal(JSON.stringify(bobList.json).includes('fcm_token_bob'), false);

  // 2. Alice attempts UID spoofing when registering
  const spoofReg = await h.callApi('POST', '/v1/devices/register', aliceTok, {
    uid: 'uid-bob',
    deviceId: 'bob_pixel_8',
    fcmToken: 'fcm_token_alice_attempt_1234567890',
  });
  assert.equal(spoofReg.status, 403);
  assert.equal(spoofReg.json.error.code, 'uid-mismatch');

  // 3. Alice attempts to claim/overwrite Bob's FCM token under Alice's own UID
  const hijackToken = await h.callApi('POST', '/v1/devices/register', aliceTok, {
    deviceId: 'alice_phone_1',
    fcmToken: 'fcm_token_bob_device_one_abcdef123456',
  });
  assert.equal(hijackToken.status, 403);
  assert.equal(hijackToken.json.error.code, 'token-ownership-conflict');

  // 4. Cross-user device access attempts fail
  const crossQuery = await h.callApi('GET', '/v1/devices?uid=uid-bob', aliceTok);
  assert.equal(crossQuery.status, 403);
  assert.equal(crossQuery.json.error.code, 'forbidden-device-access');

  const crossPath = await h.callApi('GET', '/v1/users/uid-bob/devices', aliceTok);
  assert.equal(crossPath.status, 403);
  assert.equal(crossPath.json.error.code, 'forbidden-cross-user-access');

  const crossPrefs = await h.callApi('GET', '/v1/users/uid-bob/preferences', aliceTok);
  assert.equal(crossPrefs.status, 403);
  assert.equal(crossPrefs.json.error.code, 'forbidden-cross-user-access');

  const crossDelete = await h.callApi(
    'DELETE',
    '/v1/devices/bob_pixel_8?uid=uid-bob',
    aliceTok
  );
  assert.equal(crossDelete.status, 403);

  // 5. Bob deletes bob_pixel_8 cleanly on logout, freeing the token claim
  const bobDel = await h.callApi('DELETE', '/v1/devices/bob_pixel_8', bobTok);
  assert.equal(bobDel.status, 200);
  assert.equal(bobDel.json.removed, true);

  const bobListAfter = await h.callApi('GET', '/v1/devices', bobTok);
  assert.equal(bobListAfter.json.devices.length, 1);

  // Now phone changes accounts on the same device: Alice can register after Bob released it
  const aliceRegAfter = await h.callApi('POST', '/v1/devices/register', aliceTok, {
    deviceId: 'alice_phone_1',
    fcmToken: 'fcm_token_bob_device_one_abcdef123456',
  });
  assert.equal(aliceRegAfter.status, 200);
});

test('Phase 2 Security Audit: Concurrent STOP vs rhythm update & receiver activation races cannot revive session', async () => {
  const h = await setupHarness();
  h.mockNet.seedDoc('users/uid-alice', { uid: 'uid-alice', displayName: 'Alice' });
  h.mockNet.addFriendship('uid-alice', 'uid-bob');

  const aliceTok = await h.tok('uid-alice');
  const bobTok = await h.tok('uid-bob');

  // Case 1: Concurrent STOP vs rhythm update: STOP always leaves session ended cleanly
  const s1 = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob'],
    rhythmId: 'steady',
  });
  const s1Id = s1.json.session.sessionId;

  const [rhythmRace, stopRetryWin] = await Promise.all([
    h.callApi('PATCH', `/v1/sessions/${s1Id}/rhythm`, aliceTok, {
      rhythmId: 'rapid',
    }),
    h.callApi('POST', `/v1/sessions/${s1Id}/stop`, bobTok, {
      stoppedByRole: 'receiver',
    }),
  ]);
  assert.ok([200, 409].includes(rhythmRace.status));
  assert.equal(stopRetryWin.status, 200);
  assert.equal(stopRetryWin.json.session.status, 'ended');
  assert.equal(h.mockNet.dbDocs.get(`touchSessions/${s1Id}`).data.status, 'ended');

  // Case 2: STOP runs before Activate (Promise.all with Stop first): Activate gets 409 conflict/ended and never revives session
  const s2 = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob'],
    rhythmId: 'steady',
  });
  const s2Id = s2.json.session.sessionId;

  const [stopFirst, lateActivate] = await Promise.all([
    h.callApi('POST', `/v1/sessions/${s2Id}/stop`, aliceTok, {
      stoppedByRole: 'sender',
    }),
    h.callApi('POST', `/v1/sessions/${s2Id}/activate`, bobTok, {}),
  ]);
  assert.equal(stopFirst.status, 200);
  assert.ok([200, 409].includes(lateActivate.status));
  assert.equal(h.mockNet.dbDocs.get(`touchSessions/${s2Id}`).data.status, 'ended');
  assert.equal(h.mockNet.dbDocs.has('activeSessionLocks/uid-alice'), false);
});

test('Phase 2 Security Audit: Strict 120s expiry cannot be extended by rhythm updates & path traversal is blocked', async () => {
  const h = await setupHarness();
  h.mockNet.seedDoc('users/uid-alice', { uid: 'uid-alice', displayName: 'Alice' });
  h.mockNet.addFriendship('uid-alice', 'uid-bob');
  const aliceTok = await h.tok('uid-alice');
  const bobTok = await h.tok('uid-bob');
  const carolTok = await h.tok('uid-carol');

  // URL-encoded slash / path traversal rejected immediately
  const traversalRes = await h.callApi(
    'POST',
    '/v1/sessions/sess%2F..%2Fusers%2Fuid-bob/stop',
    aliceTok,
    {}
  );
  assert.equal(traversalRes.status, 400);
  assert.equal(traversalRes.json.error.code, 'invalid-session-id');

  // Create session at T=0; update rhythm at T=110s; at T=121s session MUST be expired from createdAt!
  const created = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob'],
    rhythmId: 'steady',
  });
  const sId = created.json.session.sessionId;

  h.advanceMs(110_000);
  const midRhythm = await h.callApi('PATCH', `/v1/sessions/${sId}/rhythm`, aliceTok, {
    rhythmId: 'pulse',
  });
  assert.equal(midRhythm.status, 200);

  // Advance +11s -> 121s since createdAt (even though only 11s since updatedAt!)
  h.advanceMs(11_000);
  const expiredActivate = await h.callApi(
    'POST',
    `/v1/sessions/${sId}/activate`,
    bobTok,
    {}
  );
  assert.equal(expiredActivate.status, 410);
  assert.equal(expiredActivate.json.error.code, 'session-expired');

  const expiredRhythm = await h.callApi(
    'PATCH',
    `/v1/sessions/${sId}/rhythm`,
    aliceTok,
    { rhythmId: 'rapid' }
  );
  assert.equal(expiredRhythm.status, 410);
});

test('Phase 2 Security Audit: Concurrent cross-user token registration, rotation claim cleanup, selected privacy bypass, & revocation window', async () => {
  const h = await setupHarness();
  const aliceTok = await h.tok('uid-alice');
  const bobTok = await h.tok('uid-bob');
  const carolTok = await h.tok('uid-carol');

  // 1. Concurrent token registration for the same FCM token by two accounts:
  // Exactly one succeeds (200) and the loser fails (409/403) without leaving dangling device or claim docs.
  const sharedToken = 'fcm_concurrent_race_token_9876543210';
  const [resA, resB] = await Promise.all([
    h.callApi('POST', '/v1/devices/register', aliceTok, {
      deviceId: 'alice_dev1',
      fcmToken: sharedToken,
    }),
    h.callApi('POST', '/v1/devices/register', bobTok, {
      deviceId: 'bob_dev1',
      fcmToken: sharedToken,
    }),
  ]);
  const statuses = [resA.status, resB.status].sort();
  assert.equal(statuses[0], 200);
  assert.ok([403, 409].includes(statuses[1]));

  const winnerUid = resA.status === 200 ? 'uid-alice' : 'uid-bob';
  const loserUid = winnerUid === 'uid-alice' ? 'uid-bob' : 'uid-alice';
  const winnerDeviceId = winnerUid === 'uid-alice' ? 'alice_dev1' : 'bob_dev1';
  const loserDeviceId = loserUid === 'uid-alice' ? 'alice_dev1' : 'bob_dev1';

  assert.equal(h.mockNet.dbDocs.has(`users/${loserUid}/devices/${loserDeviceId}`), false);
  assert.equal(h.mockNet.dbDocs.has(`users/${winnerUid}/devices/${winnerDeviceId}`), true);

  // 2. Winner rotates token -> old claim is deleted atomically so loser account or new device can claim old token only when released
  const newToken = 'fcm_rotated_new_token_abcdef1234567890';
  const winnerTok = winnerUid === 'uid-alice' ? aliceTok : bobTok;
  const rotRes = await h.callApi('POST', '/v1/devices/register', winnerTok, {
    deviceId: winnerDeviceId,
    fcmToken: newToken,
  });
  assert.equal(rotRes.status, 200);

  // Old claim is removed, leaving exactly 1 claim (for newToken)
  let remainingClaims = 0;
  for (const k of h.mockNet.dbDocs.keys()) {
    if (k.startsWith('fcmTokenClaims/')) remainingClaims += 1;
  }
  assert.equal(remainingClaims, 1);

  // 3. Direct-API privacy bypass attempt: Carol tries claiming privacyMode:'all' in body while Bob only allows Alice
  h.mockNet.seedDoc('users/uid-carol', { uid: 'uid-carol', displayName: 'Carol' });
  h.mockNet.addFriendship('uid-carol', 'uid-bob');
  h.mockNet.seedDoc('userPreferences/uid-bob', {
    uid: 'uid-bob',
    incomingPermissionMode: 'selected',
    allowedSenderUids: ['uid-alice'],
  });
  const bypassRes = await h.callApi('POST', '/v1/sessions', carolTok, {
    receiverUids: ['uid-bob'],
    privacyMode: 'all',
    incomingPermissionMode: 'all',
    allowedSenderUids: ['uid-carol'],
  });
  assert.equal(bypassRes.status, 403);
  assert.equal(bypassRes.json.error.code, 'recipient-not-permitting');

  // 4. Disabled/deleted account stateless JWT limitation check:
  // A previously signed unexpired token passes stateless JWT validation until exp (up to 1h),
  // whereas once expired (or after device unregister) it is rejected.
  const unexpiredDeletedAccountJwt = await h.tok('uid-deleted-user');
  const statelessCheck = await h.callApi('GET', '/v1/auth/me', unexpiredDeletedAccountJwt);
  assert.equal(statelessCheck.status, 200);
});

test('Phase 2 Task 2: Atomic per-sender active-session lock prevents concurrent double-create, recovers stale/ended/expired locks, and leaves zero orphaned locks on error', async () => {
  const h = await setupHarness();
  h.mockNet.seedDoc('users/uid-alice', { uid: 'uid-alice', displayName: 'Alice' });
  h.mockNet.addFriendship('uid-alice', 'uid-bob');
  h.mockNet.addFriendship('uid-alice', 'uid-carol');

  const aliceTok = await h.tok('uid-alice');
  const bobTok = await h.tok('uid-bob');
  const carolTok = await h.tok('uid-carol');

  // 1. Two simultaneous session creation requests from same sender -> strictly 1 succeeds (201), 1 conflicts (409)
  const [race1, race2] = await Promise.all([
    h.callApi('POST', '/v1/sessions', aliceTok, {
      receiverUids: ['uid-bob'],
      rhythmId: 'steady',
    }),
    h.callApi('POST', '/v1/sessions', aliceTok, {
      receiverUids: ['uid-carol'],
      rhythmId: 'pulse',
    }),
  ]);
  const raceStatuses = [race1.status, race2.status].sort((a, b) => a - b);
  assert.deepEqual(raceStatuses, [201, 409]);

  const winner = race1.status === 201 ? race1 : race2;
  const loser = race1.status === 201 ? race2 : race1;
  assert.equal(loser.json.error.code, 'active-session-conflict');

  // Lock exists and points strictly to winning session
  const activeLock = h.mockNet.dbDocs.get('activeSessionLocks/uid-alice');
  assert.equal(activeLock?.data?.sessionId, winner.json.session.sessionId);

  let sessionDocCount = 0;
  for (const k of h.mockNet.dbDocs.keys()) {
    if (k.startsWith('touchSessions/')) sessionDocCount += 1;
  }
  assert.equal(sessionDocCount, 1);

  // 2. Second request while first session is active fails cleanly with 409
  const secondWhileActive = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob'],
    rhythmId: 'rapid',
  });
  assert.equal(secondWhileActive.status, 409);
  assert.equal(secondWhileActive.json.error.code, 'active-session-conflict');

  // 3. Stop active session -> lock is cleaned up atomically -> new session succeeds immediately
  const winnerReceiverTok =
    winner.json.session.receiverUids[0] === 'uid-bob' ? bobTok : carolTok;
  const stopRes = await h.callApi(
    'POST',
    `/v1/sessions/${winner.json.session.sessionId}/stop`,
    winnerReceiverTok,
    {}
  );
  assert.equal(stopRes.status, 200);
  assert.equal(h.mockNet.dbDocs.has('activeSessionLocks/uid-alice'), false);

  h.advanceMs(1000);
  const afterEnd = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-carol'],
    rhythmId: 'double-beat',
  });
  assert.equal(afterEnd.status, 201);
  const secondSessionId = afterEnd.json.session.sessionId;
  assert.equal(
    h.mockNet.dbDocs.get('activeSessionLocks/uid-alice')?.data?.sessionId,
    secondSessionId
  );

  // 4. Timeout expiry (> 120s) without explicit STOP allows starting a new session & closes the expired one
  h.advanceMs(SESSION_SAFETY_TIMEOUT_MS + 2000);
  const afterTimeout = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob'],
    rhythmId: 'steady',
  });
  assert.equal(afterTimeout.status, 201);
  const thirdSessionId = afterTimeout.json.session.sessionId;
  assert.notEqual(thirdSessionId, secondSessionId);
  assert.equal(
    h.mockNet.dbDocs.get(`touchSessions/${secondSessionId}`)?.data?.status,
    'ended'
  );
  assert.equal(
    h.mockNet.dbDocs.get(`touchSessions/${secondSessionId}`)?.data?.stoppedByRole,
    'timeout'
  );
  assert.equal(
    h.mockNet.dbDocs.get('activeSessionLocks/uid-alice')?.data?.sessionId,
    thirdSessionId
  );

  // Old STOP (or repeated stop) on reclaimed/expired secondSessionId MUST NOT delete thirdSessionId's active lock,
  // and expired/ended secondSessionId CANNOT be revived!
  const oldSessionStop = await h.callApi(
    'POST',
    `/v1/sessions/${secondSessionId}/stop`,
    aliceTok,
    {}
  );
  assert.equal(oldSessionStop.status, 200);
  assert.equal(oldSessionStop.json.alreadyEnded, true);
  assert.equal(
    h.mockNet.dbDocs.get('activeSessionLocks/uid-alice')?.data?.sessionId,
    thirdSessionId
  );
  const reviveOld = await h.callApi(
    'POST',
    `/v1/sessions/${secondSessionId}/activate`,
    carolTok,
    {}
  );
  assert.equal(reviveOld.status, 409);
  assert.equal(reviveOld.json.error.code, 'session-ended');

  // Lock documents record trusted server timestamps (REQUEST_TIME -> ISO strings)
  assert.equal(
    typeof h.mockNet.dbDocs.get('activeSessionLocks/uid-alice')?.data?.createdAt,
    'string'
  );
  assert.equal(
    typeof h.mockNet.dbDocs.get('activeSessionLocks/uid-alice')?.data?.updatedAt,
    'string'
  );

  // Stop 3rd session cleanly to free lock
  await h.callApi('POST', `/v1/sessions/${thirdSessionId}/stop`, aliceTok, {});
  assert.equal(h.mockNet.dbDocs.has('activeSessionLocks/uid-alice'), false);

  // 5. Failure during session creation (non-friend or invalid rhythm) does NOT leave an orphaned lock
  const failedNonFriend = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-stranger'],
    rhythmId: 'steady',
  });
  assert.equal(failedNonFriend.status, 403);
  assert.equal(h.mockNet.dbDocs.has('activeSessionLocks/uid-alice'), false);

  const failedBadRhythm = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob'],
    rhythmId: 'invalid-pattern',
  });
  assert.equal(failedBadRhythm.status, 400);
  assert.equal(h.mockNet.dbDocs.has('activeSessionLocks/uid-alice'), false);

  // 6. Stale lock recovery:
  // a) Lock pointing to missing/deleted session doc is reclaimed cleanly
  h.mockNet.seedDoc('activeSessionLocks/uid-alice', {
    senderUid: 'uid-alice',
    sessionId: 'sess_orphaned_missing',
    status: 'active',
  });
  const recoveredMissing = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob'],
    rhythmId: 'pulse',
  });
  assert.equal(recoveredMissing.status, 201);
  assert.equal(
    h.mockNet.dbDocs.get('activeSessionLocks/uid-alice')?.data?.sessionId,
    recoveredMissing.json.session.sessionId
  );

  // b) Lock pointing to an already-ended session (e.g. direct DB close or failed delete earlier) is reclaimed cleanly
  const fourthId = recoveredMissing.json.session.sessionId;
  const fourthDoc = h.mockNet.dbDocs.get(`touchSessions/${fourthId}`).data;
  h.mockNet.seedDoc(`touchSessions/${fourthId}`, {
    ...fourthDoc,
    status: 'ended',
    stoppedByUid: 'uid-alice',
    stoppedByRole: 'sender',
  });
  h.advanceMs(1000);
  const recoveredEnded = await h.callApi('POST', '/v1/sessions', aliceTok, {
    receiverUids: ['uid-bob'],
    rhythmId: 'rapid',
  });
  assert.equal(recoveredEnded.status, 201);
  assert.equal(
    h.mockNet.dbDocs.get('activeSessionLocks/uid-alice')?.data?.sessionId,
    recoveredEnded.json.session.sessionId
  );
});
