export type AlbumVisibility = 'members' | 'admins';

const ALBUM_MODERATOR_ROLES = new Set(['owner', 'admin', 'moderator']);

/** Keep mobile contribution controls aligned with the API's album-item policy. */
export function canContributeToAlbum(
  role: string | null | undefined,
  visibility: AlbumVisibility,
): boolean {
  if (!role) return false;
  if (visibility === 'admins') return ALBUM_MODERATOR_ROLES.has(role);
  return true;
}
