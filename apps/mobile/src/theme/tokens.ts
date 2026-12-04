export const colors = {
  background: '#10131A',
  surface: '#1A202C',
  surfaceElevated: '#252E3D',
  border: '#30394A',
  borderStrong: '#394457',
  text: '#FFFFFF',
  textSecondary: '#AAB4C5',
  textMuted: '#98A5BA',
  textSubtle: '#8792A5',
  accent: '#D6E4FF',
  accentText: '#10131A',
  success: '#9BC7A5',
  warning: '#E5C27B',
  danger: '#F0A09A',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 22,
  '2xl': 28,
  '3xl': 36,
} as const;

export const radius = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 20,
  pill: 999,
} as const;

export const typography = {
  eyebrow: { fontSize: 10, fontWeight: '700' as const, letterSpacing: 2 },
  screenTitle: { fontSize: 30, fontWeight: '800' as const },
  sectionTitle: { fontSize: 17, fontWeight: '700' as const },
  body: { fontSize: 14, lineHeight: 21 },
  caption: { fontSize: 12, lineHeight: 18 },
} as const;
