'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, Menu, Notification } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const engine = require('./engine');

nativeTheme.themeSource = 'dark';
app.setAppUserModelId('app.framelite'); // needed for Windows notifications

const DEFAULTS = {
  saveDir: '', maxMB: 200, resolution: '1080p',
  codec: 'h264', speed: 'fast', hw: true, fps: 'Original', audioKbps: 128, format: 'mp4', onExists: 'rename',
};
let win;
const jobs = new Map(); // id -> ctl of the running compress/preview
const file = n => path.join(app.getPath('userData'), n);
const readJson = (n, d) => { try { return JSON.parse(fs.readFileSync(file(n), 'utf8')); } catch { return d; } };
const writeJson = (n, v) => fs.writeFileSync(file(n), JSON.stringify(v, null, 2));
const settings = () => {
  const s = { ...DEFAULTS, ...readJson('settings.json', {}) };
  if (!s.saveDir) s.saveDir = path.join(app.getPath('videos'), 'Compressed');
  return s;
};
const send = (ch, d) => win && !win.isDestroyed() && win.webContents.send(ch, d);

function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1000, height: 640, minWidth: 840, minHeight: 480, backgroundColor: '#1c1c1e', title: 'Framelite',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// ---- in-app updates (GitHub Releases, installed builds only)
let updater = null;
function initUpdater() {
  if (!app.isPackaged) return;
  try { updater = require('electron-updater').autoUpdater; } catch { return; }
  updater.autoDownload = true;
  updater.on('update-available', i => send('update', { state: 'downloading', version: i.version }));
  updater.on('update-not-available', () => send('update', { state: 'none' }));
  updater.on('update-downloaded', i => send('update', { state: 'ready', version: i.version }));
  updater.on('error', e => send('update', { state: 'error', message: String(e && e.message || e) }));
  updater.checkForUpdates().catch(() => {});
}
ipcMain.handle('update:check', async () => {
  if (!updater) return { state: 'dev' };
  try { await updater.checkForUpdates(); return { state: 'checking' }; } catch (e) { return { state: 'error', message: e.message }; }
});
ipcMain.handle('update:install', () => updater && updater.quitAndInstall());
ipcMain.handle('app:version', () => app.getVersion());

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

function newCtl(id) {
  const ctl = { onEncoder: enc => send('encoder', { id, enc }) };
  jobs.set(id, ctl);
  return ctl;
}
ipcMain.handle('compress', async (e, { id, info, opts }) => {
  const s = { ...settings(), ...opts };
  const ctl = newCtl(id);
  try {
    const r = await engine.compress(info, s, f => send('progress', { id, f }), ctl);
    if (r.skipped) return { skipped: true };
    const entry = {
      name: info.name, date: new Date().toISOString(), original: info.size, final: r.size,
      resolution: s.resolution, location: r.outPath,
    };
    writeJson('history.json', [entry, ...readJson('history.json', [])].slice(0, 500));
    return { ok: true, size: r.size, gpu: r.gpu, copied: r.copied };
  } catch (err) {
    return { error: err.message };
  } finally { jobs.delete(id); }
});
ipcMain.handle('preview', async (_e, { id, info, opts }) => {
  const ctl = newCtl(id);
  try {
    const r = await engine.preview(info, { ...settings(), ...opts }, f => send('progress', { id, f }), ctl);
    shell.openPath(r.outPath);
    return { ok: true, unchanged: r.unchanged };
  } catch (err) { return { error: err.message }; } finally { jobs.delete(id); }
});
ipcMain.handle('cancel', async (_e, id) => {
  const ctl = jobs.get(id);
  if (!ctl) return;
  ctl.cancelled = true;
  if (ctl.child) {
    if (ctl.paused) await engine.setPaused(ctl.child, false); // a suspended process can't exit cleanly
    ctl.child.kill();
  }
});
ipcMain.handle('pause', async (_e, id, paused) => {
  const ctl = jobs.get(id);
  if (!ctl) return false;
  ctl.paused = paused;
  await engine.setPaused(ctl.child, paused);
  return true;
});

// ---- when the queue finishes
ipcMain.handle('done', (_e, { count, failed, after }) => {
  if (Notification.isSupported()) {
    new Notification({ title: 'Framelite', body: `All done: ${count} video${count === 1 ? '' : 's'} compressed${failed ? `, ${failed} failed` : ''}.` }).show();
  }
  if (process.platform !== 'win32') return;
  if (after === 'sleep') spawn('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], { detached: true, windowsHide: true });
  if (after === 'shutdown') spawn('shutdown', ['/s', '/t', '60', '/c', 'Framelite finished compressing. Shutting down in 60 seconds.'], { windowsHide: true });
});
ipcMain.handle('power:abort', () => { if (process.platform === 'win32') spawn('shutdown', ['/a'], { windowsHide: true }); });

ipcMain.handle('history:get', () => readJson('history.json', []));
ipcMain.handle('history:clear', () => writeJson('history.json', []));
ipcMain.handle('open:file', (_e, p) => (fs.existsSync(p) ? shell.openPath(p) : 'File not found'));
ipcMain.handle('open:folder', (_e, p) => (fs.existsSync(p) ? (shell.showItemInFolder(p), '') : shell.openPath(path.dirname(p))));

app.whenReady().then(() => { createWindow(); initUpdater(); });
app.on('window-all-closed', () => {
  for (const ctl of jobs.values()) { ctl.cancelled = true; if (ctl.child) { if (ctl.paused) engine.setPaused(ctl.child, false); ctl.child.kill(); } }
  app.quit();
});
