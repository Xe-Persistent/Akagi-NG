import { parseEngineStatus } from '@/lib/engine-payload';

/** The engine's current status, for a window that opens mid-session. */
export async function fetchEngineStatus() {
  const status = parseEngineStatus(await window.electron.invoke('engine:status:get'));
  if (!status) throw new Error('Malformed engine:status:get payload');
  return status;
}
