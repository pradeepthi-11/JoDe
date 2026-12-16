import { StyleSheet, View } from 'react-native';

/**
 * Custom concentric wave-ripple emblem for JoDe's Continuous Wave interaction.
 */
export function IrritateWaveIcon({ color, accentColor, size = 24 }) {
  const outer = size;
  const inner = Math.round(size * 0.62);
  const dot = Math.max(5, Math.round(size * 0.24));
  return (
    <View style={[styles.center, { width: outer, height: outer }]}>
      <View
        style={{
          width: outer,
          height: outer,
          borderRadius: outer / 2,
          borderWidth: 1.6,
          borderColor: accentColor || color,
          opacity: 0.65,
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: inner,
          height: inner,
          borderRadius: inner / 2,
          borderWidth: 1.8,
          borderColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: dot,
          height: dot,
          borderRadius: dot / 2,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function TouchSignalIcon({ color, size = 20 }) {
  return <IrritateWaveIcon color={color} size={size} />;
}

export function FriendsIcon({ color, size = 20 }) {
  const head = Math.round(size * 0.34);
  const bodyW = Math.round(size * 0.64);
  const bodyH = Math.round(size * 0.3);
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: head,
          height: head,
          borderRadius: head / 2,
          borderWidth: 1.7,
          borderColor: color,
          marginBottom: 2,
        }}
      />
      <View
        style={{
          width: bodyW,
          height: bodyH,
          borderTopLeftRadius: bodyW / 2,
          borderTopRightRadius: bodyW / 2,
          borderWidth: 1.7,
          borderBottomWidth: 0,
          borderColor: color,
        }}
      />
    </View>
  );
}

export function RequestsIcon({ color, size = 20 }) {
  const w = Math.round(size * 0.86);
  const h = Math.round(size * 0.68);
  return (
    <View
      style={[
        styles.center,
        {
          width: w,
          height: h,
          borderTopLeftRadius: 8,
          borderBottomRightRadius: 8,
          borderTopRightRadius: 3,
          borderBottomLeftRadius: 3,
          borderWidth: 1.7,
          borderColor: color,
        },
      ]}
    >
      <View
        style={{
          width: Math.round(w * 0.52),
          height: 1.7,
          backgroundColor: color,
          marginBottom: 3,
        }}
      />
      <View
        style={{
          width: Math.round(w * 0.34),
          height: 1.7,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function ProfileIcon({ color, size = 20 }) {
  const head = Math.round(size * 0.34);
  return (
    <View
      style={[
        styles.center,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: 1.7,
          borderColor: color,
        },
      ]}
    >
      <View
        style={{
          width: head,
          height: head,
          borderRadius: head / 2,
          backgroundColor: color,
          marginBottom: 1.5,
        }}
      />
      <View
        style={{
          width: Math.round(size * 0.48),
          height: 2.8,
          borderTopLeftRadius: 3,
          borderTopRightRadius: 3,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function BellIcon({ color, size = 18 }) {
  const bodyW = Math.round(size * 0.62);
  const bodyH = Math.round(size * 0.56);
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: bodyW,
          height: bodyH,
          borderTopLeftRadius: bodyW / 2,
          borderTopRightRadius: bodyW / 2,
          borderWidth: 1.7,
          borderColor: color,
        }}
      />
      <View
        style={{
          width: Math.round(size * 0.8),
          height: 1.7,
          backgroundColor: color,
          marginTop: -1,
        }}
      />
      <View
        style={{
          width: 4,
          height: 2.5,
          borderBottomLeftRadius: 2,
          borderBottomRightRadius: 2,
          backgroundColor: color,
          marginTop: 1,
        }}
      />
    </View>
  );
}

export function ShieldIcon({ color, size = 18 }) {
  const w = Math.round(size * 0.7);
  const h = Math.round(size * 0.8);
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: w,
          height: h,
          borderTopLeftRadius: 4,
          borderTopRightRadius: 4,
          borderBottomLeftRadius: w / 2,
          borderBottomRightRadius: w / 2,
          borderWidth: 1.7,
          borderColor: color,
        }}
      />
    </View>
  );
}

export function PaletteIcon({ color, size = 18 }) {
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: size * 0.84,
          height: size * 0.84,
          borderRadius: (size * 0.84) / 2,
          borderWidth: 1.7,
          borderColor: color,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <View
          style={{
            width: 5,
            height: 5,
            borderRadius: 2.5,
            backgroundColor: color,
          }}
        />
      </View>
    </View>
  );
}

export function SlidersIcon({ color, size = 18 }) {
  const lineW = Math.round(size * 0.82);
  return (
    <View
      style={[
        styles.center,
        { width: size, height: size, justifyContent: 'space-evenly' },
      ]}
    >
      <View style={{ width: lineW, height: 1.7, backgroundColor: color }}>
        <View
          style={{
            position: 'absolute',
            left: 3,
            top: -1.8,
            width: 5,
            height: 5,
            borderRadius: 2.5,
            backgroundColor: color,
          }}
        />
      </View>
      <View style={{ width: lineW, height: 1.7, backgroundColor: color }}>
        <View
          style={{
            position: 'absolute',
            right: 3,
            top: -1.8,
            width: 5,
            height: 5,
            borderRadius: 2.5,
            backgroundColor: color,
          }}
        />
      </View>
    </View>
  );
}

export function BackChevronIcon({ color, size = 18 }) {
  const arm = Math.round(size * 0.48);
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: arm,
          height: arm,
          borderLeftWidth: 1.9,
          borderBottomWidth: 1.9,
          borderColor: color,
          transform: [{ rotate: '45deg' }, { translateX: 2 }],
        }}
      />
    </View>
  );
}

export function ChevronRightIcon({ color, size = 16 }) {
  const arm = Math.round(size * 0.44);
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: arm,
          height: arm,
          borderTopWidth: 1.8,
          borderRightWidth: 1.8,
          borderColor: color,
          transform: [{ rotate: '45deg' }, { translateX: -1 }],
        }}
      />
    </View>
  );
}

export function SearchIcon({ color, size = 18 }) {
  const lens = Math.round(size * 0.64);
  return (
    <View style={{ width: size, height: size }}>
      <View
        style={{
          width: lens,
          height: lens,
          borderRadius: lens / 2,
          borderWidth: 1.7,
          borderColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          right: 2,
          bottom: 2,
          width: 6,
          height: 1.7,
          backgroundColor: color,
          transform: [{ rotate: '45deg' }],
        }}
      />
    </View>
  );
}

export function PlusIcon({ color, size = 16 }) {
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          position: 'absolute',
          width: size * 0.7,
          height: 1.8,
          borderRadius: 1,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: 1.8,
          height: size * 0.7,
          borderRadius: 1,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function CheckIcon({ color, size = 14 }) {
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: size * 0.62,
          height: size * 0.34,
          borderLeftWidth: 2,
          borderBottomWidth: 2,
          borderColor: color,
          transform: [{ rotate: '-45deg' }, { translateY: -1 }],
        }}
      />
    </View>
  );
}

export function EyeIcon({ color, size = 18 }) {
  const outerW = Math.round(size * 0.95);
  const outerH = Math.round(size * 0.56);
  const pupil = Math.max(5, Math.round(size * 0.28));
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={[
          styles.center,
          {
            width: outerW,
            height: outerH,
            borderRadius: outerH / 2,
            borderWidth: 1.6,
            borderColor: color,
          },
        ]}
      >
        <View
          style={{
            width: pupil,
            height: pupil,
            borderRadius: pupil / 2,
            backgroundColor: color,
          }}
        />
      </View>
    </View>
  );
}

export function EyeOffIcon({ color, size = 18 }) {
  const outerW = Math.round(size * 0.95);
  const outerH = Math.round(size * 0.56);
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: outerW,
          height: outerH,
          borderRadius: outerH / 2,
          borderWidth: 1.6,
          borderColor: color,
          opacity: 0.65,
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: Math.round(size * 0.92),
          height: 1.7,
          borderRadius: 1,
          backgroundColor: color,
          transform: [{ rotate: '-35deg' }],
        }}
      />
    </View>
  );
}

export function GoogleGIcon({ color, size = 16 }) {
  const ring = size;
  return (
    <View
      style={[
        styles.center,
        {
          width: ring,
          height: ring,
          borderRadius: ring / 2,
          borderWidth: 2,
          borderColor: color,
          borderRightColor: 'transparent',
        },
      ]}
    >
      <View
        style={{
          position: 'absolute',
          right: -1,
          width: Math.round(ring * 0.48),
          height: 2,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function RefreshIcon({ color, size = 18 }) {
  const ring = Math.round(size * 0.84);
  const stroke = 1.8;
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: ring,
          height: ring,
          borderRadius: ring / 2,
          borderWidth: stroke,
          borderColor: color,
          borderTopColor: 'transparent',
          transform: [{ rotate: '35deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          top: Math.max(1, Math.round(size * 0.14)),
          right: Math.max(1, Math.round(size * 0.14)),
          width: 5,
          height: 5,
          borderTopWidth: stroke,
          borderRightWidth: stroke,
          borderColor: color,
          transform: [{ rotate: '10deg' }],
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
