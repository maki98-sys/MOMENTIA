import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import 'react-native-gesture-handler';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as Notifications from 'expo-notifications';
import { tokenStore } from '../src/auth/token-store';
import { requiresMobileSession } from '../src/auth/route-policy';
import { startOfflineSyncOrchestrator } from '../src/storage/offline-sync-orchestrator';
import { colors } from '../src/theme/tokens';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

export default function RootLayout() {
  const segments = useSegments();
  const router = useRouter();
  const routeKey = segments.join('/');
  const needsSession = requiresMobileSession(segments);
  const [validatedRoute, setValidatedRoute] = useState<string | null>(null);

  useEffect(() => startOfflineSyncOrchestrator(), []);

  useEffect(() => {
    if (segments.length === 0) return;
    let active = true;
    let hasSession = false;
    void tokenStore.get()
      .then(token => {
        hasSession = Boolean(token);
        if (active && !hasSession && needsSession) router.replace('/');
      })
      .catch(() => {
        if (active && needsSession) router.replace('/');
      })
      .finally(() => {
        if (active && (!needsSession || hasSession)) setValidatedRoute(routeKey);
      });
    return () => { active = false; };
  }, [routeKey, router, needsSession]);

  const routePending = segments.length > 0 && validatedRoute !== routeKey;

  return (
    <>
      <StatusBar style="light" backgroundColor={colors.background} />
      {routePending ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}>
          <ActivityIndicator color={colors.accent} />
        </View>
      ) : (
        <Stack screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
        }} />
      )}
    </>
  );
}
