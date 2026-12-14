import type { StartGameOptions } from '@akagi-ng/shared/desktop';
import type { Settings } from '@akagi-ng/shared/settings';

export function minimizeWindow() {
  return window.electron.invoke('minimize-window');
}

export function maximizeWindow() {
  return window.electron.invoke('maximize-window');
}

export function isWindowMaximized() {
  return window.electron.invoke('is-window-maximized');
}

/** Hides the dashboard to the tray; quitting is a separate command. */
export function closeWindow() {
  return window.electron.invoke('close-window');
}

export async function requestShutdown(pendingSave?: Promise<Settings | null>) {
  if (pendingSave && !(await pendingSave)) return false;
  await window.electron.invoke('request-shutdown');
  return true;
}

/** Tells the main process the stopped screen has finished its fade and hold. */
export function notifyExitAnimationComplete(): void {
  window.electron.send('exit-animation-complete');
}

/** Opens a URL in the system browser. The main process refuses anything but http(s). */
export function openExternal(url: string) {
  return window.electron.invoke('open-external', url);
}

export function toggleHud(show: boolean) {
  return window.electron.invoke('toggle-hud', show);
}

export function startGame(options: StartGameOptions) {
  return window.electron.invoke('start-game', options);
}

/** The update the main process already found, for a badge that mounted later. */
export function fetchUpdateVersionApi() {
  return window.electron.invoke('app:update:get');
}

/** Regenerates the Majsoul protocol files from the installed game client. */
export function updateLiqi() {
  return window.electron.invoke('update-liqi');
}
