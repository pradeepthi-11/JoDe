import { StyleSheet, View } from 'react-native';

/**
 * Clean, bright, consistent screen container using the active theme's base
 * surface without heavy decorative waves or saturated color walls.
 */
export function AtmosphericBackground({ theme, children }) {
  return (
    <View style={[styles.root, { backgroundColor: theme.bgBase }]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
