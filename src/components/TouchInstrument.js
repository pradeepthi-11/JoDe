import { useEffect, useRef } from 'react';
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { IrritateWaveIcon } from './AppIcons';

export function TouchInstrument({
  theme,
  isActive,
  disabled,
  rhythmLabel,
  elapsedText,
  pressSignal,
  onPress,
}) {
  const { width, height } = useWindowDimensions();
  const scaleFactor = width < 360 || height < 700 ? 0.88 : 1;
  const stageSize = Math.round(224 * scaleFactor);
  const coreSize = Math.round(168 * scaleFactor);
  const haloSize = Math.round(196 * scaleFactor);

  const pressScale = useRef(new Animated.Value(1)).current;
  const rippleOne = useRef(new Animated.Value(0)).current;
  const rippleTwo = useRef(new Animated.Value(0)).current;
  const breathe = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (pressSignal === 0) return;
    rippleOne.setValue(0);
    rippleTwo.setValue(0);

    Animated.parallel([
      Animated.timing(rippleOne, {
        toValue: 1,
        duration: 560,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.sequence([
        Animated.delay(95),
        Animated.timing(rippleTwo, {
          toValue: 1,
          duration: 640,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]),
    ]).start();
  }, [pressSignal, rippleOne, rippleTwo]);

  useEffect(() => {
    if (!isActive) {
      breathe.stopAnimation();
      breathe.setValue(0);
      return;
    }

    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breathe, {
          toValue: 1,
          duration: 850,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(breathe, {
          toValue: 0,
          duration: 850,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ])
    );

    loop.start();
    return () => loop.stop();
  }, [isActive, breathe]);

  const handlePressIn = () => {
    Animated.spring(pressScale, {
      toValue: 0.94,
      speed: 38,
      bounciness: 4,
      useNativeDriver: true,
    }).start();
  };

  const handlePressOut = () => {
    Animated.spring(pressScale, {
      toValue: 1,
      speed: 22,
      bounciness: 7,
      useNativeDriver: true,
    }).start();
  };

  const r1Scale = rippleOne.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.34],
  });
  const r1Opacity = rippleOne.interpolate({
    inputRange: [0, 0.25, 1],
    outputRange: [0.55, 0.32, 0],
  });

  const r2Scale = rippleTwo.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.48],
  });
  const r2Opacity = rippleTwo.interpolate({
    inputRange: [0, 0.25, 1],
    outputRange: [0.4, 0.2, 0],
  });

  const breatheScale = breathe.interpolate({
    inputRange: [0, 1],
    outputRange: [1.03, 1.24],
  });
  const breatheOpacity = breathe.interpolate({
    inputRange: [0, 1],
    outputRange: [0.5, 0.14],
  });

  const centerTitle = isActive ? 'STOP' : 'TOUCH';
  const centerSub = isActive ? `${rhythmLabel} • ${elapsedText}` : rhythmLabel;

  return (
    <View style={[styles.stage, { width: stageSize, height: stageSize }]}>
      {/* Soft sunlit outer water halo */}
      <View
        pointerEvents="none"
        style={[
          styles.outerHalo,
          {
            width: haloSize,
            height: haloSize,
            borderRadius: haloSize / 2,
            borderColor: theme.ringInner,
            backgroundColor: theme.ringOuter,
          },
        ]}
      />

      {/* Continuous wave breathing ring */}
      {isActive ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.rippleCircle,
            {
              width: coreSize,
              height: coreSize,
              borderRadius: coreSize / 2,
              borderColor: theme.secondary,
              backgroundColor: theme.ringOuter,
              opacity: breatheOpacity,
              transform: [{ scale: breatheScale }],
            },
          ]}
        />
      ) : null}

      {/* Press water ripples */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.rippleCircle,
          {
            width: coreSize,
            height: coreSize,
            borderRadius: coreSize / 2,
            borderColor: theme.secondary,
            opacity: r1Opacity,
            transform: [{ scale: r1Scale }],
          },
        ]}
      />
      <Animated.View
        pointerEvents="none"
        style={[
          styles.rippleCircle,
          {
            width: coreSize,
            height: coreSize,
            borderRadius: coreSize / 2,
            borderColor: theme.primary,
            opacity: r2Opacity,
            transform: [{ scale: r2Scale }],
          },
        ]}
      />

      {/* Perfectly Circular Primary Button */}
      <Animated.View style={{ transform: [{ scale: pressScale }] }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            isActive
              ? 'Stop continuous vibration session'
              : 'Send touch wave'
          }
          disabled={disabled}
          onPress={onPress}
          onPressIn={handlePressIn}
          onPressOut={handlePressOut}
          style={({ pressed }) => [
            styles.circleButton,
            {
              width: coreSize,
              height: coreSize,
              borderRadius: coreSize / 2,
              backgroundColor: isActive
                ? theme.danger
                : pressed
                  ? theme.primaryPressed
                  : theme.primary,
              opacity: disabled ? 0.5 : 1,
            },
          ]}
        >
          {/* Delicate inner sunlit specular ring */}
          <View
            pointerEvents="none"
            style={[
              styles.innerSpecRing,
              {
                width: coreSize - 14,
                height: coreSize - 14,
                borderRadius: (coreSize - 14) / 2,
              },
            ]}
          />

          <View style={styles.iconWrap}>
            <IrritateWaveIcon
              color={theme.textOnPrimary}
              accentColor={theme.textOnPrimary}
              size={30}
            />
          </View>

          <Text style={[styles.mainLabel, { color: theme.textOnPrimary }]}>
            {centerTitle}
          </Text>

          <Text
            style={[
              styles.subLabel,
              { color: theme.textOnPrimary },
              isActive && styles.tabularNums,
            ]}
            numberOfLines={1}
          >
            {centerSub}
          </Text>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
  outerHalo: {
    position: 'absolute',
    borderWidth: 1,
  },
  rippleCircle: {
    position: 'absolute',
    borderWidth: 1.6,
  },
  circleButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    elevation: 4,
    shadowColor: '#182423',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 12,
  },
  innerSpecRing: {
    position: 'absolute',
    borderWidth: 1.4,
    borderColor: 'rgba(255, 255, 255, 0.42)',
  },
  iconWrap: {
    marginBottom: 8,
  },
  mainLabel: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: 1.6,
  },
  subLabel: {
    marginTop: 4,
    fontSize: 12,
    fontWeight: '500',
    opacity: 0.9,
  },
  tabularNums: {
    fontVariant: ['tabular-nums'],
  },
});
