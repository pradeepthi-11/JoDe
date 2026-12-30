export const THEMES = {
  coastal: {
    id: 'coastal',
    label: 'Coastal Neutral',
    subtitle: 'Warm white, marine green & cyan-blue accents',
    statusBarStyle: 'dark',
    useHomePhoto: false,
    bgBase: '#F7F8F5',
    homeOverlay: 'transparent',
    navBg: '#FFFFFF',
    surface: '#FFFFFF',
    surfaceSolid: '#FFFFFF',
    surfaceTinted: '#EDF7F8',
    surfaceMuted: '#EFF2EE',
    border: '#E5ECE8',
    borderStrong: '#CED9D3',
    primary: '#176B60',
    primaryPressed: '#11534A',
    primarySoft: 'rgba(23, 107, 96, 0.10)',
    secondary: '#0AB8D8',
    accent: '#0AB8D8',
    accentSoft: 'rgba(10, 184, 216, 0.12)',
    highlight: '#E98963',
    ringOuter: 'rgba(10, 184, 216, 0.10)',
    ringInner: 'rgba(23, 107, 96, 0.18)',
    textPrimary: '#243B3A',
    textSecondary: '#667B77',
    textMuted: '#718581',
    textOnPrimary: '#FFFFFF',
    danger: '#BD4444',
    dangerSoft: '#FDEEEE',
  },
};

export const DEFAULT_THEME_ID = 'coastal';
export const VALID_THEME_IDS = ['coastal'];

export function isValidThemeId(themeId) {
  return typeof themeId === 'string' && VALID_THEME_IDS.includes(themeId);
}

export function getThemeById(_themeId) {
  return THEMES[DEFAULT_THEME_ID];
}

/**
 * Migrates any legacy non-Coastal saved preference cleanly
 * to Coastal Neutral and reports whether storage should be updated.
 */
export function migrateSavedThemePreference(savedThemeId) {
  const hasSaved = typeof savedThemeId === 'string' && savedThemeId.trim().length > 0;
  return {
    themeId: DEFAULT_THEME_ID,
    migrated: hasSaved && !isValidThemeId(savedThemeId),
  };
}

/**
 * Resolves initial or post-login theme strictly to Coastal Neutral,
 * automatically migrating any legacy non-Coastal saved preferences.
 */
export function resolvePreferredThemeId({
  userSavedThemeId = null,
  loggedOutSavedThemeId = null,
  isAuthenticated = false,
} = {}) {
  const candidate = isAuthenticated ? userSavedThemeId : loggedOutSavedThemeId;
  return migrateSavedThemePreference(candidate).themeId;
}

export const SPACING = {
  xs: 6,
  sm: 10,
  md: 16,
  lg: 22,
  xl: 28,
};

export const RADII = {
  sm: 10,
  md: 16,
  lg: 24,
  pill: 999,
};

export const TYPOGRAPHY = {
  brand: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: 1.6,
  },
  screenTitle: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  sectionOverline: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  body: {
    fontSize: 14,
    lineHeight: 20,
  },
  caption: {
    fontSize: 12,
    lineHeight: 17,
  },
};
