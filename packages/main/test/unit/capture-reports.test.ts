import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { useTempProjectRoot } from '../project-root.js';

const root = useTempProjectRoot('akagi-reports');
const scripts = fileURLToPath(new URL('../../../../scripts/', import.meta.url));
const prefix = '2026-01-01 10:00:00 | DEBUG | MajsoulBridge | ';

const action = (name: string, data: unknown) =>
  `[CDP] .lq.ActionPrototype Notify ${JSON.stringify({ name, data })}`;

function report(script: string, lines: string[]) {
  const path = join(root(), 'capture.log');
  writeFileSync(path, lines.map((line) => prefix + line).join('\r\n'));
  return execFileSync(process.execPath, [join(scripts, script), path], { encoding: 'utf8' });
}

it('counts all decode failures separately from truncated capture records', () => {
  const output = report('capture-report.mjs', [
    '[MITM] .lq.FastTest.authGame Req {}',
    '[CDP] .lq.ActionPrototype Notify {"name":"ActionNewRound","data":{"tiles":["1m"]}}',
    '[CDP] .lq.ActionPrototype Notify {"name":',
    'Decode failed: invalid frame',
    'Decode failed: missing field',
    'Skipping an unsupported liqi frame: unknown route',
  ]);
  expect(output).toContain('decoded messages: 2 (source: MITM, CDP), unparsable lines: 1');
  expect(output).toContain('frames the protocol could not decode: 2');
  expect(output).toContain('unsupported frames skipped: 1');
  expect(output).toContain('CDP ActionNewRound tiles=1');
});

it('prefers the current dora array and still reads older captures', () => {
  const output = report('capture-report.mjs', [
    action('ActionNewRound', { tiles: [], doras: ['3p'], dora: '' }),
    action('ActionNewRound', { tiles: [], dora: '4s' }),
    action('ActionNewRound', { tiles: [], doras: [], dora: '' }),
  ]);
  expect(output.match(/dora=\S+/g)).toEqual(['dora=3p', 'dora=4s', 'dora=-']);
});

it('skips malformed actions in both reports and continues reading the capture', () => {
  const lines = [
    action('ActionNewRound', { chang: 0, ju: 0, tiles: ['1m'] }),
    action('ActionNewRound', { tiles: null }),
    action('ActionChangeTile', { outTiles: '1m', inTiles: [], doras: [] }),
    action('ActionDiscardTile', null),
    action('ActionHuleXueZhanMid', { hules: [null] }),
    action('ActionHuleXueZhanEnd', { hules: {} }),
    action('ActionNoTile', { players: [null] }),
    action('ActionFuture', {}),
    action('ActionNewRound', { chang: 0, ju: 1, tiles: ['2m'] }),
  ];
  const summary = report('capture-report.mjs', lines);
  expect(summary).toContain('decoded messages: 3 (source: CDP), unparsable lines: 6');
  expect(summary).toContain('1  ActionFuture');
  const rounds = report('xuezhan-report.mjs', lines);
  expect(rounds).toContain('rounds: 2');
  expect(rounds).toContain('東2');
  expect(rounds).toContain('no ActionHuleXueZhanEnd');
});

it('keeps exchanges, wins and draws with the correct round', () => {
  const output = report('xuezhan-report.mjs', [
    action('ActionNewRound', { chang: 0, ju: 0, tiles: ['1m'] }),
    action('ActionChangeTile', { outTiles: ['1m'], inTiles: ['3p'], doras: ['1s'] }),
    action('ActionDiscardTile', { isLiqi: false, isWliqi: true }),
    action('ActionDiscardTile', { isLiqi: true, isWliqi: false }),
    action('ActionDiscardTile', { isLiqi: false, isWliqi: false }),
    action('ActionHuleXueZhanEnd', {
      hules: [{ seat: 1, zimo: true, huTile: '2m', count: 2, fu: 30 }],
    }),
    action('ActionNewRound', { chang: 0, ju: 1, tiles: ['2m'] }),
    action('ActionNoTile', { players: [{ tingpai: true }], scores: [{ deltaScores: [0] }] }),
  ]);
  expect(output).toContain('swap: 1m -> 3p (dora 1s)  riichi x2');
  expect(output).toContain('seat 1 (ends the round) tsumo 2m (2 han 30 fu)');
  expect(output).toContain('ACTIONHULEXUEZHANEND FOUND in 東1');
  expect(output).toMatch(/東2[^]*swap: \(none\)[^]*draw @ 10:00:00: tenpai deltas \[0\]/);
});
