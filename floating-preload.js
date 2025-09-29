const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('floatingButton', {
  setInteractivity: (interactive) => {
    ipcRenderer.send('floating-button-set-interactive', Boolean(interactive));
  },
  notifyClick: () => {
    ipcRenderer.send('floating-button-clicked');
  }
});
