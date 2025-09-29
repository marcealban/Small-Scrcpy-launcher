const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('floatingButton', {
  setInteractivity: (interactive) => {
    ipcRenderer.send('floating-button-set-interactive', Boolean(interactive));
  },
  notifyClick: () => {
    ipcRenderer.send('floating-button-clicked');
  },
  onAutoHideModeChange: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, enabled) => callback(Boolean(enabled));
    ipcRenderer.on('auto-hide-mode-changed', handler);
    return () => ipcRenderer.removeListener('auto-hide-mode-changed', handler);
  },
  onAutoHidePinnedChange: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, pinned) => callback(Boolean(pinned));
    ipcRenderer.on('auto-hide-visibility', handler);
    return () => ipcRenderer.removeListener('auto-hide-visibility', handler);
  }
});
