import { describe, expect, it } from 'vitest';

import { LiqiProto } from '../../src/protocol/majsoul/liqi.js';
import { encodeMessage, restoreFrames } from '../liqi-frames.js';

const proto = new LiqiProto();

describe('unpacking the replayed actions', () => {
  it('reads wrapper fields by number even when data precedes the method and an unknown field intervenes', () => {
    const frame = Buffer.concat([
      Buffer.from([2, 42, 0]),
      encodeMessage('Wrapper', { data: encodeMessage('ReqAuthGame', { account_id: 17 }) }),
      Buffer.from([0x18, 1]),
      encodeMessage('Wrapper', { name: '.lq.FastTest.authGame' }),
    ]);
    expect(proto.parse(frame)).toMatchObject({
      kind: 'message',
      message: { id: 42, method: '.lq.FastTest.authGame', data: { accountId: 17 } },
    });
  });

  it('decodes bytes without a second XOR or a base64 conversion', () => {
    const data = new Uint8Array(encodeMessage('ActionDealTile', { seat: 1, tile: '4p' }));
    const action = proto.decodeAction({ name: 'ActionDealTile', data, step: 2 }, false);
    expect(action).toMatchObject({
      name: 'ActionDealTile',
      step: 2,
      data: { seat: 1, tile: '4p', doras: [], operation: null },
    });
  });

  it('decodes binary action data, nullable messages and repeated fields from a real wrapper', () => {
    const data = encodeMessage('ActionDealTile', { seat: 1, tile: '4p' });
    const [req, res] = restoreFrames('syncGame', {
      game_restore: { actions: [{ name: 'ActionDealTile', data: data.toString('base64') }] },
    });
    proto.parse(req);
    const result = proto.parse(res);
    if (result.kind !== 'message') throw new Error('No restore message');
    expect(result.message.data.gameRestore).toMatchObject({
      snapshot: null,
      actions: [{ name: 'ActionDealTile', step: 0, data: expect.any(Uint8Array) }],
    });
  });

  it('matches responses by their full unsigned request id and consumes it once', () => {
    const [request, response] = restoreFrames('syncGame', { game_restore: {} }, 65535);
    expect(proto.parse(request)).toMatchObject({ kind: 'message', message: { id: 65535 } });
    expect(proto.parse(response)).toMatchObject({
      kind: 'message',
      message: { id: 65535, data: { gameRestore: { actions: [], snapshot: null } } },
    });
    expect(proto.parse(response).kind).toBe('skipped');
  });

  it('rejects a truncated frame and a truncated length-delimited field', () => {
    expect(proto.parse(Buffer.from([2, 0])).kind).toBe('failed');
    const [request] = restoreFrames('syncGame', {});
    expect(proto.parse(request.subarray(0, -1)).kind).toBe('failed');
  });
});
