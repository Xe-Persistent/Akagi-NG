import type { IpcBridge, IpcEvents } from '@akagi-ng/shared/ipc';
import type { IpcRendererEvent } from 'electron';

// A `.cts` file is CommonJS, and `verbatimModuleSyntax` keeps module syntax as
// written: a plain `import` would be emitted into a `.cjs` file that cannot run.
import electron = require('electron');

const { contextBridge, ipcRenderer } = electron;

const bridge: IpcBridge = {
  send(channel, ...args) {
    ipcRenderer.send(channel, ...args);
  },

  on<C extends keyof IpcEvents>(channel: C, listener: (...args: IpcEvents[C]) => void) {
    const subscription = (_event: IpcRendererEvent, ...args: IpcEvents[C]) => listener(...args);
    ipcRenderer.on(channel, subscription);
    return () => {
      ipcRenderer.removeListener(channel, subscription);
    };
  },

  invoke(channel, ...args) {
    return ipcRenderer.invoke(channel, ...args);
  },
};

contextBridge.exposeInMainWorld('electron', bridge);
