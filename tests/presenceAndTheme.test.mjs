import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { PNG } = require('pngjs');
import {
  DEFAULT_THEME_ID,
  getThemeById,
  isValidThemeId,
  migrateSavedThemePreference,
  resolvePreferredThemeId,
  THEMES,
  VALID_THEME_IDS,
} from '../src/constants/themes.js';
import {
  buildIncomingTouchViewState,
} from '../src/utils/sessionRules.js';
import {
  extractFriendProfile,
  resolveFriendDisplayName,
} from '../src/utils/friendRules.js';
import {
  orderFriendsForHomePreview,
  resolveBackdropMode,
} from '../src/utils/homeViewRules.js';
import {
  aggregateAccountPresence,
  buildDevicePresenceState,
  diffPresenceFriendLinks,
  findStaleOfflineDeviceIds,
  formatFriendPresenceDisplay,
  formatRelativePresenceTime,
  PRESENCE_COLORS,
  PRESENCE_STATUS,
  simulateRtdbPresenceAccess,
  STALE_OFFLINE_DEVICE_TTL_MS,
} from '../src/utils/presenceRules.js';

test('1-3. Coastal Neutral default, sole theme enforcement, and automatic preference migration', async () => {
  assert.equal(DEFAULT_THEME_ID, 'coastal');
  assert.equal(isValidThemeId('coastal'), true);
  assert.equal(isValidThemeId('ocean'), false);
  assert.equal(isValidThemeId('sunset'), false);
  assert.equal(isValidThemeId('unknown_theme'), false);
  assert.deepEqual(VALID_THEME_IDS, ['coastal']);
  assert.deepEqual(Object.keys(THEMES), ['coastal']);
  assert.equal(getThemeById(undefined).id, 'coastal');
  assert.equal(getThemeById('invalid').id, 'coastal');
  assert.equal(getThemeById('ocean').id, 'coastal');
  assert.equal(getThemeById('sunset').id, 'coastal');
  assert.equal(THEMES.coastal.id, 'coastal');
  assert.equal(THEMES.coastal.bgBase, '#F7F8F5');
  assert.equal(THEMES.coastal.primary, '#176B60');

  // Helper fallbacks also default to Coastal Neutral
  assert.equal(buildIncomingTouchViewState({}).themeId, 'coastal');
  assert.equal(buildIncomingTouchViewState({ themeId: 'ocean' }).themeId, 'coastal');
  assert.equal(buildIncomingTouchViewState({ themeId: 'sunset' }).themeId, 'coastal');
  assert.deepEqual(resolveBackdropMode({}), { mode: 'coastal', shouldAnimate: false });
  assert.deepEqual(resolveBackdropMode({ themeId: 'ocean', useHomePhoto: true }), {
    mode: 'coastal',
    shouldAnimate: false,
  });

  // Scenario 1: Fresh authenticated account defaults to Coastal Neutral
  assert.equal(
    resolvePreferredThemeId({
      userSavedThemeId: null,
      loggedOutSavedThemeId: 'ocean',
      isAuthenticated: true,
    }),
    'coastal'
  );

  // Scenario 2: Legacy saved Ocean & Sunset preferences automatically migrate to Coastal Neutral
  assert.deepEqual(migrateSavedThemePreference('ocean'), {
    themeId: 'coastal',
    migrated: true,
  });
  assert.deepEqual(migrateSavedThemePreference('sunset'), {
    themeId: 'coastal',
    migrated: true,
  });
  assert.deepEqual(migrateSavedThemePreference('coastal'), {
    themeId: 'coastal',
    migrated: false,
  });
  assert.deepEqual(migrateSavedThemePreference(null), {
    themeId: 'coastal',
    migrated: false,
  });

  assert.equal(
    resolvePreferredThemeId({
      userSavedThemeId: 'ocean',
      loggedOutSavedThemeId: 'coastal',
      isAuthenticated: true,
    }),
    'coastal'
  );
  assert.equal(
    resolvePreferredThemeId({
      userSavedThemeId: 'sunset',
      loggedOutSavedThemeId: 'coastal',
      isAuthenticated: true,
    }),
    'coastal'
  );

  // Scenario 3: Simulated AsyncStorage restart migration & persistence round-trip
  const store = new Map();
  const keyFor = (uid) => `jode_theme_id_v1:${uid}`;
  store.set(keyFor('uid_legacy'), 'ocean');
  const legacyMigration = migrateSavedThemePreference(store.get(keyFor('uid_legacy')));
  assert.equal(legacyMigration.migrated, true);
  if (legacyMigration.migrated) {
    store.set(keyFor('uid_legacy'), legacyMigration.themeId);
  }
  assert.equal(store.get(keyFor('uid_legacy')), 'coastal');
  assert.equal(
    resolvePreferredThemeId({
      userSavedThemeId: store.get(keyFor('uid_legacy')) || null,
      loggedOutSavedThemeId: null,
      isAuthenticated: true,
    }),
    'coastal'
  );
});

test('4-8. Online, Away, Offline, Reconnection, and server Last-Seen timestamp formatting', () => {
  // 4. Foreground + connected => Online
  const onlinePayload = buildDevicePresenceState({ isConnected: true, appState: 'active' });
  assert.deepEqual(onlinePayload, { state: 'online', connected: true });

  // 5. Background + connected => Away (NOT falsely marked offline)
  const awayPayload = buildDevicePresenceState({ isConnected: true, appState: 'background' });
  assert.deepEqual(awayPayload, { state: 'away', connected: true });

  // 6. Disconnected => Offline
  const offlinePayload = buildDevicePresenceState({ isConnected: false, appState: 'active' });
  assert.deepEqual(offlinePayload, { state: 'offline', connected: false });

  // 7. Reconnection in foreground restores Online
  const reconnectedPayload = buildDevicePresenceState({ isConnected: true, appState: 'active' });
  assert.deepEqual(reconnectedPayload, { state: 'online', connected: true });

  // 8. Relative Last-Seen & Last-Active formatting
  const now = 1_766_000_000_000;
  assert.equal(formatRelativePresenceTime(now - 20_000, now), 'just now');
  assert.equal(formatRelativePresenceTime(now - 12 * 60_000, now), '12 min ago');
  assert.equal(formatRelativePresenceTime(now - 2 * 60 * 60_000, now), '2 hours ago');
  assert.equal(formatRelativePresenceTime(now - 3 * 24 * 60 * 60_000, now), '3 days ago');
  assert.equal(formatRelativePresenceTime(null, now), '');

  const onlineUi = formatFriendPresenceDisplay(
    aggregateAccountPresence({ dev1: { ...onlinePayload, lastChanged: now } }),
    now
  );
  assert.equal(onlineUi.status, PRESENCE_STATUS.ONLINE);
  assert.equal(onlineUi.dotColor, PRESENCE_COLORS.online);
  assert.equal(onlineUi.statusText, 'Online now');

  const awayUi = formatFriendPresenceDisplay(
    aggregateAccountPresence({
      dev1: { ...awayPayload, lastChanged: now - 12 * 60_000 },
    }),
    now
  );
  assert.equal(awayUi.status, PRESENCE_STATUS.AWAY);
  assert.equal(awayUi.dotColor, PRESENCE_COLORS.away);
  assert.equal(awayUi.statusText, 'Away · Last active 12 min ago');

  const offlineUi = formatFriendPresenceDisplay(
    aggregateAccountPresence({
      dev1: { ...offlinePayload, lastChanged: now - 2 * 60 * 60_000 },
    }),
    now
  );
  assert.equal(offlineUi.status, PRESENCE_STATUS.OFFLINE);
  assert.equal(offlineUi.dotColor, PRESENCE_COLORS.offline);
  assert.equal(offlineUi.statusText, 'Offline · Last seen 2 hours ago');
});

test('9 & 11. Multiple devices aggregation, stale pruning, and single-device logout isolation', () => {
  const now = 1_766_000_000_000;

  // Device A is foregrounded online; Device B crashes / logs out offline -> account MUST remain Online
  const afterDevBLogout = aggregateAccountPresence({
    device_a: { state: 'online', connected: true, lastChanged: now - 5_000 },
    device_b: { state: 'offline', connected: false, lastChanged: now },
  });
  assert.equal(afterDevBLogout.status, PRESENCE_STATUS.ONLINE);
  assert.equal(afterDevBLogout.activeDeviceCount, 1);

  // Device A enters background while Device B is already offline -> account transitions to Away
  const devAAway = aggregateAccountPresence({
    device_a: { state: 'away', connected: true, lastChanged: now + 10_000 },
    device_b: { state: 'offline', connected: false, lastChanged: now },
  });
  assert.equal(devAAway.status, PRESENCE_STATUS.AWAY);
  assert.equal(devAAway.lastChangedMs, now + 10_000);

  // Both devices log out -> Offline with latest server lastChanged
  const allOffline = aggregateAccountPresence({
    device_a: { state: 'offline', connected: false, lastChanged: now + 20_000 },
    device_b: { state: 'offline', connected: false, lastChanged: now },
  });
  assert.equal(allOffline.status, PRESENCE_STATUS.OFFLINE);
  assert.equal(allOffline.lastChangedMs, now + 20_000);

  // Stale old offline device pruning preserves the most recent offline device and active devices
  const staleIds = findStaleOfflineDeviceIds(
    {
      current_dev: { state: 'online', connected: true, lastChanged: now },
      recent_offline: { state: 'offline', connected: false, lastChanged: now - 1000 },
      ancient_offline: {
        state: 'offline',
        connected: false,
        lastChanged: now - STALE_OFFLINE_DEVICE_TTL_MS - 10_000,
      },
    },
    'current_dev',
    now
  );
  assert.deepEqual(staleIds, ['ancient_offline']);
});

test('10 & 12. Friend removal diffing and RTDB authorization rules enforcement', () => {
  const serverNowMs = 1_766_000_000_000;
  const links = {
    uidAlice: { uidBob: true },
  };

  // Accepted friend removal revokes RTDB friendLink immediately
  const linkDiff = diffPresenceFriendLinks(
    { uidBob: true, uidCharlie: true },
    [{ uid: 'uidBob' }]
  );
  assert.deepEqual(linkDiff.toGrant, []);
  assert.deepEqual(linkDiff.toRevoke, ['uidCharlie']);

  // 12a. Unauthenticated read/write denied
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: null,
      operation: 'read',
      path: 'presence/uidAlice',
      friendLinks: links,
    }).allowed,
    false
  );

  // 12b. Accepted friend (uidBob) CAN read uidAlice's presence; stranger (uidMallory) CANNOT
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidBob',
      operation: 'read',
      path: 'presence/uidAlice',
      friendLinks: links,
    }).allowed,
    true
  );
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidMallory',
      operation: 'read',
      path: 'presence/uidAlice',
      friendLinks: links,
    }).allowed,
    false
  );

  // 12c. Owner CAN read own friendLinks/{owner} to sync diffs, but non-owners CANNOT enumerate owner's list;
  // Stranger CANNOT spoof friendLinks/uidAlice/uidMallory = true; owner cannot self-link
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidAlice',
      operation: 'read',
      path: 'friendLinks/uidAlice',
      friendLinks: links,
    }).allowed,
    true
  );
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidBob',
      operation: 'read',
      path: 'friendLinks/uidAlice',
      friendLinks: links,
    }).allowed,
    false
  );
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidAlice',
      operation: 'write',
      path: 'friendLinks/uidAlice/uidAlice',
      newData: true,
      friendLinks: links,
    }).allowed,
    false
  );
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidMallory',
      operation: 'write',
      path: 'friendLinks/uidAlice/uidMallory',
      newData: true,
      friendLinks: links,
    }).allowed,
    false
  );
  // Authorized viewer CAN revoke their link on friend removal (`null`)
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidBob',
      operation: 'write',
      path: 'friendLinks/uidAlice/uidBob',
      newData: null,
      friendLinks: links,
    }).allowed,
    true
  );

  // 12d. Removed friend uidBob cannot read after link removal
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidBob',
      operation: 'read',
      path: 'presence/uidAlice',
      friendLinks: { uidAlice: {} },
    }).allowed,
    false
  );

  // 12e. User cannot write presence for another UID, nor overwrite presence/$uid directly
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidBob',
      operation: 'write',
      path: 'presence/uidAlice/devices/dev_1234',
      newData: { state: 'online', connected: true, lastChanged: serverNowMs },
      serverNowMs,
    }).allowed,
    false
  );
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidAlice',
      operation: 'write',
      path: 'presence/uidAlice',
      newData: { devices: {} },
      serverNowMs,
    }).allowed,
    false
  );

  // 12f. Client-spoofed timestamp & bad fields/state combos rejected; valid server timestamp + onDisconnect offline accepted for owner
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidAlice',
      operation: 'write',
      path: 'presence/uidAlice/devices/dev_1234',
      newData: { state: 'online', connected: true, lastChanged: serverNowMs + 60_000 },
      serverNowMs,
    }).allowed,
    false
  );
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidAlice',
      operation: 'write',
      path: 'presence/uidAlice/devices/dev_1234',
      newData: { state: 'online', connected: false, lastChanged: serverNowMs },
      serverNowMs,
    }).allowed,
    false
  );
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidAlice',
      operation: 'write',
      path: 'presence/uidAlice/devices/dev_1234',
      newData: { state: 'online', connected: true, lastChanged: serverNowMs, extra: 'bad' },
      serverNowMs,
    }).allowed,
    false
  );
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidAlice',
      operation: 'write',
      path: 'presence/uidAlice/devices/dev_1234',
      newData: { state: 'online', connected: true, lastChanged: serverNowMs },
      serverNowMs,
    }).allowed,
    true
  );
  assert.equal(
    simulateRtdbPresenceAccess({
      authUid: 'uidAlice',
      operation: 'write',
      path: 'presence/uidAlice/devices/dev_1234',
      newData: { state: 'offline', connected: false, lastChanged: serverNowMs },
      serverNowMs,
    }).allowed,
    true
  );
});

test('13 & 14. Missing presence records, slow network connecting state, and access-denied handling', () => {
  // Missing record never fabricates online status
  const missing = aggregateAccountPresence(null, { subscriptionReady: true });
  assert.equal(missing.status, PRESENCE_STATUS.UNKNOWN);
  assert.equal(formatFriendPresenceDisplay(missing).statusText, 'Unknown');

  // Slow network initial load shows Connecting... instead of fake Offline or Online
  const connecting = aggregateAccountPresence(null, { subscriptionReady: false });
  assert.equal(connecting.status, PRESENCE_STATUS.CONNECTING);
  assert.equal(formatFriendPresenceDisplay(connecting).statusText, 'Connecting...');

  // Access denied / transient RTDB error degrades gracefully to Unknown
  const denied = aggregateAccountPresence(null, {
    subscriptionReady: true,
    hasError: true,
    accessDenied: true,
  });
  assert.equal(denied.status, PRESENCE_STATUS.UNKNOWN);
  assert.equal(formatFriendPresenceDisplay(denied).statusText, 'Unknown');
});

test('15. Friend display names resolve full real profile names, reject UIDs/IDs/emails, and support Home horizontal ordering', () => {
  assert.equal(
    resolveFriendDisplayName({
      uid: 'uid_sriya',
      joDeId: 'sriya_wave',
      displayName: 'Sriya   Nair',
    }),
    'Sriya Nair'
  );
  assert.equal(
    resolveFriendDisplayName({
      uid: 'uid_long',
      joDeId: 'ananya_k',
      displayName: 'Ananya Krishnan-Vaidyanathan',
    }),
    'Ananya Krishnan-Vaidyanathan'
  );
  // Reject UID, @joDeId, raw email, and blank strings cleanly
  assert.equal(
    resolveFriendDisplayName({
      uid: 'uid_abc123',
      joDeId: 'tejas_9',
      displayName: 'uid_abc123',
    }),
    'JoDe Friend'
  );
  assert.equal(
    resolveFriendDisplayName({
      uid: 'uid_abc123',
      joDeId: 'tejas_9',
      displayName: '@tejas_9',
    }),
    'JoDe Friend'
  );
  assert.equal(
    resolveFriendDisplayName({
      uid: 'uid_abc123',
      joDeId: 'tejas_9',
      displayName: 'tejas@example.com',
    }),
    'JoDe Friend'
  );
  assert.equal(
    resolveFriendDisplayName({
      uid: 'uid_abc123',
      joDeId: 'tejas_9',
      displayName: '   ',
    }),
    'JoDe Friend'
  );

  // extractFriendProfile sanitizes real friendship profile names
  const profile = extractFriendProfile(
    {
      friendshipId: 'a_b',
      user1Uid: 'uidA',
      user1JoDeId: 'alpha_1',
      user1DisplayName: 'Alpha User',
      user2Uid: 'uidB',
      user2JoDeId: 'sriya_id',
      user2DisplayName: 'Sriya Menon',
    },
    'uidA'
  );
  assert.equal(profile.displayName, 'Sriya Menon');

  // Horizontal ordering retains all friends and moves selected friend first
  const ordered = orderFriendsForHomePreview(
    [
      { uid: 'u1', displayName: 'Sriya' },
      { uid: 'u2', displayName: 'Tejas' },
      { uid: 'u3', displayName: 'Ananya' },
      { uid: 'u4', displayName: 'Rohan' },
      { uid: 'u5', displayName: 'Meera' },
    ],
    [{ uid: 'u5' }]
  );
  assert.equal(ordered.length, 5);
  assert.equal(ordered[0].uid, 'u5');
});

test('6. Official JoDe logo PNG assets, Android resources, and wordmark separation', async () => {
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  function readPngDimensions(relPath) {
    const absPath = path.resolve(process.cwd(), relPath);
    assert.equal(fs.existsSync(absPath), true, `Missing PNG asset: ${relPath}`);
    const buf = fs.readFileSync(absPath);
    assert.equal(buf.subarray(0, 8).equals(pngSignature), true, `Invalid PNG header: ${relPath}`);
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    assert.ok(width > 0 && height > 0, `Empty PNG dimensions: ${relPath}`);
    return { width, height, bytes: buf.length };
  }

  // Primary branding assets under assets/branding/
  const symbol = readPngDimensions('assets/branding/jode-symbol.png');
  assert.equal(symbol.width, symbol.height);
  assert.equal(symbol.width, 1024);

  const headerLogo = readPngDimensions('assets/branding/jode-header-logo.png');
  assert.equal(headerLogo.width, headerLogo.height);
  assert.equal(headerLogo.width, 256);

  const horizontal = readPngDimensions('assets/branding/jode-horizontal-logo.png');
  assert.ok(horizontal.width > horizontal.height * 2, 'Horizontal logo must combine symbol + wordmark');

  // Expo & adaptive launcher/splash assets
  assert.deepEqual(
    ['width', 'height'].map((k) => readPngDimensions('assets/icon.png')[k]),
    [1024, 1024]
  );
  assert.deepEqual(
    ['width', 'height'].map((k) => readPngDimensions('assets/splash-icon.png')[k]),
    [1024, 1024]
  );
  assert.deepEqual(
    ['width', 'height'].map((k) => readPngDimensions('assets/android-icon-foreground.png')[k]),
    [512, 512]
  );
  assert.deepEqual(
    ['width', 'height'].map((k) => readPngDimensions('assets/android-icon-background.png')[k]),
    [512, 512]
  );
  assert.deepEqual(
    ['width', 'height'].map((k) => readPngDimensions('assets/android-icon-monochrome.png')[k]),
    [432, 432]
  );
  assert.deepEqual(
    ['width', 'height'].map((k) => readPngDimensions('assets/favicon.png')[k]),
    [48, 48]
  );

  // Android mipmaps & drawables are valid PNGs with no leftover conflicting .webp files
  readPngDimensions('android/app/src/main/res/drawable-xxhdpi/jode_symbol.png');
  const mipmapDensities = [
    ['mdpi', 48, 108],
    ['hdpi', 72, 162],
    ['xhdpi', 96, 216],
    ['xxhdpi', 144, 324],
    ['xxxhdpi', 192, 432],
  ];
  for (const [density, legacySize, adaptiveSize] of mipmapDensities) {
    const dir = path.resolve(process.cwd(), `android/app/src/main/res/mipmap-${density}`);
    const webps = fs.readdirSync(dir).filter((f) => f.endsWith('.webp'));
    assert.deepEqual(webps, [], `Leftover .webp launcher files in mipmap-${density}`);
    assert.equal(readPngDimensions(`android/app/src/main/res/mipmap-${density}/ic_launcher.png`).width, legacySize);
    assert.equal(readPngDimensions(`android/app/src/main/res/mipmap-${density}/ic_launcher_round.png`).width, legacySize);
    assert.equal(readPngDimensions(`android/app/src/main/res/mipmap-${density}/ic_launcher_foreground.png`).width, adaptiveSize);
    assert.equal(readPngDimensions(`android/app/src/main/res/mipmap-${density}/ic_launcher_background.png`).width, adaptiveSize);
    assert.equal(readPngDimensions(`android/app/src/main/res/mipmap-${density}/ic_launcher_monochrome.png`).width, adaptiveSize);
    readPngDimensions(`android/app/src/main/res/drawable-${density}/splashscreen_logo.png`);
  }

  // Branding component and screen integrations preserve exact casing "JoDe", #0AB8D8 cyan, & unadorned symbol
  const wordmarkSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/JoDeWordmark.js'), 'utf8');
  assert.match(wordmarkSrc, /JODE_BRAND_CYAN = '#0AB8D8'/);
  assert.match(wordmarkSrc, /jode-symbol\.png/);
  assert.match(wordmarkSrc, /jode-horizontal-logo\.png/);
  assert.match(wordmarkSrc, /resizeMode="contain"/);
  assert.match(wordmarkSrc, />\s*JoDe\s*<\/Text>/);

  for (const rel of [
    'src/screens/AuthLoadingScreen.js',
    'src/screens/LoginScreen.js',
    'src/screens/FriendsScreen.js',
    'src/screens/ProfileScreen.js',
    'src/screens/IncomingTouchScreen.js',
    'src/screens/NotificationCustomizationScreen.js',
    'src/screens/SendTouchScreen.js',
    'src/components/IncomingWaveBanner.js',
  ]) {
    const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.match(src, /JoDeSymbol/, `${rel} should render JoDeSymbol`);
  }

  for (const rel of [
    'src/screens/HomeScreen.js',
    'src/screens/SignupScreen.js',
    'src/screens/JoDeIdScreen.js',
    'src/screens/IncomingTouchScreen.js',
  ]) {
    const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.match(src, /JoDeHorizontalLogo/, `${rel} should render JoDeHorizontalLogo`);
    assert.match(src, /JODE_BRAND_CYAN/, `${rel} should keep bright cyan-blue wordmark`);
  }

  const incomingSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/screens/IncomingTouchScreen.js'), 'utf8');
  assert.equal(/stickerHaloOuter|stickerInnerGlow/.test(incomingSrc), false);

  const overlaySrc = fs.readFileSync(
    path.resolve(process.cwd(), 'android/app/src/main/java/com/jode/app/push/JoDeOverlayController.kt'),
    'utf8'
  );
  assert.match(overlaySrc, /R\.drawable\.jode_symbol/);
  assert.match(overlaySrc, /COLOR_BRAND_CYAN = 0xFF0AB8D8\.toInt\(\)/);

  // Verify genuine alpha transparency (corner alpha === 0, zero opaque black background)
  for (const transRel of [
    'assets/branding/jode-symbol.png',
    'assets/branding/jode-header-logo.png',
    'assets/branding/jode-horizontal-logo.png',
    'assets/splash-icon.png',
    'assets/android-icon-foreground.png',
    'android/app/src/main/res/drawable-xxhdpi/jode_symbol.png',
    'android/app/src/main/res/drawable-xxxhdpi/splashscreen_logo.png',
    'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png',
  ]) {
    const decoded = PNG.sync.read(fs.readFileSync(path.resolve(process.cwd(), transRel)));
    assert.equal(decoded.data[3], 0, `${transRel} top-left corner must be transparent`);
    let opaqueBlack = 0;
    for (let i = 0; i < decoded.data.length; i += 4) {
      if (decoded.data[i + 3] > 240 && decoded.data[i] < 8 && decoded.data[i + 1] < 8 && decoded.data[i + 2] < 8) {
        opaqueBlack += 1;
      }
    }
    assert.equal(opaqueBlack, 0, `${transRel} must not contain opaque black background pixels`);
  }

  // Verify Android SplashScreen uses layered background rather than stretching transparent PNG on black
  const stylesXml = fs.readFileSync(
    path.resolve(process.cwd(), 'android/app/src/main/res/values/styles.xml'),
    'utf8'
  );
  assert.match(stylesXml, /@drawable\/ic_launcher_background/);
  assert.match(stylesXml, /windowSplashScreenAnimatedIcon/);

  // Verify zero misspelled brand variations exist in app source or Android resources
  const appConfigJson = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'app.json'), 'utf8'));
  assert.equal(appConfigJson.expo.name, 'JoDe');
  assert.equal(appConfigJson.expo.slug, 'JoDe');
  const stringsXml = fs.readFileSync(
    path.resolve(process.cwd(), 'android/app/src/main/res/values/strings.xml'),
    'utf8'
  );
  assert.match(stringsXml, /<string name="app_name">JoDe<\/string>/);

  for (const dirRel of ['App.js', 'src', 'android/app/src/main']) {
    const rootTarget = path.resolve(process.cwd(), dirRel);
    const walkCheck = (p) => {
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        for (const e of fs.readdirSync(p)) walkCheck(path.join(p, e));
      } else if (/\.(js|jsx|ts|tsx|kt|java|xml|json)$/i.test(p)) {
        const content = fs.readFileSync(p, 'utf8');
        assert.equal(/joie|jodee/i.test(content), false, `Forbidden brand spelling in ${p}`);
        assert.equal(/\b(?:JODe|Jode|JODE)\b/.test(content), false, `Wrong JoDe casing in ${p}`);
        assert.equal(/\b(?:ocean|sunset)\b/i.test(content), false, `Retired theme reference in ${p}`);
      }
    };
    walkCheck(rootTarget);
  }

  for (const removedRel of [
    'src/components/OceanLiveBackdrop.js',
    'src/components/SunsetLiveBackdrop.js',
    'assets/JoDe_Ocean_Background.jpg',
    'assets/JoDe_Sunset_Background.jpg',
  ]) {
    assert.equal(
      fs.existsSync(path.resolve(process.cwd(), removedRel)),
      false,
      `Retired asset/component should not exist: ${removedRel}`
    );
  }
});
