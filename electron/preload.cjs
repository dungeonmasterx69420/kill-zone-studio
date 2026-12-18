// Bridge between the app page and the program (folder pickers, version, updates).
// The page reads it as window.kzds (see src/ui/updates.ts).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kzds', {
  version: process.argv.find((a) => a.startsWith('--kzds-version='))?.slice(15) ?? '',
  pickFolder: (start) => ipcRenderer.invoke('kzds:pickFolder', start),
  pickFile: (filters) => ipcRenderer.invoke('kzds:pickFile', filters),
  checkForUpdates: () => ipcRenderer.invoke('kzds:checkForUpdates'),
  downloadUpdate: () => ipcRenderer.send('kzds:downloadUpdate'),
  installUpdate: () => ipcRenderer.send('kzds:installUpdate'),
  getSplash: () => ipcRenderer.invoke('kzds:getSplash'),
  setSplash: (on) => ipcRenderer.send('kzds:setSplash', on),
  getUpdateStatus: () => ipcRenderer.invoke('kzds:updateStatus'),
  onUpdate: (cb) => {
    const fn = (_ev, s) => cb(s);
    ipcRenderer.on('kzds:update', fn);
    return () => ipcRenderer.removeListener('kzds:update', fn);
  },
  openExternal: (url) => ipcRenderer.send('kzds:openExternal', url),
});
