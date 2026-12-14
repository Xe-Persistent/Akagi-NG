import { readFileSync } from 'node:fs';

import * as protobuf from 'protobufjs';

import { createLogger } from '../../logging/index.js';
import { errorMessage } from '../../shared/errors.js';
import { getAssetPath } from '../../shared/paths.js';
import { isRecord } from '../../shared/utils.js';
import type { ActionPrototype, TableAction } from './wire.js';

const logger = createLogger('Liqi');

export enum MsgType {
  Notify = 1,
  Req = 2,
  Res = 3,
}

export interface LiqiMessage {
  id: number;
  type: MsgType;
  method: string;
  data: Record<string, unknown>;
}

/**
 * What decoding one captured frame produced: a game message, a frame that is
 * not liqi at all (e.g. another protocol sharing the socket), or a liqi frame
 * this build failed to decode.
 */
type LiqiParseResult =
  | { kind: 'message'; message: LiqiMessage }
  | { kind: 'skipped' }
  | { kind: 'failed'; reason: string };

type Wrapper = { name: string; data: Uint8Array };

/**
 * XOR key schedule used by the Majsoul client to scramble protobuf payloads.
 * Mirrors the client's own obfuscation; do not reorder.
 */
const WRAPPER_XOR_KEYS = Buffer.from([0x84, 0x5e, 0x4e, 0x42, 0x39, 0xa2, 0x1f, 0x60, 0x1c]);

/**
 * Upper bound on remembered in-flight requests. A response that never arrives
 * would otherwise keep its entry for the rest of the session.
 */
const MAX_PENDING_REQUESTS = 256;

/**
 * A valid liqi frame this build cannot map — an unknown message class, an RPC
 * the extracted descriptor lacks, or a response whose request predates the
 * capture. These are expected protocol gaps, not malformed data, so they are
 * skipped without surfacing a parse failure.
 */
class UnsupportedLiqiFrame extends Error {}

export function decodeWrapper(data: Uint8Array): Uint8Array {
  const result = new Uint8Array(data.length);
  for (const [i, byte] of data.entries()) {
    const u =
      ((23 ^ data.length) + 5 * i + WRAPPER_XOR_KEYS.readUInt8(i % WRAPPER_XOR_KEYS.length)) & 255;
    result[i] = byte ^ u;
  }
  return result;
}

/**
 * Recursively converts `snake_case` object keys to `camelCase`.
 *
 * `protobufjs`'s `toObject` returns the descriptor field names (`is_liqi`,
 * `seat_list`, ...) while the game logic is written against the camelCase JSON
 * names the Python reference implementation received; normalizing here keeps
 * that contract in one place.
 */
function toCamelCase(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => toCamelCase(item));
  }

  // A binary blob is a value, not a message to rewrite. Buffers are objects and
  // a `Uint8Array` too, so the record check alone would walk their indices.
  if (!isRecord(value) || value instanceof Uint8Array) {
    return value;
  }

  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[key.replace(/_([a-z0-9])/g, (_, char: string) => char.toUpperCase())] =
      toCamelCase(item);
  }
  return result;
}

export class LiqiProto {
  private root!: protobuf.Root;
  private wrapper!: protobuf.Type;
  /** msg_id of in-flight requests, needed to find the response type. */
  private readonly pendingRequests = new Map<
    number,
    { method: string; responseType: protobuf.Type }
  >();

  constructor() {
    this.reloadLiqi();
  }

  public reloadLiqi() {
    const liqiPath = getAssetPath('assets', 'liqi.json');
    const root = protobuf.Root.fromJSON(
      JSON.parse(readFileSync(liqiPath, 'utf-8')) as protobuf.INamespace,
    );
    this.wrapper = root.lookupType('lq.Wrapper');
    this.root = root;
    this.pendingRequests.clear();
    logger.info('Liqi protocol loaded successfully.');
  }

  private getMessageClass(name: string): protobuf.Type | null {
    const found = this.root.lookup(`lq.${name}`);
    if (found instanceof protobuf.Type) {
      return found;
    }

    logger.warn(`Message type ${name} not found in the protocol.`);
    return null;
  }

  public decodeAction(action: ActionPrototype, useXor: boolean): TableAction | null {
    const cls = this.getMessageClass(action.name);
    if (!cls) {
      logger.debug(`Unhandled ActionPrototype: ${action.name}`);
      return null;
    }

    const bytes = useXor ? decodeWrapper(action.data) : action.data;
    const data = this.decodeMessage(cls, bytes);
    return { ...action, data } as TableAction;
  }

  /** Decodes a message into a plain object with camelCase keys. */
  private decodeMessage(type: protobuf.Type, bytes: Uint8Array): Record<string, unknown> {
    const message = type.decode(bytes);
    const plain = type.toObject(message, { defaults: true, arrays: true, objects: true });
    return toCamelCase(plain) as Record<string, unknown>;
  }

  public parse(buf: Buffer): LiqiParseResult {
    let msgId = -1;

    try {
      const type = buf[0];
      if (type !== MsgType.Notify && type !== MsgType.Req && type !== MsgType.Res) {
        return { kind: 'skipped' };
      }

      if (type !== MsgType.Notify) msgId = buf.readUInt16LE(1);
      if (type === MsgType.Req && this.pendingRequests.delete(msgId)) {
        logger.debug(`Discarded the previous request for reused msg_id ${msgId}`);
      }
      const payload = buf.subarray(type === MsgType.Notify ? 1 : 3);
      if (payload.length === 0) throw new Error('Missing liqi wrapper');
      const wrapper = this.wrapper.decode(payload) as protobuf.Message & Wrapper;
      const [method, data] =
        type === MsgType.Notify
          ? this.parseNotify(wrapper)
          : type === MsgType.Req
            ? this.parseRequest(msgId, wrapper)
            : this.parseResponse(msgId, wrapper);
      return { kind: 'message', message: { id: msgId, type, method, data } };
    } catch (e) {
      const reason = errorMessage(e);
      if (e instanceof UnsupportedLiqiFrame) {
        logger.debug(`Skipping an unsupported liqi frame: ${reason}`);
        return { kind: 'skipped' };
      }
      // Recorded at the capture level, so a survey of a log can tell how many
      // frames were dropped and why.
      logger.debug(`Decode failed: ${reason} (msg_id: ${msgId}, type: ${buf[0]})`);
      return { kind: 'failed', reason };
    }
  }

  private parseNotify({
    name: methodName,
    data: payload,
  }: Wrapper): [string, Record<string, unknown>] {
    const messageName = methodName.slice(methodName.lastIndexOf('.') + 1);

    const msgCls = this.getMessageClass(messageName);
    if (!msgCls) {
      throw new UnsupportedLiqiFrame(`Unknown Notify Message: ${messageName}`);
    }

    const msg = this.decodeMessage(msgCls, payload);
    if (messageName !== 'ActionPrototype') return [methodName, msg];

    const record = msg as ActionPrototype;
    const action = this.decodeAction(record, true);
    if (!action) throw new UnsupportedLiqiFrame(`Unknown action: ${record.name}`);
    return [methodName, action];
  }

  private parseRequest(
    msgId: number,
    { name: methodName, data: payload }: Wrapper,
  ): [string, Record<string, unknown>] {
    const rpc = this.root.lookup(methodName);
    if (
      !(rpc instanceof protobuf.Method) ||
      !rpc.resolvedRequestType ||
      !rpc.resolvedResponseType
    ) {
      throw new UnsupportedLiqiFrame(`Unknown RPC method: ${methodName}`);
    }

    const data = this.decodeMessage(rpc.resolvedRequestType, payload);
    this.pendingRequests.set(msgId, { method: methodName, responseType: rpc.resolvedResponseType });
    this.prunePendingRequests();

    return [methodName, data];
  }

  /** Drops the oldest requests once the map is full; a lost response never frees its own. */
  private prunePendingRequests() {
    if (this.pendingRequests.size <= MAX_PENDING_REQUESTS) return;
    for (const oldest of this.pendingRequests.keys()) {
      this.pendingRequests.delete(oldest);
      logger.debug(`Dropping stale request msg_id ${oldest} (no response arrived)`);
      break;
    }
  }

  private parseResponse(
    msgId: number,
    { name, data: payload }: Wrapper,
  ): [string, Record<string, unknown>] {
    if (name !== '') throw new Error('Unexpected method name on a response');

    const pending = this.pendingRequests.get(msgId);
    if (!pending) {
      throw new UnsupportedLiqiFrame(`Response msg_id ${msgId} not found in pending requests`);
    }
    this.pendingRequests.delete(msgId);

    const data = this.decodeMessage(pending.responseType, payload);
    return [pending.method, data];
  }
}
