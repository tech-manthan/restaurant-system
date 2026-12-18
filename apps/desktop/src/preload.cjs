// The only things the web app can ask of the computer: print to a network printer, and
// remember which Parosa server to use. Nothing else of Node or Electron is exposed.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("parosaDesktop", {
  printRaw: (host, port, base64) => ipcRenderer.invoke("parosa:print", { host, port, base64 }),
  version: () => ipcRenderer.invoke("parosa:version"),
});
