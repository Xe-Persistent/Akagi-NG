import type { EngineStatus, RecommendationData } from '@akagi-ng/shared/engine';
import { createContext } from 'react';

interface GameContextType {
  data: RecommendationData | null;
  status: EngineStatus | null;
  isHudActive: boolean;
  setHudVisible: (visible: boolean) => void;
}

export const GameContext = createContext<GameContextType | null>(null);
