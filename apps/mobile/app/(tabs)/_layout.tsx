import { Tabs } from 'expo-router';
import { colors } from '../../src/theme/tokens';

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{
      headerShown: false,
      tabBarActiveTintColor: colors.text,
      tabBarInactiveTintColor: colors.textSubtle,
      tabBarStyle: {
        backgroundColor: colors.surface,
        borderTopColor: colors.border,
        height: 62,
        paddingTop: 7,
        paddingBottom: 7,
      },
      tabBarLabelStyle: { fontSize: 10, fontWeight: '600' },
    }}>
      <Tabs.Screen name="index" options={{ title: 'Social', tabBarLabel: 'Social', tabBarIcon: () => null }} />
      <Tabs.Screen name="events" options={{ title: 'Eventos', tabBarLabel: 'Eventos', tabBarIcon: () => null }} />
      <Tabs.Screen name="couple" options={{ title: 'Pareja', tabBarLabel: 'Pareja', tabBarIcon: () => null }} />
      <Tabs.Screen name="circles" options={{ title: 'Círculos', tabBarLabel: 'Círculos', tabBarIcon: () => null }} />
      <Tabs.Screen name="audio" options={{ title: 'Audio', tabBarLabel: 'Audio', tabBarIcon: () => null }} />
    </Tabs>
  );
}
