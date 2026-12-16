import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';

const PROJECT_ID = 'jode-1806';
const RULES_PATH = path.resolve('proposed-firestore-phase2.rules');

function parseEmulatorHost() {
  const raw = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
  const lastColon = raw.lastIndexOf(':');
  return {
    host: raw.slice(0, lastColon),
    port: Number(raw.slice(lastColon + 1)) || 8080,
  };
}

let testEnv;

test.before(async () => {
  const { host, port } = parseEmulatorHost();
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync(RULES_PATH, 'utf8'),
      host,
      port,
    },
  });
});

test.after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

test.beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const adminDb = ctx.firestore();
    const now = serverTimestamp();

    await setDoc(doc(adminDb, 'users', 'uid-alice'), {
      uid: 'uid-alice',
      displayName: 'Alice',
      joDeId: 'alice_01',
      joDeIdCreatedAt: now,
      joDeIdChange1At: null,
      joDeIdChange2At: null,
      updatedAt: now,
    });
    await setDoc(doc(adminDb, 'users', 'uid-bob'), {
      uid: 'uid-bob',
      displayName: 'Bob',
      joDeId: 'bob_01',
      joDeIdCreatedAt: now,
      joDeIdChange1At: null,
      joDeIdChange2At: null,
      updatedAt: now,
    });
    await setDoc(doc(adminDb, 'joDeIds', 'alice_01'), {
      uid: 'uid-alice',
      joDeId: 'alice_01',
      displayName: 'Alice',
      updatedAt: now,
    });
    await setDoc(doc(adminDb, 'joDeIds', 'bob_01'), {
      uid: 'uid-bob',
      joDeId: 'bob_01',
      displayName: 'Bob',
      updatedAt: now,
    });
    await setDoc(doc(adminDb, 'users', 'uid-alice', 'devices', 'dev_a1'), {
      deviceId: 'dev_a1',
      uid: 'uid-alice',
      fcmToken: 'secret_fcm_token_alice_001',
      tokenHash: 'hash_alice_001',
      platform: 'android',
      updatedAt: now,
    });
    await setDoc(doc(adminDb, 'fcmTokenClaims', 'hash_alice_001'), {
      tokenHash: 'hash_alice_001',
      uid: 'uid-alice',
      deviceId: 'dev_a1',
      updatedAt: now,
    });
    await setDoc(doc(adminDb, 'activeSessionLocks', 'uid-alice'), {
      senderUid: 'uid-alice',
      sessionId: 'sess_ab_1',
      status: 'active',
      expiresAtMs: Date.now() + 120000,
      updatedAt: now,
    });
    await setDoc(doc(adminDb, 'userPreferences', 'uid-alice'), {
      uid: 'uid-alice',
      incomingPermissionMode: 'selected',
      allowedSenderUids: ['uid-bob'],
      notificationSoundEnabled: true,
      notificationPreviewEnabled: true,
      vibrationEnabled: true,
      lockScreenVisibility: 'private',
      customNotificationMessage: 'You received a touch!',
      updatedAt: now,
    });
    await setDoc(doc(adminDb, 'friendships', 'uid-alice_uid-bob'), {
      friendshipId: 'uid-alice_uid-bob',
      userIds: ['uid-alice', 'uid-bob'],
      user1Uid: 'uid-alice',
      user1JoDeId: 'alice_01',
      user1DisplayName: 'Alice',
      user2Uid: 'uid-bob',
      user2JoDeId: 'bob_01',
      user2DisplayName: 'Bob',
      initiatedBy: 'uid-alice',
      status: 'accepted',
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(adminDb, 'touchSessions', 'sess_ab_1'), {
      sessionId: 'sess_ab_1',
      senderUid: 'uid-alice',
      senderDisplayName: 'Alice',
      senderIdentityVisible: true,
      customMessage: 'Hello',
      receiverUids: ['uid-bob'],
      participantIds: ['uid-alice', 'uid-bob'],
      activeReceiverUids: [],
      rhythmId: 'steady',
      intensityId: 'medium',
      mode: 'continuous',
      status: 'waiting',
      stoppedByUid: null,
      stoppedByRole: null,
      createdAt: now,
      updatedAt: now,
    });
  });
});

test('Unauthenticated users cannot read or write any protected collection', async () => {
  const anonDb = testEnv.unauthenticatedContext().firestore();

  await assertFails(getDoc(doc(anonDb, 'users', 'uid-alice')));
  await assertFails(getDoc(doc(anonDb, 'joDeIds', 'alice_01')));
  await assertFails(getDoc(doc(anonDb, 'users', 'uid-alice', 'devices', 'dev_a1')));
  await assertFails(getDoc(doc(anonDb, 'fcmTokenClaims', 'hash_alice_001')));
  await assertFails(getDoc(doc(anonDb, 'activeSessionLocks', 'uid-alice')));
  await assertFails(getDoc(doc(anonDb, 'userPreferences', 'uid-alice')));
  await assertFails(getDoc(doc(anonDb, 'friendships', 'uid-alice_uid-bob')));
  await assertFails(getDoc(doc(anonDb, 'touchSessions', 'sess_ab_1')));
  await assertFails(
    setDoc(doc(anonDb, 'touchSessions', 'sess_anon'), { sessionId: 'sess_anon' })
  );
});

test('Device tokens: owners can read own tokens; other users cannot read; no client can write/delete directly', async () => {
  const aliceDb = testEnv.authenticatedContext('uid-alice').firestore();
  const bobDb = testEnv.authenticatedContext('uid-bob').firestore();

  // Owner can read own registered device metadata
  await assertSucceeds(getDoc(doc(aliceDb, 'users', 'uid-alice', 'devices', 'dev_a1')));

  // Other user cannot read Alice's device tokens (single get or subcollection list)
  await assertFails(getDoc(doc(bobDb, 'users', 'uid-alice', 'devices', 'dev_a1')));
  await assertFails(getDocs(collection(bobDb, 'users', 'uid-alice', 'devices')));

  // Direct client writes/updates/deletes to devices are denied (must go through Worker)
  await assertFails(
    setDoc(doc(aliceDb, 'users', 'uid-alice', 'devices', 'dev_a2'), {
      deviceId: 'dev_a2',
      uid: 'uid-alice',
      fcmToken: 'direct_write_attempt',
      platform: 'android',
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(aliceDb, 'users', 'uid-alice', 'devices', 'dev_a1'), {
      fcmToken: 'tampered',
    })
  );
  await assertFails(deleteDoc(doc(aliceDb, 'users', 'uid-alice', 'devices', 'dev_a1')));
});

test('Backend-only collections (fcmTokenClaims, activeSessionLocks) deny all client reads & writes', async () => {
  const aliceDb = testEnv.authenticatedContext('uid-alice').firestore();
  const bobDb = testEnv.authenticatedContext('uid-bob').firestore();

  await assertFails(getDoc(doc(aliceDb, 'fcmTokenClaims', 'hash_alice_001')));
  await assertFails(
    setDoc(doc(aliceDb, 'fcmTokenClaims', 'hash_new'), {
      tokenHash: 'hash_new',
      uid: 'uid-alice',
    })
  );
  await assertFails(getDoc(doc(bobDb, 'fcmTokenClaims', 'hash_alice_001')));

  await assertFails(getDoc(doc(aliceDb, 'activeSessionLocks', 'uid-alice')));
  await assertFails(deleteDoc(doc(aliceDb, 'activeSessionLocks', 'uid-alice')));
  await assertFails(
    setDoc(doc(bobDb, 'activeSessionLocks', 'uid-alice'), { status: 'unlocked' })
  );
});

test('User preferences: owner can read & write valid schema; cross-user reads & invalid fields/values fail', async () => {
  const aliceDb = testEnv.authenticatedContext('uid-alice').firestore();
  const bobDb = testEnv.authenticatedContext('uid-bob').firestore();

  // Owner reads own preferences; Bob cannot read or write Alice's
  const prefSnap = await assertSucceeds(getDoc(doc(aliceDb, 'userPreferences', 'uid-alice')));
  assert.equal(prefSnap.data()?.incomingPermissionMode, 'selected');
  await assertFails(getDoc(doc(bobDb, 'userPreferences', 'uid-alice')));
  await assertFails(
    setDoc(doc(bobDb, 'userPreferences', 'uid-alice'), {
      uid: 'uid-alice',
      incomingPermissionMode: 'all',
    })
  );

  // Valid preference update succeeds for owner
  await assertSucceeds(
    setDoc(doc(aliceDb, 'userPreferences', 'uid-alice'), {
      uid: 'uid-alice',
      incomingPermissionMode: 'nobody',
      allowedSenderUids: [],
      notificationSoundEnabled: false,
      notificationPreviewEnabled: false,
      vibrationEnabled: true,
      lockScreenVisibility: 'secret',
      customNotificationMessage: 'Quiet mode',
      updatedAt: serverTimestamp(),
    })
  );

  // Invalid enum values / extra admin fields / oversized message / spoofed uid fail
  await assertFails(
    setDoc(doc(aliceDb, 'userPreferences', 'uid-alice'), {
      uid: 'uid-alice',
      incomingPermissionMode: 'everyone',
      allowedSenderUids: [],
      notificationSoundEnabled: true,
      notificationPreviewEnabled: true,
      vibrationEnabled: true,
      lockScreenVisibility: 'public',
      customNotificationMessage: 'Hi',
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(aliceDb, 'userPreferences', 'uid-alice'), {
      uid: 'uid-alice',
      incomingPermissionMode: 'all',
      allowedSenderUids: [],
      notificationSoundEnabled: true,
      notificationPreviewEnabled: true,
      vibrationEnabled: true,
      lockScreenVisibility: 'public',
      customNotificationMessage: 'x'.repeat(141),
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(aliceDb, 'userPreferences', 'uid-alice'), {
      uid: 'uid-alice',
      incomingPermissionMode: 'all',
      allowedSenderUids: [],
      notificationSoundEnabled: true,
      notificationPreviewEnabled: true,
      vibrationEnabled: true,
      lockScreenVisibility: 'public',
      customNotificationMessage: 'Hi',
      isAdmin: true,
      updatedAt: serverTimestamp(),
    })
  );
});

test('Existing friendships and touchSessions rules remain protected against unauthorized users and escalation', async () => {
  const aliceDb = testEnv.authenticatedContext('uid-alice').firestore();
  const bobDb = testEnv.authenticatedContext('uid-bob').firestore();
  const eveDb = testEnv.authenticatedContext('uid-eve').firestore();

  // Eve cannot read or update friendship or touchSession
  await assertFails(getDoc(doc(eveDb, 'friendships', 'uid-alice_uid-bob')));
  await assertFails(getDoc(doc(eveDb, 'touchSessions', 'sess_ab_1')));
  await assertFails(
    updateDoc(doc(eveDb, 'touchSessions', 'sess_ab_1'), {
      status: 'ended',
      updatedAt: serverTimestamp(),
    })
  );

  // Friendship docs remain immutable (update disallowed)
  await assertFails(
    updateDoc(doc(aliceDb, 'friendships', 'uid-alice_uid-bob'), {
      status: 'blocked',
    })
  );

  // Sender Alice cannot self-activate receiver participation
  await assertFails(
    updateDoc(doc(aliceDb, 'touchSessions', 'sess_ab_1'), {
      status: 'active',
      activeReceiverUids: ['uid-alice'],
      updatedAt: serverTimestamp(),
    })
  );

  // Receiver Bob cannot add another user or mutate rhythm
  await assertFails(
    updateDoc(doc(bobDb, 'touchSessions', 'sess_ab_1'), {
      status: 'active',
      activeReceiverUids: ['uid-bob', 'uid-carol'],
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(bobDb, 'touchSessions', 'sess_ab_1'), {
      rhythmId: 'rapid',
      updatedAt: serverTimestamp(),
    })
  );

  // Authorized receiver Bob can activate self cleanly
  await assertSucceeds(
    updateDoc(doc(bobDb, 'touchSessions', 'sess_ab_1'), {
      status: 'active',
      activeReceiverUids: ['uid-bob'],
      updatedAt: serverTimestamp(),
    })
  );

  // Existing JoDe ID protections:
  // - Cannot list joDeIds directory
  // - Signed-in user can exact-get joDeIds/{id}, cannot overwrite/delete another user's JoDe ID
  // - Cannot read another user's private users/{uid} profile
  await assertFails(getDocs(collection(bobDb, 'joDeIds')));
  await assertSucceeds(getDoc(doc(bobDb, 'joDeIds', 'alice_01')));
  await assertFails(getDoc(doc(bobDb, 'users', 'uid-alice')));
  await assertFails(
    setDoc(doc(bobDb, 'joDeIds', 'alice_01'), {
      uid: 'uid-bob',
      joDeId: 'alice_01',
      displayName: 'Hijacked',
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(deleteDoc(doc(bobDb, 'joDeIds', 'alice_01')));
  await assertFails(
    setDoc(doc(bobDb, 'joDeIds', 'fake_id'), {
      uid: 'uid-bob',
      joDeId: 'fake_id',
      displayName: 'Bob',
      updatedAt: serverTimestamp(),
    })
  );
});
