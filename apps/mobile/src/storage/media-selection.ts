export const MAX_LIBRARY_PHOTO_SELECTION = 20;

export function getSelectedCaptureAssets<T>(
  source: 'camera' | 'library',
  assets: T[],
): T[] {
  return assets.slice(0, source === 'camera' ? 1 : MAX_LIBRARY_PHOTO_SELECTION);
}
