import { type ReactNode, useEffect, useMemo, useState } from 'react';

import { toggleHud } from '@/api/desktop';
import { onHudVisibilityChanged } from '@/api/events';
import { GameContext } from '@/contexts/GameContext';
import { useEngineConnection } from '@/hooks/useEngineConnection';
import { useEngineToasts } from '@/hooks/useEngineToasts';
import { isHudWindow } from '@/lib/routing';

function setHudVisible(visible: boolean) {
  void toggleHud(visible).catch((error: unknown) => console.error('Failed to toggle HUD:', error));
}

export function GameProvider({ children }: { children: ReactNode }) {
  const { data, status } = useEngineConnection();
  useEngineToasts(status);
  const [isHudActive, setIsHudActive] = useState(() => isHudWindow());

  // The HUD can also be closed from its own window, so its visibility follows
  // what the main process reports rather than only the dashboard's click.
  useEffect(() => onHudVisibilityChanged(setIsHudActive), []);

  const value = useMemo(
    () => ({ data, status, isHudActive, setHudVisible }),
    [data, status, isHudActive],
  );

  return <GameContext value={value}>{children}</GameContext>;
}
