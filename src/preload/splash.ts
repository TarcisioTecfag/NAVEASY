import { contextBridge, ipcRenderer } from 'electron';
import type { IPC_CHANNELS, NavEasySplashApi } from '../shared/ipc';

// Keep runtime channel literals inline (type-checked against IPC_CHANNELS)
// so Rollup never emits shared relative chunks under `out/preload/chunks/`,
// which Electron's `sandbox: true` preload loader cannot require().
const SPLASH_GET_CONFIG: typeof IPC_CHANNELS.SPLASH_GET_CONFIG =
  'naveasy:splash:get-config';
const SPLASH_FINISHED: typeof IPC_CHANNELS.SPLASH_FINISHED =
  'naveasy:splash:finished';
const EVENT_SPLASH_PLAY: typeof IPC_CHANNELS.EVENT_SPLASH_PLAY =
  'naveasy:event:splash-play';
const EVENT_SPLASH_MAIN_READY: typeof IPC_CHANNELS.EVENT_SPLASH_MAIN_READY =
  'naveasy:event:splash-main-ready';

const splashApi: NavEasySplashApi = {
  getConfig: () => ipcRenderer.invoke(SPLASH_GET_CONFIG),
  notifyFinished: () => ipcRenderer.invoke(SPLASH_FINISHED),
  onPlay: (cb) => {
    const listener = (): void => {
      cb();
    };
    ipcRenderer.on(EVENT_SPLASH_PLAY, listener);
    return () => {
      ipcRenderer.removeListener(EVENT_SPLASH_PLAY, listener);
    };
  },
  onMainReady: (cb) => {
    const listener = (): void => {
      cb();
    };
    ipcRenderer.on(EVENT_SPLASH_MAIN_READY, listener);
    return () => {
      ipcRenderer.removeListener(EVENT_SPLASH_MAIN_READY, listener);
    };
  },
};

contextBridge.exposeInMainWorld('naveasySplash', splashApi);
