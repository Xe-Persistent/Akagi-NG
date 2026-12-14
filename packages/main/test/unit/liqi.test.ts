import { describe, expect, it } from 'vitest';

import { LiqiProto, MsgType } from '../../src/protocol/majsoul/liqi.js';
import { requestFrame, responseFrame } from '../liqi-frames.js';

const AUTH = '.lq.FastTest.authGame';
const SYNC = '.lq.FastTest.syncGame';
const EMPTY = Buffer.alloc(0);

describe('liqi request id reuse', () => {
  it.each([
    ['unknown method', requestFrame('.lq.FastTest.unknown', 1, EMPTY), 'skipped'],
    ['missing wrapper', Buffer.from([MsgType.Req, 1, 0]), 'failed'],
    ['truncated wrapper', Buffer.from([MsgType.Req, 1, 0, 10, 4]), 'failed'],
    ['invalid request', requestFrame(SYNC, 1, Buffer.from([0x80])), 'failed'],
  ] as const)('invalidates the old method on a replacement with %s', (_, replacement, kind) => {
    const proto = new LiqiProto();
    expect(proto.parse(requestFrame(AUTH, 1, EMPTY)).kind).toBe('message');
    expect(proto.parse(replacement).kind).toBe(kind);
    expect(proto.parse(responseFrame(1, EMPTY)).kind).toBe('skipped');
  });

  it('keeps the newest mapping and evicts the oldest outstanding request', () => {
    const proto = new LiqiProto();
    for (let id = 1; id <= 256; id++) proto.parse(requestFrame(AUTH, id, EMPTY));
    proto.parse(requestFrame(SYNC, 1, EMPTY));
    proto.parse(requestFrame(AUTH, 257, EMPTY));

    expect(proto.parse(responseFrame(1, EMPTY))).toMatchObject({
      kind: 'message',
      message: { method: SYNC, id: 1 },
    });
    expect(proto.parse(responseFrame(2, EMPTY)).kind).toBe('skipped');
    expect(proto.parse(responseFrame(3, EMPTY)).kind).toBe('message');
    expect(proto.parse(responseFrame(1, EMPTY)).kind).toBe('skipped');
  });
});
