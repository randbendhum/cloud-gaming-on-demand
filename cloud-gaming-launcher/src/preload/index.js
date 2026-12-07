'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cloudGaming', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (updates) => ipcRenderer.invoke('config:save', updates),

  runDiagnostics: () => ipcRenderer.invoke('diagnostics:run'),
  listCloudCatalog: () => ipcRenderer.invoke('catalog:list'),

  listLocalSteamGames: () => ipcRenderer.invoke('local-steam:list'),
  packLocalGame: (appId) => ipcRenderer.invoke('local-steam:pack', appId),

  getSessionState: () => ipcRenderer.invoke('session:get-state'),
  startSession: (payload) => ipcRenderer.invoke('session:start', payload),
  stopSession: (payload) => ipcRenderer.invoke('session:stop', payload),

  setupAutoPair: () => ipcRenderer.invoke('setup:auto-pair'),
  setupOpenDesktop: () => ipcRenderer.invoke('setup:open-desktop'),
  setupPairSteamLink: () => ipcRenderer.invoke('setup:pair-steamlink'),
  setupSaveState: () => ipcRenderer.invoke('setup:save-state'),
  ensureSteamLink: () => ipcRenderer.invoke('steamlink:ensure'),

  destroyOrphanInstance: (instanceId) => ipcRenderer.invoke('vast:destroy-orphan', instanceId),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),

  onSessionUpdate: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('session:update', handler);
    return () => ipcRenderer.removeListener('session:update', handler);
  },

  onPackProgress: (callback) => {
    const handler = (_event, progress) => callback(progress);
    ipcRenderer.on('pack:progress', handler);
    return () => ipcRenderer.removeListener('pack:progress', handler);
  },
});
