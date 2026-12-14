import { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { fetchModelsApi } from '@/api/settings';
import { useGame } from '@/hooks/useGame';
import { notify } from '@/lib/notify';

const MODELS_MISSING_TOAST = 'models_missing';

export function useAvailableModels(open: boolean) {
  const { t } = useTranslation();
  const { status } = useGame();
  const ready = status?.model === 'ready';
  const [models, setModels] = useState<string[] | null>(null);
  const scan = models === null || open;

  const onModels = useEffectEvent((names: string[]) => {
    setModels(names);
    if (names.length || ready) {
      notify.dismiss(MODELS_MISSING_TOAST);
    } else {
      notify.warn(t('notify.models_missing'), { toastId: MODELS_MISSING_TOAST, autoClose: false });
    }
  });

  useEffect(() => {
    if (!scan) return;
    let cancelled = false;
    void fetchModelsApi().then(
      (names) => {
        if (!cancelled) onModels(names);
      },
      (error: unknown) => {
        console.error('Failed to list models:', error);
        if (!cancelled) setModels((current) => current ?? []);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [scan]);

  useEffect(() => {
    if (ready) notify.dismiss(MODELS_MISSING_TOAST);
  }, [ready]);

  return models ?? [];
}
