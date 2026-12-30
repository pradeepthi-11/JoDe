import { StyleSheet, View } from 'react-native';
import { DEFAULT_THEME_ID, THEMES } from '../constants/themes';

/**
 * Clean Coastal Neutral backdrop container preserved across Home and Incoming Touch
 * with zero heavy image or animation overhead.
 */
export function ThemeWaveBackdrop({
  theme,
  children,
}) {
  const activeTheme = theme || THEMES[DEFAULT_THEME_ID];
  return (
    <View style={[styles.root, { backgroundColor: activeTheme.bgBase }]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
