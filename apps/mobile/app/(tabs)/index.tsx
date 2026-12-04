import { Link } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CachedSocialFeed } from '../../src/components/cached-social-feed';

export default function SocialScreen() {
  return (
    <>
      <CachedSocialFeed />
      <View style={styles.actions}>
        <Link href="/compose" asChild>
          <Pressable style={styles.composeButton}>
            <Text style={styles.composeText}>＋ Publicar</Text>
          </Pressable>
        </Link>
        <Link href="/capture" asChild>
          <Pressable style={styles.captureButton}>
            <Text style={styles.captureText}>◎  Capturar</Text>
          </Pressable>
        </Link>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  actions: {
    position: 'absolute',
    bottom: 16,
    alignSelf: 'center',
    flexDirection: 'row',
    gap: 10,
  },
  composeButton: {
    backgroundColor: '#D6E4FF',
    borderRadius: 13,
    paddingVertical: 15,
    paddingHorizontal: 20,
    alignItems: 'center',
  },
  composeText: { color: '#10131A', fontWeight: '800' },
  captureButton: {
    backgroundColor: '#FFFFFF',
    borderRadius: 13,
    paddingVertical: 15,
    paddingHorizontal: 20,
    alignItems: 'center',
  },
  captureText: { color: '#10131A', fontWeight: '800' },
});
