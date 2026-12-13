import { AppState, type AppStateStatus } from 'react-native';
import * as Network from 'expo-network';
import { tokenStore } from '../auth/token-store';
import { subscribeToSessionChanges } from '../auth/session-events';
import { getLocalDatabase } from './database';
import { syncPendingMedia } from './media-sync';
import { syncPendingOperations } from './offline-queue';
import { pullServerChanges } from './sync-pull';

type OrchestratorOptions = {
  onError?: (error: unknown) => void;
};


export function startOfflineSyncOrchestrator(options: OrchestratorOptions = {}): () => void {
  let stopped = false;
  let passInFlight: Promise<void> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let networkSubscription: ReturnType<typeof Network.addNetworkStateListener> | null = null;
  let appStateSubscription: ReturnType<typeof AppState.addEventListener> | null = null;
  let sessionSubscription: (() => void) | null = null;

  const report = (error: unknown) => options.onError?.(error);

  const clearRetryTimer = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  };

  const scheduleNextRetry = async () => {
    clearRetryTimer();
    if (stopped || AppState.currentState !== 'active') return;
    try {
      // A signed-out app should wait for a session event, not poll expired retry deadlines.
      const token = await tokenStore.get();
      if (!token) return;
      const db = await getLocalDatabase();
      const [operations, media] = await Promise.all([
        db.getFirstAsync<{ next_retry_at: string | null }>(
          `SELECT MIN(next_retry_at) AS next_retry_at FROM sync_operations
           WHERE state IN ('QUEUED','FAILED_RETRYABLE','SERVER_PROCESSING')
             AND next_retry_at IS NOT NULL`,
        ),
        db.getFirstAsync<{ next_retry_at: string | null }>(
          `SELECT MIN(CASE WHEN sync_state='SYNCED' THEN album_attach_retry_at ELSE next_retry_at END) AS next_retry_at
           FROM media_drafts
           WHERE ((sync_state IN ('FAILED','UPLOADING') AND next_retry_at IS NOT NULL)
             OR (sync_state='SYNCED' AND album_attach_state='PENDING' AND album_attach_retry_at IS NOT NULL))`,
        ),
      ]);
      const dates = [operations?.next_retry_at,media?.next_retry_at]
        .filter((value): value is string => Boolean(value))
        .map(value => Date.parse(value))
        .filter(value => Number.isFinite(value));
      if (!dates.length) return;
      const delay = Math.max(1_000,Math.min(6 * 60 * 60 * 1000,Math.min(...dates)-Date.now()));
      retryTimer = setTimeout(() => {
        void runPass();
      },delay);
    } catch (error) {
      report(error);
    }
  };

  const runPass = (): Promise<void> => {
    if (stopped || AppState.currentState !== 'active') return Promise.resolve();
    if (passInFlight) return passInFlight;
    passInFlight = (async () => {
      let queueDrainNeeded = false;
      let mediaDrainNeeded = false;
      try {
        const network = await Network.getNetworkStateAsync();
        if (network.isConnected === false || network.isInternetReachable === false) return;
        // Never turn queued mutations into permanent 401 failures while signed out.
        const token = await tokenStore.get();
        if (!token) return;

        try {
          for (let batch = 0; batch < 10; batch += 1) {
            const results = await syncPendingOperations();
            if (results.length < 50) break;
            // If every bounded batch is full, more immediately eligible work may
            // remain. Schedule another pass instead of waiting for a network event.
            if (batch === 9) queueDrainNeeded = true;
          }
        } catch (error) {
          report(error);
        }
        try {
          const mediaResults = await syncPendingMedia();
          mediaDrainNeeded = mediaResults.length >= 500;
        } catch (error) {
          report(error);
        }
        try {
          await pullServerChanges();
        } catch (error) {
          report(error);
        }
      } catch (error) {
        report(error);
      } finally {
        await scheduleNextRetry();
        if ((queueDrainNeeded || mediaDrainNeeded) && !stopped && AppState.currentState === 'active') {
          clearRetryTimer();
          retryTimer = setTimeout(() => {
            void runPass();
          }, 1_000);
        }
      }
    })().finally(() => {
      passInFlight = null;
    });
    return passInFlight;
  };

  networkSubscription = Network.addNetworkStateListener(state => {
    if (state.isConnected !== false && state.isInternetReachable !== false) {
      void runPass();
    }
  });
  sessionSubscription = subscribeToSessionChanges(() => {
    void runPass();
  });
  appStateSubscription = AppState.addEventListener('change',(state: AppStateStatus) => {
    if (state === 'active') void runPass();
    else clearRetryTimer();
  });

  void runPass();

  return () => {
    if (stopped) return;
    stopped = true;
    clearRetryTimer();
    networkSubscription?.remove();
    appStateSubscription?.remove();
    sessionSubscription?.();
    networkSubscription = null;
    appStateSubscription = null;
    sessionSubscription = null;
  };
}
