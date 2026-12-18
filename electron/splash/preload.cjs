// Bridge between the start-up splash (electron/splash/splash.js) and the program (electron/main.ts).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('splash', {
  onState: (cb) => { ipcRenderer.on('kzds:splash', (_ev, m) => cb(m)); ipcRenderer.send('kzds:splashListening'); },
  choose: (answer) => ipcRenderer.send('kzds:splashChoice', answer),
  done: () => ipcRenderer.send('kzds:splashDone'),
});
