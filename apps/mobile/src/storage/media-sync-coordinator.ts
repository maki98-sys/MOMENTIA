export function createMediaSyncCoordinator<T>(
  run: (forceRetry: boolean) => Promise<T[]>,
): (forceRetry?: boolean) => Promise<T[]> {
  let inFlight: Promise<T[]> | null = null;
  let forceRetryRequested = false;

  return (forceRetry = false): Promise<T[]> => {
    if (inFlight) {
      if (forceRetry) forceRetryRequested = true;
      return inFlight;
    }

    const execute = async (): Promise<T[]> => {
      const results: T[] = [];
      let force = forceRetry;
      do {
        forceRetryRequested = false;
        results.push(...await run(force));
        force = forceRetryRequested;
      } while (force);
      return results;
    };

    inFlight = execute().finally(() => {
      inFlight = null;
      forceRetryRequested = false;
    });
    return inFlight;
  };
}
