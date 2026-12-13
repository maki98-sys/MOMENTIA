/** Prevents state-driven effect reruns from submitting the same deep link again. */
export function shouldAutoRedeemRouteToken(lastAttempted: string | null, candidate: string | undefined): candidate is string {
  return typeof candidate === 'string' && candidate.length > 0 && candidate !== 'scan' && candidate !== lastAttempted;
}
