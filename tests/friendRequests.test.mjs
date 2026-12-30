import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAcceptedFriendsList,
  buildPairId,
  extractFriendProfile,
  FRIEND_REQUEST_STATUS,
  getRelationshipWithUser,
  getSortedUserPair,
  partitionFriendRequests,
  resolveFocusedFriendRequest,
} from '../src/utils/friendRules.js';

/**
 * In-memory simulator mirroring firestore.rules for friendRequests and friendships
 * plus client runTransaction workflows.
 * Note: Simulates firestore.rules locally; live rules require publishing firestore.rules.
 */
function createFriendFirestoreSimulator() {
  const joDeIds = new Map();
  const friendRequests = new Map();
  const friendships = new Map();
  let serverNow = 1_700_000_000_000;

  function tick(ms = 1000) {
    serverNow += ms;
    return serverNow;
  }

  function registerUser(uid, joDeId, displayName) {
    joDeIds.set(joDeId, { uid, joDeId, displayName, updatedAt: serverNow });
  }

  function sendRequest({ authUid, senderJoDeId, receiverUid, receiverJoDeId }) {
    if (!authUid) throw new Error('unauthenticated');
    if (!receiverUid || receiverUid === authUid) {
      throw new Error('Cannot send a friend request to yourself.');
    }

    const senderDir = joDeIds.get(senderJoDeId);
    const receiverDir = joDeIds.get(receiverJoDeId);
    if (!senderDir || senderDir.uid !== authUid) {
      throw new Error('Permission denied: sender identity mismatch.');
    }
    if (!receiverDir || receiverDir.uid !== receiverUid) {
      throw new Error('Permission denied: receiver identity mismatch.');
    }

    const pairId = buildPairId(authUid, receiverUid);
    const participantIds = getSortedUserPair(authUid, receiverUid);

    if (friendships.has(pairId)) {
      throw new Error('Already friends.');
    }

    const existing = friendRequests.get(pairId);
    if (existing && existing.status === FRIEND_REQUEST_STATUS.PENDING) {
      throw new Error('Duplicate pending request rejected.');
    }

    const now = serverNow;
    const docData = {
      pairId,
      participantIds,
      senderUid: authUid,
      receiverUid,
      senderJoDeId,
      senderDisplayName: senderDir.displayName,
      receiverJoDeId,
      receiverDisplayName: receiverDir.displayName,
      status: FRIEND_REQUEST_STATUS.PENDING,
      createdAt: now,
      updatedAt: now,
    };

    friendRequests.set(pairId, docData);
    return docData;
  }

  function acceptRequest({ authUid, pairId }) {
    if (!authUid) throw new Error('unauthenticated');
    const req = friendRequests.get(pairId);
    if (!req) throw new Error('Request not found.');
    if (req.receiverUid !== authUid) {
      throw new Error('Permission denied: only receiver can accept.');
    }
    if (req.status !== FRIEND_REQUEST_STATUS.PENDING) {
      throw new Error('Permission denied: request is not pending.');
    }
    if (friendships.has(pairId)) {
      throw new Error('Permission denied: duplicate friendship.');
    }

    const now = serverNow;
    const sorted = getSortedUserPair(req.senderUid, req.receiverUid);
    const senderIsUser1 = sorted[0] === req.senderUid;

    friendRequests.set(pairId, {
      ...req,
      status: FRIEND_REQUEST_STATUS.ACCEPTED,
      updatedAt: now,
    });

    const friendship = {
      friendshipId: pairId,
      userIds: sorted,
      user1Uid: sorted[0],
      user1JoDeId: senderIsUser1 ? req.senderJoDeId : req.receiverJoDeId,
      user1DisplayName: senderIsUser1 ? req.senderDisplayName : req.receiverDisplayName,
      user2Uid: sorted[1],
      user2JoDeId: senderIsUser1 ? req.receiverJoDeId : req.senderJoDeId,
      user2DisplayName: senderIsUser1 ? req.receiverDisplayName : req.senderDisplayName,
      initiatedBy: req.senderUid,
      status: FRIEND_REQUEST_STATUS.ACCEPTED,
      createdAt: now,
      updatedAt: now,
    };

    friendships.set(pairId, friendship);
    return friendship;
  }

  function declineRequest({ authUid, pairId }) {
    if (!authUid) throw new Error('unauthenticated');
    const req = friendRequests.get(pairId);
    if (!req) throw new Error('Request not found.');
    if (req.receiverUid !== authUid) {
      throw new Error('Permission denied: only receiver can decline.');
    }
    if (req.status !== FRIEND_REQUEST_STATUS.PENDING) {
      throw new Error('Permission denied: request is not pending.');
    }

    const updated = {
      ...req,
      status: FRIEND_REQUEST_STATUS.DECLINED,
      updatedAt: serverNow,
    };
    friendRequests.set(pairId, updated);
    return updated;
  }

  function cancelRequest({ authUid, pairId }) {
    if (!authUid) throw new Error('unauthenticated');
    const req = friendRequests.get(pairId);
    if (!req) throw new Error('Request not found.');
    if (req.senderUid !== authUid) {
      throw new Error('Permission denied: only sender can cancel.');
    }
    if (req.status !== FRIEND_REQUEST_STATUS.PENDING) {
      throw new Error('Permission denied: request is not pending.');
    }

    const updated = {
      ...req,
      status: FRIEND_REQUEST_STATUS.CANCELLED,
      updatedAt: serverNow,
    };
    friendRequests.set(pairId, updated);
    return updated;
  }

  function removeFriend({ authUid, pairId }) {
    if (!authUid) throw new Error('unauthenticated');
    const fs = friendships.get(pairId);
    if (!fs) throw new Error('Friendship not found.');
    if (!fs.userIds.includes(authUid)) {
      throw new Error('Permission denied: not a friendship member.');
    }
    friendships.delete(pairId);
  }

  function listRequestsForUser(uid) {
    return Array.from(friendRequests.values()).filter((r) =>
      r.participantIds.includes(uid)
    );
  }

  function listFriendshipsForUser(uid) {
    return Array.from(friendships.values()).filter((f) =>
      f.userIds.includes(uid)
    );
  }

  return {
    tick,
    registerUser,
    sendRequest,
    acceptRequest,
    declineRequest,
    cancelRequest,
    removeFriend,
    listRequestsForUser,
    listFriendshipsForUser,
  };
}

test('buildPairId produces symmetric canonical IDs and blocks self/underscore UIDs', () => {
  assert.equal(buildPairId('uidB', 'uidA'), 'uidA_uidB');
  assert.equal(buildPairId('uidA', 'uidB'), 'uidA_uidB');
  assert.throws(() => buildPairId('uidA', 'uidA'), /distinct/i);
  assert.throws(() => buildPairId('uid_A', 'uidB'), /underscores/i);
});

test('Send, duplicate prevention, self-prevention, Request Sent, and Incoming Accept/Decline visibility', () => {
  const sim = createFriendFirestoreSimulator();
  sim.registerUser('uidA', 'alice_1', 'Alice');
  sim.registerUser('uidB', 'bob_2', 'Bob');
  sim.registerUser('uidC', 'charlie_3', 'Charlie');

  // Cannot send request to oneself
  assert.throws(
    () =>
      sim.sendRequest({
        authUid: 'uidA',
        senderJoDeId: 'alice_1',
        receiverUid: 'uidA',
        receiverJoDeId: 'alice_1',
      }),
    /yourself/i
  );

  // Alice sends friend request to Bob
  const req = sim.sendRequest({
    authUid: 'uidA',
    senderJoDeId: 'alice_1',
    receiverUid: 'uidB',
    receiverJoDeId: 'bob_2',
  });
  assert.equal(req.senderUid, 'uidA');
  assert.equal(req.receiverUid, 'uidB');
  assert.equal(req.status, 'pending');
  assert.ok(req.createdAt);
  assert.ok(req.updatedAt);

  // Relationship states mirror UI states ("Request Sent" for Alice, Accept/Decline for Bob)
  const relForAlice = getRelationshipWithUser({
    currentUid: 'uidA',
    targetUid: 'uidB',
    friendRequests: sim.listRequestsForUser('uidA'),
    friendships: sim.listFriendshipsForUser('uidA'),
  });
  assert.equal(relForAlice.status, 'outgoing_pending');

  const relForBob = getRelationshipWithUser({
    currentUid: 'uidB',
    targetUid: 'uidA',
    friendRequests: sim.listRequestsForUser('uidB'),
    friendships: sim.listFriendshipsForUser('uidB'),
  });
  assert.equal(relForBob.status, 'incoming_pending');

  // Duplicate outgoing request from Alice -> Bob rejected
  assert.throws(
    () =>
      sim.sendRequest({
        authUid: 'uidA',
        senderJoDeId: 'alice_1',
        receiverUid: 'uidB',
        receiverJoDeId: 'bob_2',
      }),
    /duplicate pending/i
  );

  // Opposite request from Bob -> Alice rejected while A -> B is pending
  assert.throws(
    () =>
      sim.sendRequest({
        authUid: 'uidB',
        senderJoDeId: 'bob_2',
        receiverUid: 'uidA',
        receiverJoDeId: 'alice_1',
      }),
    /duplicate pending/i
  );

  // Partition lists for RequestsScreen
  const aliceParts = partitionFriendRequests(sim.listRequestsForUser('uidA'), 'uidA');
  assert.equal(aliceParts.incoming.length, 0);
  assert.equal(aliceParts.sent.length, 1);

  const bobParts = partitionFriendRequests(sim.listRequestsForUser('uidB'), 'uidB');
  assert.equal(bobParts.incoming.length, 1);
  assert.equal(bobParts.sent.length, 0);

  // Unrelated Charlie sees neither
  const charlieParts = partitionFriendRequests(sim.listRequestsForUser('uidC'), 'uidC');
  assert.equal(charlieParts.incoming.length, 0);
  assert.equal(charlieParts.sent.length, 0);
});

test('Role enforcement: only receiver accepts/declines, only sender cancels, mutual friendship on accept', () => {
  const sim = createFriendFirestoreSimulator();
  sim.registerUser('uidA', 'alice_1', 'Alice');
  sim.registerUser('uidB', 'bob_2', 'Bob');
  sim.registerUser('uidC', 'charlie_3', 'Charlie');

  const req = sim.sendRequest({
    authUid: 'uidA',
    senderJoDeId: 'alice_1',
    receiverUid: 'uidB',
    receiverJoDeId: 'bob_2',
  });

  // Sender (Alice) cannot accept or decline her own outgoing request
  assert.throws(
    () => sim.acceptRequest({ authUid: 'uidA', pairId: req.pairId }),
    /only receiver/i
  );
  assert.throws(
    () => sim.declineRequest({ authUid: 'uidA', pairId: req.pairId }),
    /only receiver/i
  );

  // Receiver (Bob) and 3rd party (Charlie) cannot cancel Alice's outgoing request
  assert.throws(
    () => sim.cancelRequest({ authUid: 'uidB', pairId: req.pairId }),
    /only sender/i
  );
  assert.throws(
    () => sim.cancelRequest({ authUid: 'uidC', pairId: req.pairId }),
    /only sender/i
  );

  // Charlie cannot accept or decline Bob's incoming request
  assert.throws(
    () => sim.acceptRequest({ authUid: 'uidC', pairId: req.pairId }),
    /only receiver/i
  );

  // Bob accepts -> establishes mutual friendship atomically
  sim.tick();
  sim.acceptRequest({ authUid: 'uidB', pairId: req.pairId });

  const aliceFriends = sim
    .listFriendshipsForUser('uidA')
    .map((f) => extractFriendProfile(f, 'uidA'));
  const bobFriends = sim
    .listFriendshipsForUser('uidB')
    .map((f) => extractFriendProfile(f, 'uidB'));

  assert.equal(aliceFriends.length, 1);
  assert.equal(aliceFriends[0].uid, 'uidB');
  assert.equal(aliceFriends[0].joDeId, 'bob_2');

  assert.equal(bobFriends.length, 1);
  assert.equal(bobFriends[0].uid, 'uidA');
  assert.equal(bobFriends[0].joDeId, 'alice_1');

  // Pending request lists are now empty for both users
  assert.equal(partitionFriendRequests(sim.listRequestsForUser('uidA'), 'uidA').sent.length, 0);
  assert.equal(partitionFriendRequests(sim.listRequestsForUser('uidB'), 'uidB').incoming.length, 0);

  // Duplicate friendship / new request while friends are rejected
  assert.throws(
    () => sim.acceptRequest({ authUid: 'uidB', pairId: req.pairId }),
    /not pending|duplicate/i
  );
  assert.throws(
    () =>
      sim.sendRequest({
        authUid: 'uidA',
        senderJoDeId: 'alice_1',
        receiverUid: 'uidB',
        receiverJoDeId: 'bob_2',
      }),
    /already friends/i
  );

  // Non-member Charlie cannot remove Alice & Bob's friendship
  assert.throws(
    () => sim.removeFriend({ authUid: 'uidC', pairId: req.pairId }),
    /not a friendship member/i
  );
});

test('Decline, sender cancel, friend removal, and clean re-request lifecycle', () => {
  const sim = createFriendFirestoreSimulator();
  sim.registerUser('uidA', 'alice_1', 'Alice');
  sim.registerUser('uidB', 'bob_2', 'Bob');

  // 1) Sender sends then cancels
  const req1 = sim.sendRequest({
    authUid: 'uidA',
    senderJoDeId: 'alice_1',
    receiverUid: 'uidB',
    receiverJoDeId: 'bob_2',
  });
  sim.tick();
  const cancelled = sim.cancelRequest({ authUid: 'uidA', pairId: req1.pairId });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(sim.listFriendshipsForUser('uidA').length, 0);

  // 2) Bob sends after cancel, Alice declines
  sim.tick();
  const req2 = sim.sendRequest({
    authUid: 'uidB',
    senderJoDeId: 'bob_2',
    receiverUid: 'uidA',
    receiverJoDeId: 'alice_1',
  });
  sim.tick();
  const declined = sim.declineRequest({ authUid: 'uidA', pairId: req2.pairId });
  assert.equal(declined.status, 'declined');
  assert.equal(sim.listFriendshipsForUser('uidB').length, 0);

  // 3) Re-send, accept, then remove friend and re-request cleanly
  sim.tick();
  const req3 = sim.sendRequest({
    authUid: 'uidA',
    senderJoDeId: 'alice_1',
    receiverUid: 'uidB',
    receiverJoDeId: 'bob_2',
  });
  sim.tick();
  sim.acceptRequest({ authUid: 'uidB', pairId: req3.pairId });
  assert.equal(sim.listFriendshipsForUser('uidA').length, 1);

  sim.tick();
  sim.removeFriend({ authUid: 'uidA', pairId: req3.pairId });
  assert.equal(sim.listFriendshipsForUser('uidA').length, 0);
  assert.equal(sim.listFriendshipsForUser('uidB').length, 0);

  sim.tick();
  const req4 = sim.sendRequest({
    authUid: 'uidB',
    senderJoDeId: 'bob_2',
    receiverUid: 'uidA',
    receiverJoDeId: 'alice_1',
  });
  assert.equal(req4.status, 'pending');
  assert.equal(req4.senderUid, 'uidB');
});

test('buildAcceptedFriendsList deduplicates, sorts, and resolves both users symmetrically', () => {
  const f1 = {
    friendshipId: 'uidA_uidB',
    userIds: ['uidA', 'uidB'],
    user1Uid: 'uidA',
    user1JoDeId: 'alice_1',
    user1DisplayName: 'Alice',
    user2Uid: 'uidB',
    user2JoDeId: 'bob_2',
    user2DisplayName: 'Bob',
    updatedAt: 1000,
  };
  const f1Dup = { ...f1, user2DisplayName: 'Bob Updated', updatedAt: 2000 };
  const f2 = {
    friendshipId: 'uidA_uidC',
    userIds: ['uidA', 'uidC'],
    user1Uid: 'uidA',
    user1JoDeId: 'alice_1',
    user1DisplayName: 'Alice',
    user2Uid: 'uidC',
    user2JoDeId: 'charlie_3',
    user2DisplayName: 'Charlie',
    updatedAt: 1500,
  };

  const aliceList = buildAcceptedFriendsList([f1, f1Dup, f2], 'uidA');
  assert.equal(aliceList.length, 2);
  assert.equal(aliceList[0].uid, 'uidB');
  assert.equal(aliceList[0].displayName, 'Bob Updated');
  assert.equal(aliceList[1].uid, 'uidC');

  const bobList = buildAcceptedFriendsList([f1Dup], 'uidB');
  assert.equal(bobList.length, 1);
  assert.equal(bobList[0].uid, 'uidA');
  assert.equal(bobList[0].joDeId, 'alice_1');
});

test('resolveFocusedFriendRequest handles notification tap navigation, warm/cold launch matching, and post-action states without errors', () => {
  const sim = createFriendFirestoreSimulator();
  sim.registerUser('uidA', 'alice_1', 'Alice');
  sim.registerUser('uidB', 'bob_2', 'Bob');
  sim.registerUser('uidC', 'charlie_3', 'Charlie');

  const req = sim.sendRequest({
    authUid: 'uidA',
    senderJoDeId: 'alice_1',
    receiverUid: 'uidB',
    receiverJoDeId: 'bob_2',
  });

  // 1. Recipient taps notification (warm or cold launch) -> switches to incoming & finds exact pending request
  const bobReqs = sim.listRequestsForUser('uidB');
  const bobParts = partitionFriendRequests(bobReqs, 'uidB');
  const focusedPending = resolveFocusedFriendRequest({
    requestId: req.pairId,
    incomingRequests: bobParts.incoming,
    sentRequests: bobParts.sent,
    friendRequests: bobReqs,
    friendships: sim.listFriendshipsForUser('uidB'),
    currentUid: 'uidB',
  });
  assert.equal(focusedPending.hasTarget, true);
  assert.equal(focusedPending.preferredSection, 'incoming');
  assert.equal(focusedPending.state, 'pending_incoming');
  assert.equal(focusedPending.request?.pairId, req.pairId);
  assert.equal(focusedPending.notice, '');

  // 2. Recipient accepts after tapping notification -> shows calm friendship status instead of missing/error
  sim.tick();
  sim.acceptRequest({ authUid: 'uidB', pairId: req.pairId });
  const afterAcceptReqs = sim.listRequestsForUser('uidB');
  const afterAcceptParts = partitionFriendRequests(afterAcceptReqs, 'uidB');
  const focusedAccepted = resolveFocusedFriendRequest({
    requestId: req.pairId,
    incomingRequests: afterAcceptParts.incoming,
    sentRequests: afterAcceptParts.sent,
    friendRequests: afterAcceptReqs,
    friendships: sim.listFriendshipsForUser('uidB'),
    currentUid: 'uidB',
  });
  assert.equal(focusedAccepted.state, 'accepted');
  assert.match(focusedAccepted.notice, /already friends/i);

  // 3. Another request declined before user opens notification -> calm declined notice
  const req2 = sim.sendRequest({
    authUid: 'uidC',
    senderJoDeId: 'charlie_3',
    receiverUid: 'uidB',
    receiverJoDeId: 'bob_2',
  });
  sim.tick();
  sim.declineRequest({ authUid: 'uidB', pairId: req2.pairId });
  const afterDeclineReqs = sim.listRequestsForUser('uidB');
  const afterDeclineParts = partitionFriendRequests(afterDeclineReqs, 'uidB');
  const focusedDeclined = resolveFocusedFriendRequest({
    requestId: req2.pairId,
    incomingRequests: afterDeclineParts.incoming,
    sentRequests: afterDeclineParts.sent,
    friendRequests: afterDeclineReqs,
    friendships: sim.listFriendshipsForUser('uidB'),
    currentUid: 'uidB',
  });
  assert.equal(focusedDeclined.state, 'declined');
  assert.match(focusedDeclined.notice, /already been declined/i);

  // 4. Request missing/deleted -> safe informational status
  const focusedMissing = resolveFocusedFriendRequest({
    requestId: 'uidX_uidB',
    incomingRequests: [],
    sentRequests: [],
    friendRequests: [],
    friendships: [],
    currentUid: 'uidB',
  });
  assert.equal(focusedMissing.state, 'missing');
  assert.match(focusedMissing.notice, /no longer pending/i);
});
