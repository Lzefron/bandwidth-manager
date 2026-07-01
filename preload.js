const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  winMinimize: () => ipcRenderer.send('win-minimize'),
  winMaximize: () => ipcRenderer.send('win-maximize'),
  winClose: () => ipcRenderer.send('win-close'),
  startBackend: () => ipcRenderer.invoke('start-backend'),
  getBaseUrl: () => ipcRenderer.invoke('get-base-url'),
  onEngineStatus: (callback) => {
    ipcRenderer.on('engine-status', (_event, payload) => callback(payload));
  }
});
