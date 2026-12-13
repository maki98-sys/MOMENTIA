/** HTTP statuses that prove a stored refresh credential is no longer accepted. */
export function shouldClearRefreshSession(status: number): boolean {
  return status === 401 || status === 403;
}
