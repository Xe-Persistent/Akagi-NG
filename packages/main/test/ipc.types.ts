import type { IpcBridge, IpcRequests, IpcResult } from '@akagi-ng/shared/ipc';
import type { RedeemOutcome } from '@akagi-ng/shared/online';
import { expectTypeOf } from 'vitest';

import { handle, onMessage } from '../src/app/ipc/handle.js';
import { broadcastToWindows } from '../src/shared/broadcast.js';
import { safeSend } from '../src/shared/utils.js';

declare const bridge: IpcBridge;

expectTypeOf<IpcRequests['online:start-purchase']['result']>().toEqualTypeOf<
  IpcResult<void, 'renew_refused'>
>();
type SettingsFailure = Extract<IpcRequests['settings:update']['result'], { success: false }>;
expectTypeOf<SettingsFailure['code']>().toEqualTypeOf<undefined>();
expectTypeOf(bridge.invoke('close-window')).toEqualTypeOf<Promise<void>>();
expectTypeOf<IpcRequests['maximize-window']['args']>().toEqualTypeOf<[]>();
type Patch = IpcRequests['settings:update']['args'][0];
expectTypeOf<Patch>().not.toHaveProperty('game_url');
expectTypeOf<NonNullable<Patch['ot']>>().not.toHaveProperty('server');
expectTypeOf(bridge.invoke('toggle-hud', false)).toEqualTypeOf<Promise<boolean>>();
expectTypeOf(bridge.invoke('online:redeem', 'code', undefined, true)).toEqualTypeOf<
  Promise<IpcResult<RedeemOutcome>>
>();
expectTypeOf(
  bridge.on('locale-changed', (locale) => {
    expectTypeOf(locale).toBeString();
  }),
).toEqualTypeOf<() => void>();

// @ts-expect-error Events cannot be invoked as requests.
void bridge.invoke('engine:status');
// @ts-expect-error A target visibility is required.
void bridge.invoke('toggle-hud');
// @ts-expect-error The renewal flag must be a boolean.
void bridge.invoke('online:redeem', 'code', undefined, 'true');
// @ts-expect-error Nested settings must match the schema.
void bridge.invoke('settings:update', { mitm: { port: '6789' } });
// @ts-expect-error Listeners must accept the channel payload.
bridge.on('window-state-changed', (_value: string) => {});
// @ts-expect-error The exit acknowledgement takes no arguments.
bridge.send('exit-animation-complete', true);

// @ts-expect-error Void commands cannot return a result.
handle('minimize-window', () => true);
// @ts-expect-error Async results must satisfy the contract.
handle('toggle-hud', async () => 'ok');
// @ts-expect-error Game launch requires an options object.
handle('start-game', (_event, _url: string) => ({ ok: true }));
// @ts-expect-error One-way messages have a fixed direction.
onMessage('request-app-quit', () => {});
// @ts-expect-error A shutdown request has no payload.
safeSend(null, 'request-app-quit', false);
// @ts-expect-error Engine broadcasts must include all required fields.
broadcastToWindows('engine:recommendations', { recommendations: [] });
