'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const inv = c => (...a) => ipcRenderer.invoke(c, ...a);
contextBridge.exposeInMainWorld('api', {
  getSettings: inv('settings:get'), setSettings: inv('settings:set'),
  pickVideos: inv('dialog:videos'), pickFolder: inv('dialog:folder'),
  probe: inv('probe'), plan: inv('plan'), compress: inv('compress'), cancel: inv('cancel'),
  history: inv('history:get'), clearHistory: inv('history:clear'),
  openFile: inv('open:file'), openFolder: inv('open:folder'),
  pathFor: f => webUtils.getPathForFile(f),
  onProgress: cb => ipcRenderer.on('progress', (_e, d) => cb(d)),
});
