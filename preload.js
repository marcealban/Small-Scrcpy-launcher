const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('launcher', {
  close: () => ipcRenderer.invoke('close'),
  minimize: () => ipcRenderer.invoke('minimize'),
  connect: () => ipcRenderer.invoke('connect'),
  setCurrentDevice: (deviceId) => ipcRenderer.invoke('set-current-device', deviceId),
  connectWifi: (ip, port) => ipcRenderer.invoke('connect-wifi', ip, port),
  disconnectDevice: (deviceId) => ipcRenderer.invoke('disconnect-device', deviceId),
  reconnectDevice: (deviceId) => ipcRenderer.invoke('reconnect-device', deviceId),
  refreshDevices: () => ipcRenderer.invoke('refresh-devices'),
  launchApp: (pkg, config) => ipcRenderer.invoke('launch-app', pkg, config),
  getPreferences: (pkg) => ipcRenderer.invoke('get-preferences', pkg),
  resetPreferences: (pkg) => ipcRenderer.invoke('reset-preferences', pkg),
  runIconExtractionFlow: (deviceId) => ipcRenderer.invoke('run-icon-extraction-flow', deviceId),
  loadExtractedApps: () => ipcRenderer.invoke('load-extracted-apps'),
  mirrorScreen: () => ipcRenderer.invoke('mirror-screen'),
  activateAudio: () => ipcRenderer.invoke('activate-audio'),
  setAutoHideEnabled: (enabled) => ipcRenderer.invoke('set-auto-hide-enabled', Boolean(enabled)),
  startAutoHideActivationMove: (duration) => {
    const parsed = Number(duration);
    return ipcRenderer.invoke(
      'auto-hide-start-activation-move',
      Number.isFinite(parsed) ? parsed : null
    );
  },
  cancelAutoHideActivationMove: () => ipcRenderer.invoke('auto-hide-cancel-activation-move'),
  reportAutoHideVisibility: (visible) => {
    ipcRenderer.send('auto-hide-visibility', Boolean(visible));
  },
  onAutoHidePreferenceChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const subscription = (_event, enabled) => callback(Boolean(enabled));
    ipcRenderer.on('auto-hide-preference-changed', subscription);
    return () => ipcRenderer.removeListener('auto-hide-preference-changed', subscription);
  },
  getThemeInfo: () => ipcRenderer.invoke('get-theme-info'),
  onThemeChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const subscription = (_event, payload) => callback(payload);
    ipcRenderer.on('theme-updated', subscription);
    return () => ipcRenderer.removeListener('theme-updated', subscription);
  },
  openSettings: () => ipcRenderer.invoke('open-settings'),
  openShortcuts: () => ipcRenderer.invoke('open-shortcuts'),
  closeShortcuts: () => ipcRenderer.invoke('close-shortcuts'),
  getStartupState: () => ipcRenderer.invoke('startup:get'),
  setStartupState: (enabled) => ipcRenderer.invoke('startup:set', Boolean(enabled)),
  getGlobalSettings: () => ipcRenderer.invoke('get-global-settings'),
  updateGlobalSettings: (settings) => ipcRenderer.invoke('update-global-settings', settings),
  getAudioState: () => ipcRenderer.invoke('get-audio-state'),
  resetAppCounts: () => ipcRenderer.invoke('reset-app-counts'),
  onAppCountsReset: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const subscription = () => callback();
    ipcRenderer.on('reset-app-counts', subscription);
    return () => ipcRenderer.removeListener('reset-app-counts', subscription);
  },
  startScrcpyUpdate: () => ipcRenderer.invoke('scrcpy-start-update'),
  retryInitialDownload: () => ipcRenderer.invoke('scrcpy-retry-initial-download'),
  onScrcpyLifecycleEvent: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const subscription = (_event, payload) => callback(payload);
    ipcRenderer.on('scrcpy-lifecycle-event', subscription);
    return () => ipcRenderer.removeListener('scrcpy-lifecycle-event', subscription);
  },
  onLauncherUpdateAvailable: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const subscription = (_event, payload) => callback(payload);
    ipcRenderer.on('launcher-update-available', subscription);
    return () => ipcRenderer.removeListener('launcher-update-available', subscription);
  },
  moveWindow: (deltaX, deltaY) => {
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
    ipcRenderer.send('move-window', deltaX, deltaY);
  },
  openExternal: (url) => {
    if (typeof url !== 'string') return Promise.resolve(false);
    return ipcRenderer.invoke('open-external', url);
  },
  onAudioStateChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const subscription = (_event, state) => callback(state);
    ipcRenderer.on('audio-state-changed', subscription);
    return () => ipcRenderer.removeListener('audio-state-changed', subscription);
  },
  onIconExtractionProgress: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const subscription = (_event, payload) => callback(payload);
    ipcRenderer.on('icon-extraction-progress', subscription);
    return () => ipcRenderer.removeListener('icon-extraction-progress', subscription);
  },
  confirmIconExtractionContinue: () => ipcRenderer.invoke('icon-extraction-continue'),
  onAutoHideCommand: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const subscription = (_event, payload) => callback(payload);
    ipcRenderer.on('auto-hide-command', subscription);
    return () => ipcRenderer.removeListener('auto-hide-command', subscription);
  },
  requestInitialAutoHideReveal: () => ipcRenderer.invoke('request-initial-auto-hide-reveal'),
  onInitialAutoHideRevealReady: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const subscription = () => callback();
    ipcRenderer.on('initial-auto-hide-reveal-ready', subscription);
    return () => ipcRenderer.removeListener('initial-auto-hide-reveal-ready', subscription);
  },
  onWifiConnected: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const subscription = (_event, target) => callback(target);
    ipcRenderer.on('wifi-connected', subscription);
    return () => ipcRenderer.removeListener('wifi-connected', subscription);
  },
  onWifiDisconnected: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const subscription = (_event, target) => callback(target);
    ipcRenderer.on('wifi-disconnected', subscription);
    return () => ipcRenderer.removeListener('wifi-disconnected', subscription);
  },
  quitApp: () => ipcRenderer.invoke('quit-app')
});
