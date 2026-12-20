"use strict";
// The app's window: nothing of Electron or Node is exposed, only a marker and
// the updater's few calls (electron/update.cjs), which main.cjs answers only
// for this window on the app's own origin.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("tradeUi", {
  desktop: true,
  update: {
    get: () => ipcRenderer.invoke("update:get"),
    check: () => ipcRenderer.invoke("update:check"),
    download: () => ipcRenderer.invoke("update:download"),
    install: () => ipcRenderer.invoke("update:install"),
    skip: (version) => ipcRenderer.invoke("update:skip", typeof version === "string" ? version : null),
    setAuto: (on) => ipcRenderer.invoke("update:auto", Boolean(on)),
    open: () => ipcRenderer.invoke("update:open"),
    /** State changes; returns the unsubscribe. */
    subscribe: (cb) => {
      const h = (_e, state) => cb(state);
      ipcRenderer.on("update:state", h);
      return () => ipcRenderer.removeListener("update:state", h);
    },
    /** The menu asks for the update ("update") or What's new ("whats-new") screen. */
    onShow: (cb) => {
      const h = (_e, what) => cb(what === "whats-new" ? "whats-new" : "update");
      ipcRenderer.on("update:show", h);
      return () => ipcRenderer.removeListener("update:show", h);
    },
  },
});
