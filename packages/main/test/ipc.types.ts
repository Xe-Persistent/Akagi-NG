import type { IpcBridge, IpcRequests, IpcResult } from '@akagi-ng/shared/ipc';
import type { RedeemOutcome } from '@akagi-ng/shared/online';
import { expectTypeOf } from 'vitest';

import { handle, onMessage } from '../src/app/ipc/handle.js';
import { broadcastToWindows } from '../src/shared/broadcast.js';
import { safeSend } from '../src/shared/utils.js';

declare const bridge: IpcBridge;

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

// @ts-expect-error 推送事件不能作为请求。
void bridge.invoke('engine:status');
// @ts-expect-error 必须指定目标可见性。
void bridge.invoke('toggle-hud');
// @ts-expect-error 续期参数必须是布尔值。
void bridge.invoke('online:redeem', 'code', undefined, 'true');
// @ts-expect-error 设置更新遵循嵌套字段类型。
void bridge.invoke('settings:update', { mitm: { port: '6789' } });
// @ts-expect-error 事件监听器必须接受该通道的载荷。
bridge.on('window-state-changed', (_value: string) => {});
// @ts-expect-error 退出确认不带参数。
bridge.send('exit-animation-complete', true);

// @ts-expect-error 处理器不能为无返回值的命令附加结果。
handle('minimize-window', () => true);
// @ts-expect-error 异步结果也必须符合契约。
handle('toggle-hud', async () => 'ok');
// @ts-expect-error 启动游戏接收选项对象。
handle('start-game', (_event, _url: string) => ({ ok: true }));
// @ts-expect-error 单向消息只能注册在正确的方向。
onMessage('request-app-quit', () => {});
// @ts-expect-error 退出请求不带参数。
safeSend(null, 'request-app-quit', false);
// @ts-expect-error 引擎广播不能缺少必要字段。
broadcastToWindows('engine:recommendations', { recommendations: [] });
