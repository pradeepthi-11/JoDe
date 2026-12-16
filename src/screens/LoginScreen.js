import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { RADII, SPACING, THEMES, TYPOGRAPHY } from '../constants/themes';
import {
  isValidEmail,
  mapAuthError,
  resetPasswordForEmail,
  signInWithEmail,
} from '../services/authService';
import { triggerSelectionTick } from '../services/vibrationService';
import {
  EyeIcon,
  EyeOffIcon,
  GoogleGIcon,
  IrritateWaveIcon,
} from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';

const THEME_CYCLE = ['ocean', 'sunset', 'coastal'];

export function LoginScreen({ themeId, onCycleTheme, onNavigateToSignup }) {
  const theme = THEMES[themeId] || THEMES.ocean;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  const passwordInputRef = useRef(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [infoMessage, setInfoMessage] = useState('');

  const topInset =
    Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 12 : 54;

  const handleThemeCycle = () => {
    if (!onCycleTheme) return;
    triggerSelectionTick();
    const idx = THEME_CYCLE.indexOf(theme.id);
    const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
    onCycleTheme(next);
  };

  const handleSignIn = async () => {
    if (submitting || resetting) return;
    setErrorMessage('');
    setInfoMessage('');

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setErrorMessage('Please enter your email address.');
      return;
    }
    if (!isValidEmail(trimmedEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      await signInWithEmail(trimmedEmail, password);
    } catch (error) {
      setErrorMessage(mapAuthError(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotPassword = async () => {
    if (submitting || resetting) return;
    setErrorMessage('');
    setInfoMessage('');

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setErrorMessage('Enter your email address above to receive a reset link.');
      return;
    }
    if (!isValidEmail(trimmedEmail)) {
      setErrorMessage('Please enter a valid email address first.');
      return;
    }

    setResetting(true);
    try {
      await resetPasswordForEmail(trimmedEmail);
      setInfoMessage(`Password reset email sent to ${trimmedEmail}.`);
    } catch (error) {
      setErrorMessage(mapAuthError(error));
    } finally {
      setResetting(false);
    }
  };

  const handleGooglePress = () => {
    triggerSelectionTick();
    setErrorMessage('');
    setInfoMessage(
      'Google Sign-In is not configured yet. Please sign in with email and password.'
    );
  };

  return (
    <AtmosphericBackground theme={theme}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={[
            styles.scrollContent,
            { paddingTop: topInset, paddingHorizontal: horizontalPad },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Quiet Theme Switcher */}
          <View style={styles.topRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Switch color theme"
              onPress={handleThemeCycle}
              style={({ pressed }) => [
                styles.themePill,
                {
                  backgroundColor: theme.surfaceSolid,
                  borderColor: theme.border,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <View
                style={[styles.themeDot, { backgroundColor: theme.primary }]}
              />
              <Text style={[styles.themeLabel, { color: theme.textSecondary }]}>
                {theme.label}
              </Text>
            </Pressable>
          </View>

          {/* Brand Header */}
          <View style={styles.brandHeader}>
            <View
              style={[styles.logoCircle, { backgroundColor: theme.primary }]}
            >
              <IrritateWaveIcon
                color={theme.textOnPrimary}
                accentColor={theme.textOnPrimary}
                size={26}
              />
            </View>
            <Text style={[styles.brandName, { color: theme.textPrimary }]}>
              JoDe
            </Text>
            <Text style={[styles.welcomeText, { color: theme.textSecondary }]}>
              Welcome back. Sign in to send continuous touches across any distance.
            </Text>
          </View>

          {/* Email Field */}
          <View style={styles.form}>
            <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
              EMAIL ADDRESS
            </Text>
            <TextInput
              value={email}
              onChangeText={(text) => {
                setEmail(text);
                if (errorMessage) setErrorMessage('');
              }}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              returnKeyType="next"
              onSubmitEditing={() => passwordInputRef.current?.focus()}
              placeholder="you@example.com"
              placeholderTextColor={theme.textMuted}
              editable={!submitting && !resetting}
              style={[
                styles.input,
                {
                  color: theme.textPrimary,
                  backgroundColor: theme.surfaceSolid,
                  borderColor: theme.border,
                },
              ]}
            />

            {/* Password Label + Forgot Password */}
            <View style={styles.passwordLabelRow}>
              <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
                PASSWORD
              </Text>
              <Pressable
                accessibilityRole="button"
                disabled={submitting || resetting}
                onPress={handleForgotPassword}
              >
                <Text style={[styles.forgotText, { color: theme.primary }]}>
                  {resetting ? 'Sending...' : 'Forgot password?'}
                </Text>
              </Pressable>
            </View>

            <View
              style={[
                styles.passwordRow,
                {
                  backgroundColor: theme.surfaceSolid,
                  borderColor: theme.border,
                },
              ]}
            >
              <TextInput
                ref={passwordInputRef}
                value={password}
                onChangeText={(text) => {
                  setPassword(text);
                  if (errorMessage) setErrorMessage('');
                }}
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="password"
                returnKeyType="done"
                onSubmitEditing={handleSignIn}
                placeholder="Enter your password"
                placeholderTextColor={theme.textMuted}
                editable={!submitting && !resetting}
                style={[styles.passwordInput, { color: theme.textPrimary }]}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  showPassword ? 'Hide password' : 'Show password'
                }
                onPress={() => setShowPassword((prev) => !prev)}
                style={styles.eyeButton}
              >
                {showPassword ? (
                  <EyeOffIcon color={theme.textSecondary} size={19} />
                ) : (
                  <EyeIcon color={theme.textSecondary} size={19} />
                )}
              </Pressable>
            </View>

            {/* Error or Info Banner */}
            {errorMessage ? (
              <View
                style={[
                  styles.banner,
                  {
                    backgroundColor: theme.dangerSoft,
                    borderColor: theme.danger,
                  },
                ]}
              >
                <Text style={[styles.bannerText, { color: theme.danger }]}>
                  {errorMessage}
                </Text>
              </View>
            ) : null}

            {infoMessage ? (
              <View
                style={[
                  styles.banner,
                  {
                    backgroundColor: theme.surfaceTinted,
                    borderColor: theme.primary,
                  },
                ]}
              >
                <Text style={[styles.bannerText, { color: theme.primary }]}>
                  {infoMessage}
                </Text>
              </View>
            ) : null}

            {/* Primary Sign In CTA */}
            <Pressable
              accessibilityRole="button"
              disabled={submitting || resetting}
              onPress={handleSignIn}
              style={({ pressed }) => [
                styles.primaryButton,
                {
                  backgroundColor: pressed
                    ? theme.primaryPressed
                    : theme.primary,
                  opacity: submitting || resetting ? 0.72 : 1,
                },
              ]}
            >
              {submitting ? (
                <ActivityIndicator size="small" color={theme.textOnPrimary} />
              ) : (
                <Text
                  style={[
                    styles.primaryButtonText,
                    { color: theme.textOnPrimary },
                  ]}
                >
                  Sign In
                </Text>
              )}
            </Pressable>

            <View style={styles.dividerRow}>
              <View
                style={[styles.dividerLine, { backgroundColor: theme.border }]}
              />
              <Text style={[styles.dividerLabel, { color: theme.textMuted }]}>
                or
              </Text>
              <View
                style={[styles.dividerLine, { backgroundColor: theme.border }]}
              />
            </View>

            {/* Continue with Google (UI Preparation Only) */}
            <Pressable
              accessibilityRole="button"
              disabled={submitting || resetting}
              onPress={handleGooglePress}
              style={({ pressed }) => [
                styles.googleButton,
                {
                  backgroundColor: pressed
                    ? theme.surfaceTinted
                    : theme.surfaceSolid,
                  borderColor: theme.borderStrong,
                },
              ]}
            >
              <GoogleGIcon color={theme.textPrimary} size={16} />
              <Text
                style={[styles.googleButtonText, { color: theme.textPrimary }]}
              >
                Continue with Google
              </Text>
            </Pressable>
          </View>

          {/* Footer Navigation to Signup */}
          <View style={styles.footer}>
            <Text style={[styles.footerPrompt, { color: theme.textSecondary }]}>
              New to JoDe?{' '}
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={submitting || resetting}
              onPress={onNavigateToSignup}
              style={styles.footerLinkBtn}
            >
              <Text style={[styles.footerLink, { color: theme.primary }]}>
                Create Account
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </AtmosphericBackground>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    paddingBottom: 32,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  themePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  themeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  themeLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  brandHeader: {
    marginTop: 22,
    alignItems: 'center',
  },
  logoCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandName: {
    ...TYPOGRAPHY.brand,
    fontSize: 26,
    marginTop: 12,
  },
  welcomeText: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    paddingHorizontal: 12,
  },
  form: {
    marginTop: 28,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    marginBottom: 8,
  },
  input: {
    minHeight: 50,
    paddingHorizontal: 15,
    paddingVertical: 12,
    borderRadius: RADII.md,
    borderWidth: 1,
    fontSize: 15,
    marginBottom: 16,
  },
  passwordLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  forgotText: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 8,
  },
  passwordRow: {
    minHeight: 50,
    paddingLeft: 15,
    paddingRight: 6,
    borderRadius: RADII.md,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  passwordInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 12,
  },
  eyeButton: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  banner: {
    marginTop: 14,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: RADII.sm,
    borderWidth: 1,
  },
  bannerText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  primaryButton: {
    marginTop: 22,
    minHeight: 50,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
  },
  dividerRow: {
    marginVertical: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  dividerLine: {
    flex: 1,
    height: 1,
  },
  dividerLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  googleButton: {
    minHeight: 48,
    borderRadius: RADII.pill,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  googleButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  footer: {
    marginTop: 26,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerPrompt: {
    fontSize: 14,
  },
  footerLinkBtn: {
    minHeight: 36,
    justifyContent: 'center',
  },
  footerLink: {
    fontSize: 14,
    fontWeight: '700',
  },
});
