import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SPACING } from '../constants/themes';

export function OptionChipGroup({
  label,
  options,
  selectedId,
  onSelect,
  theme,
  disabled = false,
}) {
  return (
    <View style={[styles.section, { opacity: disabled ? 0.5 : 1 }]}>
      {label ? (
        <Text style={[styles.label, { color: theme.textMuted }]}>{label}</Text>
      ) : null}

      <View style={styles.rowWrap}>
        {options.map((option) => {
          const isSelected = option.id === selectedId;
          return (
            <Pressable
              key={option.id}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected, disabled }}
              disabled={disabled}
              onPress={() => onSelect(option)}
              style={({ pressed }) => [
                styles.segment,
                {
                  backgroundColor: isSelected
                    ? theme.primary
                    : pressed
                      ? theme.surfaceTinted
                      : theme.surface,
                  borderColor: isSelected ? theme.primary : theme.border,
                },
              ]}
            >
              <Text
                style={[
                  styles.segmentTitle,
                  {
                    color: isSelected
                      ? theme.textOnPrimary
                      : theme.textPrimary,
                    fontWeight: isSelected ? '700' : '500',
                  },
                ]}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    marginTop: SPACING.md,
  },
  label: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  rowWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  segment: {
    minHeight: 42,
    paddingHorizontal: 15,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: 'center',
  },
  segmentTitle: {
    fontSize: 13,
  },
});
