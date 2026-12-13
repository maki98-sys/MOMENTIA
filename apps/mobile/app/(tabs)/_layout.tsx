import { Tabs } from 'expo-router';
import { Text } from 'react-native';
import { colors } from '../../src/theme/tokens';

export default function TabsLayout() {
  return (
    <Tabs initialRouteName="events" screenOptions={{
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
      <Tabs.Screen name="events" options={{ title: 'Eventos', tabBarLabel: 'Eventos', tabBarIcon: ({ color }) => <Text style={{ color, fontSize: 18 }}>▦</Text> }} />
      <Tabs.Screen name="audio" options={{ title: 'Social Audio', tabBarLabel: 'Social Audio', tabBarIcon: ({ color }) => <Text style={{ color, fontSize: 18 }}>♫</Text> }} />
      <Tabs.Screen name="digital-album" options={{ title: 'Álbum Digital', tabBarLabel: 'Álbum Digital', tabBarIcon: ({ color }) => <Text style={{ color, fontSize: 18 }}>▤</Text> }} />
      {/* V2 screens remain in the codebase but are not part of V1 navigation. */}
      <Tabs.Screen name="index" options={{ href: null }} />
      <Tabs.Screen name="couple" options={{ href: null }} />
      <Tabs.Screen name="circles" options={{ href: null }} />
    </Tabs>
  );
}
