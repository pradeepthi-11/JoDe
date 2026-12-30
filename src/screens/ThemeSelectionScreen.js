import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  DEFAULT_THEME_ID,
  SPACING,
  THEMES,
  VALID_THEME_IDS,
} from '../constants/themes';
import { triggerSelectionTick } from '../services/vibrationService';
import { CheckIcon } from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';
import { ScreenHeader } from '../components/ScreenHeader';

export function ThemeSelectionScreen({ themeId, onSelectTheme, onBack }) {
  const activeTheme = THEMES[themeId] || THEMES[DEFAULT_THEME_ID];
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  return (
    <AtmosphericBackground theme={activeTheme}>
      <ScreenHeader
        title="Color Theme"
        onBack={onBack}
        theme={activeTheme}
      />

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingHorizontal: horizontalPad },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.list}>
          {VALID_THEME_IDS.map((id) => {
            const item = THEMES[id];
            const selected = item.id === activeTheme.id;

            return (
              <Pressable
                key={item.id}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                onPress={() => {
                  triggerSelectionTick();
                  onSelectTheme(item.id);
                }}
                style={({ pressed }) => [
                  styles.themeOption,
                  {
                    backgroundColor: activeTheme.surfaceSolid,
                    borderColor: selected
                      ? activeTheme.primary
                      : activeTheme.border,
                    opacity: pressed ? 0.9 : 1,
                  },
                ]}
              >
                {/* Simple visual preview */}
                <View
                  style={[
                    styles.previewBox,
                    {
                      backgroundColor: item.bgBase,
                      borderColor: item.border,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.previewDot,
                      { backgroundColor: item.primary },
                    ]}
                  />
                  <View
                    style={[
                      styles.previewAccent,
                      { backgroundColor: item.secondary },
                    ]}
                  />
                </View>

                <View style={styles.titleBlock}>
                  <Text
                    style={[
                      styles.themeName,
                      { color: activeTheme.textPrimary },
                    ]}
                  >
                    {item.label}
                  </Text>
                  <Text
                    style={[
                      styles.themeSubtitle,
                      { color: activeTheme.textSecondary },
                    ]}
                  >
                    {item.subtitle}
                  </Text>
                </View>

                <View
                  style={[
                    styles.checkCircle,
                    {
                      borderColor: selected
                        ? activeTheme.primary
                        : activeTheme.borderStrong,
                      backgroundColor: selected
                        ? activeTheme.primary
                        : 'transparent',
                    },
                  ]}
                >
                  {selected ? (
                    <CheckIcon color={activeTheme.textOnPrimary} size={12} />
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    </AtmosphericBackground>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingTop: SPACING.lg,
    paddingBottom: 32,
  },
  list: {
    gap: 12,
  },
  themeOption: {
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderRadius: 18,
    borderWidth: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  previewBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewDot: {
    width: 18,
    height: 18,
    borderRadius: 9,
  },
  previewAccent: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  titleBlock: {
    flex: 1,
  },
  themeName: {
    fontSize: 17,
    fontWeight: '700',
  },
  themeSubtitle: {
    marginTop: 2,
    fontSize: 13,
  },
  checkCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
