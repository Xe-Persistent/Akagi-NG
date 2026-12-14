import type { StartGameOptions } from '@akagi-ng/shared/desktop';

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

export function requestShutdown() {
  return window.electron.invoke('request-shutdown');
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

/** Whether the model files the app needs are present next to the executable. */
export function checkResourceStatus() {
  return window.electron.invoke('check-resource-status');
}

/** The update the main process already found, for a badge that mounted later. */
export function fetchUpdateVersionApi() {
  return window.electron.invoke('app:update:get');
}

/** Regenerates the Majsoul protocol files from the installed game client. */
export function updateLiqi() {
  return window.electron.invoke('update-liqi');
}
