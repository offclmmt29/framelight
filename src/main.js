'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const engine = require('./engine');

nativeTheme.themeSource = 'dark';

const DEFAULTS = {
  saveDir: '', maxMB: 200, resolution: '1080p',
  codec: 'h264', speed: 'fast', hw: true, fps: 'Original', audioKbps: 128, format: 'mp4', onExists: 'rename',
};
let win, cur = null;
const file = n => path.join(app.getPath('userData'), n);
const readJson = (n, d) => { try { return JSON.parse(fs.readFileSync(file(n), 'utf8')); } catch { return d; } };
const writeJson = (n, v) => fs.writeFileSync(file(n), JSON.stringify(v, null, 2));
const settings = () => {
  const s = { ...DEFAULTS, ...readJson('settings.json', {}) };
  if (!s.saveDir) s.saveDir = path.join(app.getPath('videos'), 'Compressed');
  return s;
};

function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 980, height: 640, minWidth: 820, minHeight: 480, backgroundColor: '#1c1c1e', title: 'Framelite',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

ipcMain.handle('settings:get', () => settings());
ipcMain.handle('settings:set', (_e, patch) => { writeJson('settings.json', { ...readJson('settings.json', {}), ...patch }); return settings(); });
ipcMain.handle('dialog:videos', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Videos', extensions: ['mp4', 'mov', 'mkv', 'avi', 'webm', 'wmv', 'm4v', 'flv', 'mts', 'm2ts'] }] });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('dialog:folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('probe', async (_e, p) => { try { return { info: await engine.probe(p) }; } catch (e) { return { error: e.message, name: path.basename(p) }; } });
ipcMain.handle('plan', (_e, info, opts) => engine.plan(info, opts));
ipcMain.handle('compress', async (e, { id, info, opts }) => {
  const s = { ...settings(), ...opts };
  const ctl = (cur = {});
  try {
    const r = await engine.compress(info, s, f => e.sender.send('progress', { id, f }), ctl);
    if (r.skipped) return { skipped: true };
    const entry = {
      name: info.name, date: new Date().toISOString(), original: info.size, final: r.size,
      resolution: s.resolution, location: r.outPath,
    };
    writeJson('history.json', [entry, ...readJson('history.json', [])].slice(0, 500));
    return { ok: true, size: r.size };
  } catch (err) {
    return { error: err.message };
  } finally { cur = null; }
});
ipcMain.handle('cancel', () => { if (cur) { cur.cancelled = true; cur.child && cur.child.kill(); } });
ipcMain.handle('history:get', () => readJson('history.json', []));
ipcMain.handle('history:clear', () => writeJson('history.json', []));
ipcMain.handle('open:file', (_e, p) => (fs.existsSync(p) ? shell.openPath(p) : 'File not found'));
ipcMain.handle('open:folder', (_e, p) => (fs.existsSync(p) ? (shell.showItemInFolder(p), '') : shell.openPath(path.dirname(p))));

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
