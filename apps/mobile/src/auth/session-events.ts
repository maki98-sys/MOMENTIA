type SessionChangeListener = () => void;

const listeners = new Set<SessionChangeListener>();

/** Subscribe to local token/session mutations without exposing token values. */
export function subscribeToSessionChanges(listener: SessionChangeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Notify active app services after a token is stored, refreshed, or cleared. */
export function notifySessionChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // One observer must not prevent other session observers from running.
    }
  }
}
