const PUBLIC_AUTH_ROUTES = new Set(['index', 'sign-in', 'sign-up', 'forgot-password']);

/** Only authentication entry points are accessible without a MOMENTIA session. */
export function requiresMobileSession(segments: readonly string[]): boolean {
  if (segments.length === 0) return false;
  return !PUBLIC_AUTH_ROUTES.has(segments[0]);
}
