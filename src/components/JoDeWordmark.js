import { Image, Platform, StyleSheet, Text, View } from 'react-native';

export const JODE_BRAND_CYAN = '#0AB8D8';
export const JODE_BRAND_TEAL = '#129EA8';
export const JODE_BRAND_MARINE = '#0D5E4F';

export const JODE_SYMBOL_ASSET = require('../../assets/branding/jode-symbol.png');
export const JODE_HEADER_SYMBOL_ASSET = require('../../assets/branding/jode-header-logo.png');
export const JODE_HORIZONTAL_LOGO_ASSET = require('../../assets/branding/jode-horizontal-logo.png');

/**
 * Renders the exact unclipped JoDe vibration symbol PNG without recoloring,
 * distorting, or adding decorative wrappers.
 */
export function JoDeSymbol({
  size = 40,
  style,
  accessible = false,
  accessibilityLabel = 'JoDe symbol',
}) {
  const source = size <= 44 ? JODE_HEADER_SYMBOL_ASSET : JODE_SYMBOL_ASSET;
  return (
    <Image
      source={source}
      resizeMode="contain"
      accessible={accessible}
      accessibilityLabel={accessible ? accessibilityLabel : undefined}
      style={[{ width: size, height: size }, style]}
    />
  );
}

/**
 * Clean, modern, rounded bright cyan-blue wordmark reading strictly "JoDe".
 * Kept separate from the JoDe vibration symbol per branding specifications.
 */
export function JoDeWordmark({
  color = JODE_BRAND_CYAN,
  size = 24,
  style,
}) {
  return (
    <Text
      accessibilityRole="header"
      style={[
        styles.wordmark,
        {
          color,
          fontSize: size,
          lineHeight: Math.round(size * 1.18),
        },
        style,
      ]}
    >
      JoDe
    </Text>
  );
}

/**
 * Horizontal lockup combining the official symbol on the left with the separate
 * crisp "JoDe" wordmark on the right.
 */
export function JoDeHorizontalLogo({
  symbolSize = 28,
  wordmarkSize,
  wordmarkColor = JODE_BRAND_CYAN,
  gap = 8,
  style,
  textStyle,
}) {
  return (
    <View style={[styles.horizontalRow, { gap }, style]}>
      <JoDeSymbol size={symbolSize} />
      <JoDeWordmark
        color={wordmarkColor}
        size={wordmarkSize ?? Math.round(symbolSize * 0.86)}
        style={textStyle}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wordmark: {
    fontWeight: '700',
    letterSpacing: -0.3,
    includeFontPadding: false,
    ...(Platform.OS === 'ios' ? { fontFamily: 'System' } : null),
  },
  horizontalRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
});
