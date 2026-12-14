import type { EngineNotice, EngineStatus } from '@akagi-ng/shared/engine';

import { broadcastToWindows } from '../shared/broadcast.js';

const INITIAL: EngineStatus = {
  connection: 'idle',
  model: 'idle',
  modelName: null,
  inference: 'local',
  notice: null,
};

/**
 * Holds the engine's state and mirrors it to every window on change, so the
 * renderer can derive what to show instead of being told which notice to render.
 */
export class EngineStatusStore {
  private status: EngineStatus = INITIAL;
  private seq = 0;

  public get(): EngineStatus {
    return this.status;
  }

  /** Applies a state change; a no-op patch is not broadcast. */
  public set(patch: Partial<Omit<EngineStatus, 'notice'>>) {
    const next = { ...this.status, ...patch };
    if (isSameState(this.status, next)) return;

    this.status = next;
    this.publish();
  }

  /** Records a one-shot event; the sequence makes a repeat visible. */
  public notice(kind: EngineNotice['kind']) {
    this.status = { ...this.status, notice: { kind, seq: ++this.seq } };
    this.publish();
  }

  public reset() {
    this.status = INITIAL;
    this.publish();
  }

  private publish() {
    broadcastToWindows('engine:status', this.status);
  }
}

function isSameState(a: EngineStatus, b: EngineStatus): boolean {
  return (
    a.connection === b.connection &&
    a.model === b.model &&
    a.modelName === b.modelName &&
    a.inference === b.inference
  );
}

/** Single instance, like the bridge manager and the settings manager. */
export const engineStatus = new EngineStatusStore();
