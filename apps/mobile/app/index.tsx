import { useState } from 'react';
import {
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { tokens } from '@yapesa/ui-tokens';

const pilotOrigin = process.env.EXPO_PUBLIC_YAPESA_PILOT_ORIGIN?.trim() ?? '';
const pilotUrl = /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/?$/i.test(pilotOrigin)
  ? `${pilotOrigin.replace(/\/$/, '')}/#live`
  : null;

export default function Home() {
  const [error, setError] = useState('');

  async function openWorkspace() {
    if (!pilotUrl) return;
    setError('');
    try {
      await Linking.openURL(pilotUrl);
    } catch {
      setError(
        'Could not open your browser. Check that a browser is installed and try again.',
      );
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.page}>
        <Image
          accessible
          accessibilityLabel="Yapesa"
          // Metro bundles a React Native image from this static require.
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          source={require('../assets/yapesa-logo.webp')}
          resizeMode="contain"
          style={styles.logo}
        />
        <Text accessibilityRole="header" style={styles.title}>
          Pilot workspace
        </Text>
        <Text style={styles.body}>
          {pilotUrl
            ? 'Open the pilot workspace in your browser. Use training accounts and fictional records.'
            : 'This Android build is waiting for a pilot workspace address.'}
        </Text>
        {pilotUrl && (
          <Pressable
            accessibilityRole="button"
            onPress={() => void openWorkspace()}
            style={({ pressed }) => [styles.button, pressed && styles.pressed]}
          >
            <Text style={styles.buttonLabel}>Open pilot workspace</Text>
          </Pressable>
        )}
        {error !== '' && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        <Text style={styles.credit}>
          A product of Solid Elf. Managed and maintained by Fencher
          Technologies.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: tokens.color.background },
  page: { padding: tokens.space.large, gap: 16, paddingTop: 48 },
  logo: { width: '100%', maxWidth: 300, aspectRatio: 920 / 208 },
  title: { color: tokens.color.ink, fontSize: 28, fontWeight: '700' },
  body: { color: tokens.color.muted, fontSize: 16, lineHeight: 25 },
  button: {
    alignSelf: 'flex-start',
    minHeight: 48,
    justifyContent: 'center',
    borderRadius: 6,
    paddingHorizontal: 18,
    backgroundColor: tokens.color.accent,
  },
  pressed: { opacity: 0.85 },
  buttonLabel: { color: tokens.color.surface, fontSize: 16, fontWeight: '600' },
  error: { color: '#8d251e', fontSize: 14, lineHeight: 21 },
  credit: {
    color: tokens.color.muted,
    fontSize: 13,
    lineHeight: 20,
    marginTop: 16,
  },
});
