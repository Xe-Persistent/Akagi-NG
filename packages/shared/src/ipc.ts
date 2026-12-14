import type {
  ExitAnimationTiming,
  GameLaunchResult,
  ResourceStatus,
  StartGameOptions,
} from './desktop.js';
import type { EngineStatus, RecommendationData } from './engine.js';
import type {
  CheckoutLink,
  KeyInfo,
  KeyStatus,
  PurchaseStatus,
  RedeemOutcome,
  RemoteModel,
  ServerHealth,
} from './online.js';
import type { Settings, SettingsPatch } from './settings.js';

export type IpcResult<T> = { success: true; data: T } | { success: false; error: string };

type Request<Args extends unknown[], Result> = { args: Args; result: Result };

export interface OnlineRequests {
  'online:key-info': Request<[], KeyInfo>;
  'online:set-key': Request<[key: string], KeyStatus>;
  'online:clear-key': Request<[], KeyInfo>;
  'online:key-status': Request<[], KeyStatus>;
  'online:models': Request<[], RemoteModel[]>;
  'online:health': Request<[], ServerHealth>;
  'online:redeem': Request<[code: string, email?: string, renew?: boolean], RedeemOutcome>;
  'online:start-purchase': Request<[product: string], CheckoutLink>;
  'online:pending-purchase': Request<[], { product: string } | null>;
  'online:poll-purchase': Request<[], PurchaseStatus>;
}

type OnlineIpcRequests = {
  [C in keyof OnlineRequests]: Request<
    OnlineRequests[C]['args'],
    IpcResult<OnlineRequests[C]['result']>
  >;
};

export interface IpcRequests extends OnlineIpcRequests {
  'minimize-window': Request<[], void>;
  'maximize-window': Request<[], void>;
  'is-window-maximized': Request<[], boolean>;
  'close-window': Request<[], void>;
  'request-shutdown': Request<[], void>;
  'open-external': Request<[url: string], boolean>;
  'toggle-hud': Request<[show: boolean], boolean>;
  'start-game': Request<[options: StartGameOptions], GameLaunchResult>;
  'check-resource-status': Request<[], ResourceStatus>;
  'app:update:get': Request<[], string | null>;
  'update-liqi': Request<[], void>;
  'engine:status:get': Request<[], EngineStatus>;

  'settings:get': Request<[], Settings>;
  'settings:update': Request<[patch: SettingsPatch], IpcResult<Settings>>;
  'settings:reset': Request<[], Settings>;
  'settings:get-models': Request<[], string[]>;
}

export interface IpcEvents {
  'engine:status': [status: EngineStatus];
  'engine:recommendations': [data: RecommendationData];
  'window-state-changed': [maximized: boolean];
  'hud-visibility-changed': [visible: boolean];
  'locale-changed': [locale: string];
  'exit-animation-start': [timing: ExitAnimationTiming];
  'app:update-available': [version: string];
  'request-app-quit': [];
}

export interface IpcMessages {
  'exit-animation-complete': [];
}

export interface IpcBridge {
  invoke<C extends keyof IpcRequests>(
    channel: C,
    ...args: IpcRequests[C]['args']
  ): Promise<IpcRequests[C]['result']>;
  on<C extends keyof IpcEvents>(channel: C, listener: (...args: IpcEvents[C]) => void): () => void;
  send<C extends keyof IpcMessages>(channel: C, ...args: IpcMessages[C]): void;
}
