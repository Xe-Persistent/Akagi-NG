import type { RecommendationData, SimCandidate } from '@akagi-ng/shared/engine';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';

import StreamPlayer from '@/components/StreamPlayer';
import StreamRecommendation from '@/components/StreamRecommendation';
import { GameContext } from '@/contexts/GameContext';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(() => vi.unstubAllGlobals());

it('shows the recommended tile without a ring when unranked and draws a real zero', () => {
  const render = (confidence: number | null) =>
    renderToStaticMarkup(createElement(StreamRecommendation, { action: '9p', confidence }));

  const unranked = render(null);
  expect(unranked).toContain('Resources/9p.svg');
  expect(unranked).not.toContain('<svg');
  expect(render(0)).toContain('<svg');
  expect(render(0.494)).toContain('>49<span');
  expect(render(0.496)).toContain('>50<span');
});

it('uses a riichi ranking in place of the single declaration tile', () => {
  const render = (sim_candidates: SimCandidate[]) =>
    renderToStaticMarkup(
      createElement(StreamRecommendation, {
        action: 'reach',
        confidence: null,
        tile: '9p',
        sim_candidates,
      }),
    );
  expect(render([])).toContain('Resources/9p.svg');
  const ranked = render([{ tile: '1m', confidence: 0.9 }]);
  expect(ranked).toContain('Resources/1m.svg');
  expect(ranked).not.toContain('Resources/9p.svg');
});

it('shows a closed kan without a claimed tile and keeps an unresolved call bare', () => {
  const closed = renderToStaticMarkup(
    createElement(StreamRecommendation, {
      action: 'kan',
      confidence: null,
      consumed: ['5m', '5m', '5mr', '5m'],
    }),
  );
  expect(closed.match(/mahjong-tile-back/g)).toHaveLength(2);
  expect(closed).toContain('Resources/5mr.svg');
  const bare = renderToStaticMarkup(
    createElement(StreamRecommendation, {
      action: 'pon',
      confidence: null,
    }),
  );
  expect(bare).toContain('actions.pon');
  expect(bare).not.toContain('mahjong-tile');
});

const decision: RecommendationData = {
  recommendations: [{ action: '9p', confidence: null }],
  engine_type: 'local',
  fallback_used: false,
  circuit_open: false,
};

function renderBoard(hash: string, isHudActive: boolean, data: RecommendationData | null) {
  vi.stubGlobal('window', { location: { hash } });
  return renderToStaticMarkup(
    createElement(
      GameContext,
      { value: { data, status: null, isHudActive, setHudVisible: vi.fn() } },
      createElement(StreamPlayer),
    ),
  );
}

it('keeps an idle HUD empty and renders a decision only on the active board', () => {
  expect(renderBoard('', false, null)).toContain('app.standby');
  expect(renderBoard('', false, decision)).toContain('Resources/9p.svg');
  const dashboard = renderBoard('', true, decision);
  expect(dashboard).toContain('app.hud_active');
  expect(dashboard).not.toContain('Resources/9p.svg');
  const hud = renderBoard('#/hud', true, null);
  expect(hud).not.toContain('app.standby');
  expect(hud).not.toContain('app.hud_active');
  expect(renderBoard('#/hud', true, decision)).toContain('Resources/9p.svg');
});
