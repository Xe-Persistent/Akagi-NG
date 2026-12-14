import type { EngineStatus, RecommendationData } from '@akagi-ng/shared/engine';
import { useEffect, useState } from 'react';

import { fetchEngineStatus } from '@/api/engine';
import { onEngineStatus, onRecommendations } from '@/api/events';

interface UseEngineConnectionResult {
  data: RecommendationData | null;
  status: EngineStatus | null;
}

/** Live updates take precedence over an older snapshot still in flight. */
export function subscribeEngineConnection(
  reportStatus: (status: EngineStatus) => void,
  reportData: (data: RecommendationData | null) => void,
) {
  let waiting = true;
  const stopStatus = onEngineStatus((status) => {
    waiting = false;
    if (status.connection === 'idle' || status.model === 'loading') reportData(null);
    reportStatus(status);
  });
  const stopRecommendations = onRecommendations(reportData);

  void fetchEngineStatus().then(
    (snapshot) => {
      if (waiting) reportStatus(snapshot);
    },
    (error: unknown) => console.error('Failed to read the initial engine status:', error),
  );

  return () => {
    waiting = false;
    stopStatus();
    stopRecommendations();
  };
}

/**
 * Subscribes to what the main process broadcasts: the engine's status and the
 * recommendations to render. The status is fetched once on mount so a window that
 * opens mid-session does not have to wait for the next change.
 */
export function useEngineConnection(): UseEngineConnectionResult {
  const [data, setData] = useState<RecommendationData | null>(null);
  const [status, setStatus] = useState<EngineStatus | null>(null);

  useEffect(() => subscribeEngineConnection(setStatus, setData), []);

  return { data, status };
}
