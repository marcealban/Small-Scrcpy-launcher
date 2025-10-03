const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('floatingButton', {
  setInteractivity: (interactive) => {
    ipcRenderer.send('floating-button-set-interactive', Boolean(interactive));
  },
  notifyClick: () => {
    ipcRenderer.send('floating-button-clicked');
  },
  onCursorPosition: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, payload) => callback(payload || {});
    ipcRenderer.on('floating-button-cursor-position', handler);
    return () => ipcRenderer.removeListener('floating-button-cursor-position', handler);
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
  },
  onInitialRevealCommand: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = () => callback();
    ipcRenderer.on('floating-button-initial-reveal', handler);
    return () => ipcRenderer.removeListener('floating-button-initial-reveal', handler);
  },
  reportInitialRevealComplete: () => {
    ipcRenderer.send('floating-button-initial-reveal-complete');
  },
  showContextMenu: () => {
    ipcRenderer.send('floating-button-context-menu');
  }
});
