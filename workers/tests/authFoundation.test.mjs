import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerHandler } from '../src/index.js';
import { clearJwksCache } from '../src/auth/firebaseIdToken.js';
import {
  clearGoogleAccessTokenCache,
  getGoogleAccessToken,
  isServiceAccountConfigured,
  parseServiceAccountConfig,
} from '../src/auth/googleOAuth.js';
import { bytesToBase64Url, utf8ToBase64Url } from '../src/utils/encoding.js';

const PROJECT_ID = 'jode-1806';
const BASE_NOW_MS = 1_765_880_000_000;
const BASE_NOW_SEC = Math.floor(BASE_NOW_MS / 1000);
const textEncoder = new TextEncoder();

async function generateTestRsaKeyPair(kid = 'test-key-1') {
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
  return {
    kid,
    privateKey: keyPair.privateKey,
    publicKey: keyPair.publicKey,
    publicJwk: {
      ...publicJwk,
      kid,
      alg: 'RS256',
      use: 'sig',
    },
  };
}

async function generateServiceAccountPemJson(projectId = PROJECT_ID) {
  const keyPair = await generateTestRsaKeyPair('sa-key');
  const pkcs8Buffer = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
  const bytes = new Uint8Array(pkcs8Buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 = btoa(binary);
  const lines = base64.match(/.{1,64}/g)?.join('\n') || base64;
  const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;

  return {
    publicKey: keyPair.publicKey,
    json: JSON.stringify({
      type: 'service_account',
      project_id: projectId,
      private_key_id: 'sa-key-id',
      private_key: privateKeyPem,
      client_email: `firebase-adminsdk-test@${projectId}.iam.gserviceaccount.com`,
      token_uri: 'https://oauth2.googleapis.com/token',
    }),
  };
}

async function signJwt(header, payload, privateKey) {
  const h = utf8ToBase64Url(JSON.stringify(header));
  const p = utf8ToBase64Url(JSON.stringify(payload));
  const unsigned = `${h}.${p}`;
  const sig = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    privateKey,
    textEncoder.encode(unsigned)
  );
  return `${unsigned}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

function buildMockJwksFetch(getKeysFn) {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    const keys = await getKeysFn(calls);
    return new Response(JSON.stringify({ keys }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=3600',
      },
    });
  };
  fetchImpl.getCallCount = () => calls;
  return fetchImpl;
}

function createValidClaims(overrides = {}) {
  return {
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    auth_time: BASE_NOW_SEC - 120,
    sub: 'uid-alice-123',
    iat: BASE_NOW_SEC - 60,
    exp: BASE_NOW_SEC + 3600,
    email: 'alice@example.com',
    email_verified: true,
    firebase: {
      sign_in_provider: 'password',
    },
    ...overrides,
  };
}

test('Valid Firebase ID token is accepted and /health hides all secrets', async () => {
  clearJwksCache();
  const key = await generateTestRsaKeyPair('kid-valid-1');
  const sa = await generateServiceAccountPemJson(PROJECT_ID);
  const fetchImpl = buildMockJwksFetch(() => [key.publicJwk]);
  const worker = createWorkerHandler({
    fetchImpl,
    nowMs: () => BASE_NOW_MS,
  });

  const env = {
    FIREBASE_PROJECT_ID: PROJECT_ID,
    ENVIRONMENT: 'test',
    FIREBASE_SERVICE_ACCOUNT_JSON: sa.json,
  };

  // /health reports readiness without leaking service account contents
  const healthRes = await worker.fetch(
    new Request('https://jode-api.example/health'),
    env
  );
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('Cache-Control'), 'no-store');
  const healthBodyText = await healthRes.text();
  const healthBody = JSON.parse(healthBodyText);
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.firebaseProjectId, PROJECT_ID);
  assert.equal(healthBody.fcmCredentialsConfigured, true);
  assert.equal(healthBodyText.includes('PRIVATE KEY'), false);
  assert.equal(healthBodyText.includes('firebase-adminsdk-test'), false);

  const token = await signJwt(
    { alg: 'RS256', typ: 'JWT', kid: key.kid },
    createValidClaims(),
    key.privateKey
  );

  const meRes = await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    }),
    env
  );
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.ok, true);
  assert.equal(meBody.authenticatedUid, 'uid-alice-123');
  assert.equal(meBody.emailVerified, true);
  assert.equal(meBody.signInProvider, 'password');
});

test('Missing or malformed Authorization header is rejected with 401', async () => {
  clearJwksCache();
  const key = await generateTestRsaKeyPair('kid-auth-missing');
  const fetchImpl = buildMockJwksFetch(() => [key.publicJwk]);
  const worker = createWorkerHandler({ fetchImpl, nowMs: () => BASE_NOW_MS });
  const env = { FIREBASE_PROJECT_ID: PROJECT_ID };

  for (const authHeader of [null, '', 'Basic abc123', 'Bearer   ']) {
    const headers = authHeader === null ? {} : { Authorization: authHeader };
    const res = await worker.fetch(
      new Request('https://jode-api.example/v1/auth/me', { headers }),
      env
    );
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'missing-authorization');
  }
});

test('Invalid tokens (bad signature, tampered payload, alg=none, unknown kid, malformed) are rejected', async () => {
  clearJwksCache();
  const validKey = await generateTestRsaKeyPair('kid-good');
  const attackerKey = await generateTestRsaKeyPair('kid-good');
  const fetchImpl = buildMockJwksFetch(() => [validKey.publicJwk]);
  const worker = createWorkerHandler({ fetchImpl, nowMs: () => BASE_NOW_MS });
  const env = { FIREBASE_PROJECT_ID: PROJECT_ID };

  // 1. Signed with attacker private key claiming valid kid
  const forgedSigToken = await signJwt(
    { alg: 'RS256', typ: 'JWT', kid: 'kid-good' },
    createValidClaims(),
    attackerKey.privateKey
  );
  const forgedRes = await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: `Bearer ${forgedSigToken}` },
    }),
    env
  );
  assert.equal(forgedRes.status, 401);
  assert.equal((await forgedRes.json()).error.code, 'invalid-signature');

  // 2. Payload tampered after signing
  const realToken = await signJwt(
    { alg: 'RS256', typ: 'JWT', kid: 'kid-good' },
    createValidClaims({ sub: 'uid-real' }),
    validKey.privateKey
  );
  const parts = realToken.split('.');
  const tamperedToken = `${parts[0]}.${utf8ToBase64Url(JSON.stringify(createValidClaims({ sub: 'uid-admin' })))}.${parts[2]}`;
  const tamperedRes = await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: `Bearer ${tamperedToken}` },
    }),
    env
  );
  assert.equal(tamperedRes.status, 401);
  assert.equal((await tamperedRes.json()).error.code, 'invalid-signature');

  // 3. alg: none & HS256 rejected before signature verification
  const algNoneToken = `${utf8ToBase64Url(JSON.stringify({ alg: 'none', kid: 'kid-good' }))}.${utf8ToBase64Url(JSON.stringify(createValidClaims()))}.sig`;
  const algNoneRes = await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: `Bearer ${algNoneToken}` },
    }),
    env
  );
  assert.equal(algNoneRes.status, 401);
  assert.equal((await algNoneRes.json()).error.code, 'invalid-alg');

  // 4. Unknown key ID
  const unknownKidToken = await signJwt(
    { alg: 'RS256', typ: 'JWT', kid: 'kid-does-not-exist' },
    createValidClaims(),
    validKey.privateKey
  );
  const unknownKidRes = await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: `Bearer ${unknownKidToken}` },
    }),
    env
  );
  assert.equal(unknownKidRes.status, 401);
  assert.equal((await unknownKidRes.json()).error.code, 'unknown-kid');

  // 5. Malformed non-JWT string
  const malformedRes = await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: 'Bearer not-a-jwt' },
    }),
    env
  );
  assert.equal(malformedRes.status, 401);
  assert.equal((await malformedRes.json()).error.code, 'malformed-token');
});

test('Expired Firebase ID token is rejected', async () => {
  clearJwksCache();
  const key = await generateTestRsaKeyPair('kid-exp');
  const fetchImpl = buildMockJwksFetch(() => [key.publicJwk]);
  const worker = createWorkerHandler({ fetchImpl, nowMs: () => BASE_NOW_MS });
  const env = { FIREBASE_PROJECT_ID: PROJECT_ID };

  const expiredToken = await signJwt(
    { alg: 'RS256', typ: 'JWT', kid: key.kid },
    createValidClaims({
      iat: BASE_NOW_SEC - 7200,
      exp: BASE_NOW_SEC - 1,
    }),
    key.privateKey
  );

  const res = await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: `Bearer ${expiredToken}` },
    }),
    env
  );
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, 'token-expired');

  const futureIatToken = await signJwt(
    { alg: 'RS256', typ: 'JWT', kid: key.kid },
    createValidClaims({
      iat: BASE_NOW_SEC + 600,
      exp: BASE_NOW_SEC + 3600,
    }),
    key.privateKey
  );
  const futureRes = await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: `Bearer ${futureIatToken}` },
    }),
    env
  );
  assert.equal(futureRes.status, 401);
  assert.equal((await futureRes.json()).error.code, 'future-iat');
});

test('Wrong Firebase project audience or issuer is rejected', async () => {
  clearJwksCache();
  const key = await generateTestRsaKeyPair('kid-aud');
  const fetchImpl = buildMockJwksFetch(() => [key.publicJwk]);
  const worker = createWorkerHandler({ fetchImpl, nowMs: () => BASE_NOW_MS });
  const env = { FIREBASE_PROJECT_ID: PROJECT_ID };

  const wrongAudToken = await signJwt(
    { alg: 'RS256', typ: 'JWT', kid: key.kid },
    createValidClaims({
      aud: 'other-firebase-project',
      iss: 'https://securetoken.google.com/other-firebase-project',
    }),
    key.privateKey
  );

  const wrongAudRes = await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: `Bearer ${wrongAudToken}` },
    }),
    env
  );
  assert.equal(wrongAudRes.status, 401);
  assert.equal((await wrongAudRes.json()).error.code, 'invalid-audience');

  const wrongIssToken = await signJwt(
    { alg: 'RS256', typ: 'JWT', kid: key.kid },
    createValidClaims({
      aud: PROJECT_ID,
      iss: 'https://securetoken.google.com/other-firebase-project',
    }),
    key.privateKey
  );

  const wrongIssRes = await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: `Bearer ${wrongIssToken}` },
    }),
    env
  );
  assert.equal(wrongIssRes.status, 401);
  assert.equal((await wrongIssRes.json()).error.code, 'invalid-issuer');
});

test('Request body cannot override authenticated UID', async () => {
  clearJwksCache();
  const key = await generateTestRsaKeyPair('kid-uid');
  const fetchImpl = buildMockJwksFetch(() => [key.publicJwk]);
  const worker = createWorkerHandler({ fetchImpl, nowMs: () => BASE_NOW_MS });
  const env = { FIREBASE_PROJECT_ID: PROJECT_ID };

  const token = await signJwt(
    { alg: 'RS256', typ: 'JWT', kid: key.kid },
    createValidClaims({ sub: 'uid-real-sender' }),
    key.privateKey
  );

  const res = await worker.fetch(
    new Request('https://jode-api.example/v1/auth/verify', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        uid: 'uid-victim',
        userId: 'uid-victim',
        senderUid: 'uid-victim',
      }),
    }),
    env
  );

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.authenticatedUid, 'uid-real-sender');
  assert.notEqual(body.authenticatedUid, 'uid-victim');
  assert.equal(body.ignoredClientClaimedUid, true);
});

test('JWK caching minimizes subrequests and supports key rotation', async () => {
  clearJwksCache();
  const key1 = await generateTestRsaKeyPair('kid-rot-1');
  const key2 = await generateTestRsaKeyPair('kid-rot-2');

  let activeKeys = [key1.publicJwk];
  const fetchImpl = buildMockJwksFetch(() => activeKeys);
  let now = BASE_NOW_MS;
  const worker = createWorkerHandler({ fetchImpl, nowMs: () => now });
  const env = { FIREBASE_PROJECT_ID: PROJECT_ID };

  const token1 = await signJwt(
    { alg: 'RS256', typ: 'JWT', kid: key1.kid },
    createValidClaims({ sub: 'uid-1' }),
    key1.privateKey
  );

  // Call 1 + Call 2 reuse cached JWKs (fetch count stays 1)
  await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: `Bearer ${token1}` },
    }),
    env
  );
  now += 5000;
  await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: `Bearer ${token1}` },
    }),
    env
  );
  assert.equal(fetchImpl.getCallCount(), 1);

  // Rotate key on Google side; Worker refreshes cache automatically on cache miss
  activeKeys = [key2.publicJwk];
  const token2 = await signJwt(
    { alg: 'RS256', typ: 'JWT', kid: key2.kid },
    createValidClaims({ sub: 'uid-2' }),
    key2.privateKey
  );
  const rotatedRes = await worker.fetch(
    new Request('https://jode-api.example/v1/auth/me', {
      headers: { Authorization: `Bearer ${token2}` },
    }),
    env
  );
  assert.equal(rotatedRes.status, 200);
  assert.equal((await rotatedRes.json()).authenticatedUid, 'uid-2');
  assert.equal(fetchImpl.getCallCount(), 2);
});

test('Service-account OAuth token minting signs RS256 assertions, caches tokens, and redacts secrets on error', async () => {
  clearGoogleAccessTokenCache();
  const sa = await generateServiceAccountPemJson(PROJECT_ID);

  // Malformed secret errors never leak key text
  assert.throws(
    () =>
      parseServiceAccountConfig(
        { FIREBASE_SERVICE_ACCOUNT_JSON: 'not-json-PRIVATE-SECRET' },
        PROJECT_ID
      ),
    (err) => {
      assert.equal(err.code, 'invalid-service-account-json');
      assert.equal(err.message.includes('PRIVATE-SECRET'), false);
      return true;
    }
  );
  assert.equal(
    isServiceAccountConfigured({ FIREBASE_SERVICE_ACCOUNT_JSON: sa.json }, 'wrong-proj'),
    false
  );

  let oauthCalls = 0;
  let capturedAssertion = null;
  const mockFetch = async (url, init) => {
    oauthCalls += 1;
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    const params = new URLSearchParams(init.body);
    capturedAssertion = params.get('assertion');
    return new Response(
      JSON.stringify({ access_token: 'ya29.mock-fcm-token', expires_in: 3600 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const env = {
    FIREBASE_PROJECT_ID: PROJECT_ID,
    FIREBASE_SERVICE_ACCOUNT_JSON: sa.json,
  };

  const t1 = await getGoogleAccessToken(env, {
    fetchImpl: mockFetch,
    nowMs: BASE_NOW_MS,
  });
  const t2 = await getGoogleAccessToken(env, {
    fetchImpl: mockFetch,
    nowMs: BASE_NOW_MS + 60_000,
  });

  assert.equal(t1, 'ya29.mock-fcm-token');
  assert.equal(t2, 'ya29.mock-fcm-token');
  assert.equal(oauthCalls, 1);

  // Verify the minted JWT assertion signature using the public RSA key
  const [h, p, s] = capturedAssertion.split('.');
  const sigBin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const sigBytes = Uint8Array.from(sigBin, (c) => c.charCodeAt(0));
  const okSig = await crypto.subtle.verify(
    { name: 'RSASSA-PKCS1-v1_5' },
    sa.publicKey,
    sigBytes,
    textEncoder.encode(`${h}.${p}`)
  );
  assert.equal(okSig, true);
});
