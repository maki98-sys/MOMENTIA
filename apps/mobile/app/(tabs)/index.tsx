import { Link } from 'expo-router';
import { Pressable, StyleSheet, Text } from 'react-native';
import { CachedSocialFeed } from '../../src/components/cached-social-feed';

export default function SocialScreen() {
  return (
    <>
      <CachedSocialFeed />
      <Link href="/capture" asChild>
        <Pressable style={styles.captureButton}>
          <Text style={styles.captureText}>＋  Capturar un recuerdo</Text>
        </Pressable>
      </Link>
    </>
  );
}

const styles = StyleSheet.create({
  captureButton: {
    position: 'absolute',
    bottom: 22,
    alignSelf: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 13,
    paddingVertical: 15,
    paddingHorizontal: 22,
    alignItems: 'center',
  },
  captureText: { color: '#10131A', fontWeight: '800' },
});
