import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { RADII, SPACING, THEMES } from '../constants/themes';
import { triggerSelectionTick } from '../services/vibrationService';
import { CheckIcon } from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';
import { ScreenHeader } from '../components/ScreenHeader';

const PRIVACY_OPTIONS = [
  {
    id: 'all',
    title: 'All Accepted Friends',
    description: 'Every accepted friend can start a Continuous Wave with you.',
  },
  {
    id: 'selected',
    title: 'Only Selected Friends',
    description:
      'Manually choose which accepted friends are allowed to send touches.',
  },
  {
    id: 'nobody',
    title: 'Nobody',
    description:
      'Pause all incoming sessions without removing friendships.',
  },
];

export function PrivacySettingsScreen({
  themeId,
  privacyMode,
  onSelectPrivacyMode,
  onBack,
  onOpenAddFriends,
}) {
  const theme = THEMES[themeId] || THEMES.coastal;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  return (
    <AtmosphericBackground theme={theme}>
      <ScreenHeader
        title="Privacy"
        subtitle="Incoming touch permissions"
        onBack={onBack}
        theme={theme}
      />

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingHorizontal: horizontalPad },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.questionTitle, { color: theme.textPrimary }]}>
          Who can send me touches?
        </Text>
        <Text style={[styles.questionSub, { color: theme.textSecondary }]}>
          Enforced on the backend for every incoming session (Firebase sync pending).
        </Text>

        <View style={[styles.optionsList, { borderTopColor: theme.border }]}>
          {PRIVACY_OPTIONS.map((option) => {
            const selected = privacyMode === option.id;
            return (
              <Pressable
                key={option.id}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                onPress={() => {
                  triggerSelectionTick();
                  onSelectPrivacyMode(option.id);
                }}
                style={({ pressed }) => [
                  styles.optionRow,
                  {
                    borderBottomColor: theme.border,
                    backgroundColor: selected
                      ? theme.surfaceTinted
                      : pressed
                        ? theme.accentSoft
                        : 'transparent',
                  },
                ]}
              >
                <View
                  style={[
                    styles.radioCircle,
                    {
                      borderColor: selected
                        ? theme.primary
                        : theme.borderStrong,
                      backgroundColor: selected
                        ? theme.primary
                        : theme.surface,
                    },
                  ]}
                >
                  {selected ? (
                    <CheckIcon color={theme.textOnPrimary} size={12} />
                  ) : null}
                </View>

                <View style={styles.optionText}>
                  <Text
                    style={[
                      styles.optionTitle,
                      {
                        color: selected ? theme.primary : theme.textPrimary,
                      },
                    ]}
                  >
                    {option.title}
                  </Text>
                  <Text
                    style={[styles.optionDesc, { color: theme.textSecondary }]}
                  >
                    {option.description}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>

        {privacyMode === 'selected' ? (
          <View
            style={[
              styles.selectedPanel,
              {
                backgroundColor: theme.surface,
                borderColor: theme.border,
              },
            ]}
          >
            <Text style={[styles.selectedTitle, { color: theme.textPrimary }]}>
              Selected Friends Allowlist
            </Text>
            <Text style={[styles.selectedBody, { color: theme.textSecondary }]}>
              0 accepted friends synced yet (Backend Pending).
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={onOpenAddFriends}
              style={({ pressed }) => [
                styles.addFriendsBtn,
                {
                  borderColor: theme.primary,
                  backgroundColor: pressed ? theme.surfaceTinted : 'transparent',
                },
              ]}
            >
              <Text style={[styles.addFriendsText, { color: theme.primary }]}>
                Add Friends
              </Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>
    </AtmosphericBackground>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingTop: SPACING.lg,
    paddingBottom: 36,
  },
  questionTitle: {
    fontSize: 19,
    fontWeight: '700',
  },
  questionSub: {
    marginTop: 6,
    fontSize: 13,
    lineHeight: 19,
  },
  optionsList: {
    marginTop: SPACING.lg,
    borderTopWidth: 1,
  },
  optionRow: {
    paddingHorizontal: 10,
    paddingVertical: 16,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  radioCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  optionText: {
    flex: 1,
  },
  optionTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  optionDesc: {
    marginTop: 3,
    fontSize: 12,
    lineHeight: 18,
  },
  selectedPanel: {
    marginTop: SPACING.lg,
    padding: 14,
    borderRadius: RADII.md,
    borderWidth: 1,
  },
  selectedTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  selectedBody: {
    marginTop: 4,
    fontSize: 12,
    lineHeight: 18,
  },
  addFriendsBtn: {
    marginTop: 12,
    minHeight: 42,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addFriendsText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
