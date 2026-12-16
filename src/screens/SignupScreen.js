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
  signUpWithEmail,
} from '../services/authService';
import { triggerSelectionTick } from '../services/vibrationService';
import {
  JODE_ID_MAX_LENGTH,
  validateJoDeIdFormat,
} from '../utils/joDeIdRules';
import {
  BackChevronIcon,
  EyeIcon,
  EyeOffIcon,
  GoogleGIcon,
  IrritateWaveIcon,
} from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';

const MIN_PASSWORD_LENGTH = 6;

export function SignupScreen({
  themeId,
  onNavigateToLogin,
  onBeforeSignup,
  onAccountCreated,
  onSignupFailed,
}) {
  const theme = THEMES[themeId] || THEMES.ocean;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  const emailRef = useRef(null);
  const joDeIdRef = useRef(null);
  const passwordRef = useRef(null);
  const confirmPasswordRef = useRef(null);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [desiredJoDeId, setDesiredJoDeId] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [infoMessage, setInfoMessage] = useState('');

  const topInset =
    Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 12 : 54;

  const handleCreateAccount = async () => {
    if (submitting) return;
    setErrorMessage('');
    setInfoMessage('');

    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();
    const idCheck = validateJoDeIdFormat(desiredJoDeId);

    if (!trimmedName) {
      setErrorMessage('Please enter your full name.');
      return;
    }
    if (!trimmedEmail) {
      setErrorMessage('Please enter your email address.');
      return;
    }
    if (!isValidEmail(trimmedEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (!idCheck.valid) {
      setErrorMessage(idCheck.error);
      return;
    }
    if (!password) {
      setErrorMessage('Please create a password.');
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setErrorMessage(
        `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`
      );
      return;
    }
    if (!confirmPassword) {
      setErrorMessage('Please confirm your password.');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    if (onBeforeSignup) {
      onBeforeSignup({
        fullName: trimmedName,
        desiredJoDeId: idCheck.normalized,
      });
    }
    try {
      const createdUser = await signUpWithEmail({
        fullName: trimmedName,
        email: trimmedEmail,
        password,
      });
      if (onAccountCreated) {
        onAccountCreated(createdUser, idCheck.normalized, trimmedName);
      }
    } catch (error) {
      if (onSignupFailed) {
        onSignupFailed();
      }
      setErrorMessage(mapAuthError(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleGooglePress = () => {
    triggerSelectionTick();
    setErrorMessage('');
    setInfoMessage(
      'Google Sign-In is not configured yet. Please create an account with email and password.'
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
          {/* Back to Login */}
          <View style={styles.topRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to Sign In"
              disabled={submitting}
              onPress={onNavigateToLogin}
              style={({ pressed }) => [
                styles.backBtn,
                {
                  backgroundColor: pressed
                    ? theme.surfaceTinted
                    : theme.surfaceSolid,
                  borderColor: theme.border,
                },
              ]}
            >
              <BackChevronIcon color={theme.textPrimary} size={18} />
            </Pressable>
          </View>

          {/* Header */}
          <View style={styles.header}>
            <View
              style={[styles.logoCircle, { backgroundColor: theme.primary }]}
            >
              <IrritateWaveIcon
                color={theme.textOnPrimary}
                accentColor={theme.textOnPrimary}
                size={22}
              />
            </View>
            <View style={styles.headerText}>
              <Text style={[styles.title, { color: theme.textPrimary }]}>
                Create JoDe Account
              </Text>
              <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
                A little touch. Across any distance.
              </Text>
            </View>
          </View>

          {/* Signup Form */}
          <View style={styles.form}>
            <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
              FULL NAME
            </Text>
            <TextInput
              value={fullName}
              onChangeText={(text) => {
                setFullName(text);
                if (errorMessage) setErrorMessage('');
              }}
              autoCapitalize="words"
              autoComplete="name"
              returnKeyType="next"
              onSubmitEditing={() => emailRef.current?.focus()}
              placeholder="Your full name"
              placeholderTextColor={theme.textMuted}
              editable={!submitting}
              style={[
                styles.input,
                {
                  color: theme.textPrimary,
                  backgroundColor: theme.surfaceSolid,
                  borderColor: theme.border,
                },
              ]}
            />

            <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
              EMAIL ADDRESS
            </Text>
            <TextInput
              ref={emailRef}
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
              onSubmitEditing={() => joDeIdRef.current?.focus()}
              placeholder="you@example.com"
              placeholderTextColor={theme.textMuted}
              editable={!submitting}
              style={[
                styles.input,
                {
                  color: theme.textPrimary,
                  backgroundColor: theme.surfaceSolid,
                  borderColor: theme.border,
                },
              ]}
            />

            <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
              DESIRED JoDe ID
            </Text>
            <View
              style={[
                styles.idRow,
                {
                  backgroundColor: theme.surfaceSolid,
                  borderColor: theme.border,
                },
              ]}
            >
              <Text style={[styles.atPrefix, { color: theme.textMuted }]}>
                @
              </Text>
              <TextInput
                ref={joDeIdRef}
                value={desiredJoDeId}
                onChangeText={(text) => {
                  setDesiredJoDeId(text);
                  if (errorMessage) setErrorMessage('');
                }}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={JODE_ID_MAX_LENGTH}
                returnKeyType="next"
                onSubmitEditing={() => passwordRef.current?.focus()}
                placeholder="4-20 lowercase, numbers, _"
                placeholderTextColor={theme.textMuted}
                editable={!submitting}
                style={[styles.idInput, { color: theme.textPrimary }]}
              />
            </View>
            <Text style={[styles.idHint, { color: theme.textSecondary }]}>
              Availability is verified after account creation.
            </Text>

            <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
              PASSWORD
            </Text>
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
                ref={passwordRef}
                value={password}
                onChangeText={(text) => {
                  setPassword(text);
                  if (errorMessage) setErrorMessage('');
                }}
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="new-password"
                returnKeyType="next"
                onSubmitEditing={() => confirmPasswordRef.current?.focus()}
                placeholder="At least 6 characters"
                placeholderTextColor={theme.textMuted}
                editable={!submitting}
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

            <Text
              style={[
                styles.fieldLabel,
                { color: theme.textMuted, marginTop: 16 },
              ]}
            >
              CONFIRM PASSWORD
            </Text>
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
                ref={confirmPasswordRef}
                value={confirmPassword}
                onChangeText={(text) => {
                  setConfirmPassword(text);
                  if (errorMessage) setErrorMessage('');
                }}
                secureTextEntry={!showConfirmPassword}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="new-password"
                returnKeyType="done"
                onSubmitEditing={handleCreateAccount}
                placeholder="Re-enter your password"
                placeholderTextColor={theme.textMuted}
                editable={!submitting}
                style={[styles.passwordInput, { color: theme.textPrimary }]}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  showConfirmPassword
                    ? 'Hide confirm password'
                    : 'Show confirm password'
                }
                onPress={() => setShowConfirmPassword((prev) => !prev)}
                style={styles.eyeButton}
              >
                {showConfirmPassword ? (
                  <EyeOffIcon color={theme.textSecondary} size={19} />
                ) : (
                  <EyeIcon color={theme.textSecondary} size={19} />
                )}
              </Pressable>
            </View>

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

            <Pressable
              accessibilityRole="button"
              disabled={submitting}
              onPress={handleCreateAccount}
              style={({ pressed }) => [
                styles.primaryButton,
                {
                  backgroundColor: pressed
                    ? theme.primaryPressed
                    : theme.primary,
                  opacity: submitting ? 0.72 : 1,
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
                  Create Account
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

            <Pressable
              accessibilityRole="button"
              disabled={submitting}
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

          <View style={styles.footer}>
            <Text style={[styles.footerPrompt, { color: theme.textSecondary }]}>
              Already have an account?{' '}
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={submitting}
              onPress={onNavigateToLogin}
              style={styles.footerLinkBtn}
            >
              <Text style={[styles.footerLink, { color: theme.primary }]}>
                Sign In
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
    alignItems: 'center',
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  header: {
    marginTop: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  logoCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerText: {
    flex: 1,
  },
  title: {
    ...TYPOGRAPHY.screenTitle,
    fontSize: 22,
  },
  subtitle: {
    marginTop: 2,
    fontSize: 13,
  },
  form: {
    marginTop: 24,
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
  idRow: {
    minHeight: 50,
    paddingHorizontal: 15,
    borderRadius: RADII.md,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  atPrefix: {
    fontSize: 16,
    fontWeight: '700',
  },
  idInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 12,
  },
  idHint: {
    marginTop: 6,
    marginBottom: 16,
    fontSize: 12,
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
    marginTop: 24,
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
