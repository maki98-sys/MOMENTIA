import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '../api/client';
import { tokenStore } from '../auth/token-store';
import { env } from '../config/env';

type AssetDetails = {
  id: string;
  status: string;
  width: number | null;
  height: number | null;
  variants: Array<{ variant_type: string; mime_type: string; width: number | null; height: number | null }>;
};

export function ProtectedFeedMedia({ assetId }: { assetId: string }) {
  const [source, setSource] = useState<{ uri: string; headers: { Authorization: string } } | null>(null);
  const [aspectRatio, setAspectRatio] = useState(4 / 3);
  const [message, setMessage] = useState('Cargando fotografía…');

  useEffect(() => {
    let active = true;
    setSource(null);
    setMessage('Cargando fotografía…');

    void (async () => {
      try {
        // API metadata enforces ownership, audience, block and membership rules.
        const asset = await apiRequest<AssetDetails>(`/media/assets/${encodeURIComponent(assetId)}`);
        if (asset.status !== 'ready') throw new Error('La fotografía todavía no está disponible.');
        const display = asset.variants?.find(variant => variant.variant_type === 'display');
        if (!display) throw new Error('La versión optimizada aún no está disponible.');

        const token = await tokenStore.get();
        if (!token) throw new Error('Inicia sesión para ver esta fotografía.');
        if (!active) return;

        const width = Number(display.width || asset.width);
        const height = Number(display.height || asset.height);
        if (width > 0 && height > 0) setAspectRatio(width / height);
        setSource({
          uri: `${env.apiUrl}/media/assets/${encodeURIComponent(assetId)}/variants/display/content`,
          headers: { Authorization: `Bearer ${token}` },
        });
        setMessage('');
      } catch (error) {
        if (active) setMessage(error instanceof Error ? error.message : 'No se pudo cargar la fotografía.');
      }
    })();

    return () => { active = false; };
  }, [assetId]);

  return (
    <View style={styles.container}>
      {source ? (
        <Image
          source={source}
          style={[styles.image, { aspectRatio }]}
          resizeMode="cover"
          accessibilityLabel="Fotografía de la publicación"
          onError={() => { setSource(null); setMessage('No se pudo cargar la fotografía protegida.'); }}
        />
      ) : (
        <View style={styles.placeholder}>
          {message === 'Cargando fotografía…' ? <ActivityIndicator color="#D6E4FF" /> : null}
          {message ? <Text style={styles.message}>{message}</Text> : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginTop: 12, overflow: 'hidden', borderRadius: 12, backgroundColor: '#252E3D' },
  image: { width: '100%', backgroundColor: '#252E3D' },
  placeholder: { minHeight: 120, alignItems: 'center', justifyContent: 'center', padding: 16, gap: 8 },
  message: { color: '#B8C5D8', fontSize: 12, textAlign: 'center', lineHeight: 18 },
});
