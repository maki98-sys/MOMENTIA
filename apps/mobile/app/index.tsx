import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { AuthScreen } from '../src/components/auth-screen';
import { signInWithEmail } from '../src/auth/firebase-auth';
import { tokenStore } from '../src/auth/token-store';
import { colors } from '../src/theme/tokens';

export default function SignInScreen() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    void tokenStore.get().then(token => {
      if (active && token) router.replace('/(tabs)');
    }).finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, []);

  if (!ready) return <View style={styles.loading}><ActivityIndicator color={colors.accent} /></View>;
  return <AuthScreen mode="sign-in" onSubmit={async (email, password) => {
    await signInWithEmail(email, password);
    router.replace('/(tabs)');
  }} />;
}

const styles = StyleSheet.create({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
});
