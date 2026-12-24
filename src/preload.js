'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const inv = c => (...a) => ipcRenderer.invoke(c, ...a);
const on = c => cb => ipcRenderer.on(c, (_e, d) => cb(d));
contextBridge.exposeInMainWorld('api', {
  getSettings: inv('settings:get'), setSettings: inv('settings:set'),
  pickVideos: inv('dialog:videos'), pickFolder: inv('dialog:folder'),
  probe: inv('probe'), plan: inv('plan'), compress: inv('compress'), preview: inv('preview'),
  cancel: inv('cancel'), pause: inv('pause'), done: inv('done'), abortShutdown: inv('power:abort'),
  history: inv('history:get'), clearHistory: inv('history:clear'),
  openFile: inv('open:file'), openFolder: inv('open:folder'),
  checkUpdate: inv('update:check'), installUpdate: inv('update:install'), version: inv('app:version'),
  pathFor: f => webUtils.getPathForFile(f),
  onProgress: on('progress'), onEncoder: on('encoder'), onUpdate: on('update'),
});
