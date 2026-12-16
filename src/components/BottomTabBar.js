import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  FriendsIcon,
  IrritateWaveIcon,
  ProfileIcon,
  RequestsIcon,
} from './AppIcons';

const TABS = [
  { id: 'touch', label: 'Irritate', Icon: IrritateWaveIcon },
  { id: 'friends', label: 'Friends', Icon: FriendsIcon },
  { id: 'requests', label: 'Requests', Icon: RequestsIcon },
  { id: 'profile', label: 'Profile', Icon: ProfileIcon },
];

export function BottomTabBar({ activeTab, onSelectTab, theme }) {
  return (
    <View
      style={[
        styles.bar,
        {
          backgroundColor: theme.navBg,
          borderTopColor: theme.border,
        },
      ]}
    >
      {TABS.map(({ id, label, Icon }) => {
        const active = activeTab === id;
        const color = active ? theme.primary : theme.textMuted;

        return (
          <Pressable
            key={id}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onSelectTab(id)}
            style={styles.tabItem}
          >
            <Icon color={color} accentColor={theme.secondary} size={20} />
            <Text
              style={[
                styles.tabLabel,
                { color, fontWeight: active ? '700' : '500' },
              ]}
            >
              {label}
            </Text>
            <View
              style={[
                styles.activeDot,
                {
                  backgroundColor: active ? theme.secondary : 'transparent',
                },
              ]}
            />
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    paddingTop: 10,
    paddingBottom: Platform.OS === 'ios' ? 22 : 10,
    paddingHorizontal: 10,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    gap: 4,
  },
  tabLabel: {
    fontSize: 11,
    letterSpacing: 0.2,
  },
  activeDot: {
    width: 14,
    height: 2.5,
    borderRadius: 2,
  },
});
