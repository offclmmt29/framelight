'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = b => (b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB');
const pct = (a, b) => Math.max(0, Math.round((1 - a / b) * 100));
const ICON = {
  pause: '<svg viewBox="0 0 12 12"><rect x="2.5" y="2" width="2.5" height="8" rx=".5"/><rect x="7" y="2" width="2.5" height="8" rx=".5"/></svg>',
  play: '<svg viewBox="0 0 12 12"><path d="M3.5 2l6.5 4-6.5 4z"/></svg>',
  x: '<svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg>',
};
// status: queued | run | paused | preview | done | error | skipped
let S = {}, queue = [], running = false, stopping = false, nextId = 1;
const busy = q => ['run', 'paused', 'preview'].includes(q.status);

// ---- tabs
document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
  document.querySelectorAll('.tab,.view').forEach(e => e.classList.remove('on'));
  t.classList.add('on'); $(t.dataset.t).classList.add('on');
  if (t.dataset.t === 'history') renderHistory();
});

// ---- banner (updates, shutdown countdown)
function banner(text, btn, fn) {
  $('btext').textContent = text; $('bbtn').textContent = btn; $('bbtn').onclick = fn;
  $('banner').classList.toggle('on', !!text);
}

// ---- queue
const sizeMode = () => $('kind').value === 'size';
const opts = () => ({ maxMB: Math.max(1, Number($('max').value) || 1), cutPct: sizeMode() ? null : Number($('cut').value), resolution: $('res').value });
const folderName = p => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
const showDest = () => { $('dest').value = folderName(S.saveDir); $('dest').title = S.saveDir || ''; };
async function replan() {
  const o = { ...S, ...opts() };
  for (const q of queue) if (q.info) q.plan = await api.plan(q.info, o);
  render();
}
function statusCell(q) {
  const w = q.status === 'done' ? 100 : Math.round((q.f || 0) * 100);
  let txt, cls = '';
  switch (q.status) {
    case 'done': txt = '100%'; break;
    case 'run': txt = w + '%'; break;
    case 'preview': txt = 'Preview ' + w + '%'; break;
    case 'paused': txt = 'Paused'; cls = 'ps'; break;
    case 'error': txt = 'Failed'; cls = 'err'; break;
    case 'skipped': txt = 'Skipped'; cls = 'st'; break;
    default: txt = 'Queued'; cls = 'st';
  }
  const tag = q.enc && q.status !== 'queued' ? ` <span class="tag" title="Encoded with ${q.enc === 'GPU' ? 'graphics card' : 'processor'}">${q.enc}</span>` : '';
  return `<div class="pg"><div class="tr"><i style="width:${w}%"></i></div><b class="${cls}" title="${esc(q.error || '')}">${txt}</b>${tag}</div>${q.status === 'error' && q.error ? `<div class="why" title="${esc(q.error)}">${esc(q.error)}</div>` : ''}`;
}
function actions(q) {
  const x = `<button class="ib x" data-a="x" title="${busy(q) ? 'Cancel' : 'Remove from list'}">${ICON.x}</button>`;
  if (q.status === 'run') return `<button class="ib" data-a="pause" title="Pause">${ICON.pause}</button>` + x;
  if (q.status === 'paused') return `<button class="ib" data-a="resume" title="Resume">${ICON.play}</button>` + x;
  return x;
}
function render() {
  $('empty').style.display = queue.length ? 'none' : '';
  $('rows').innerHTML = queue.map(q => {
    if (!q.info) return `<tr data-id="${q.id}"><td class="n">${esc(q.name)}</td><td colspan="4" class="w">${esc(q.error)}</td><td></td><td class="a"><div class="act">${actions(q)}</div></td></tr>`;
    const p = q.plan, done = q.status === 'done';
    const warn = p.warning ? `<span class="w">⚠ ${p.warning}</span>` : '<span class="none">—</span>';
    return `<tr data-id="${q.id}"><td class="n" title="${esc(q.info.path)}">${esc(q.info.name)}</td><td>${fmt(q.info.size)}</td>
      <td>${done ? fmt(q.final) : p.alreadySmall ? 'Unchanged' : fmt(p.projected)}</td>
      <td class="sv">${pct(done ? q.final : p.projected, q.info.size)}%</td><td>${warn}</td>
      <td>${statusCell(q)}</td><td class="a"><div class="act">${actions(q)}</div></td></tr>`;
  }).join('');
  const ok = queue.filter(q => q.info);
  const tot = ok.reduce((a, q) => a + q.info.size, 0), proj = ok.reduce((a, q) => a + q.plan.projected, 0);
  $('f1').textContent = `${ok.length} video${ok.length === 1 ? '' : 's'} · ${fmt(tot)} total`;
  $('f2').textContent = ok.length ? `Projected total: ${fmt(proj)} · Saved ${pct(proj, tot)}%` : '';
}
async function add(paths) {
  const known = new Set(queue.map(q => q.info && q.info.path));
  for (const p of paths) {
    if (!p || known.has(p)) continue;
    known.add(p);
    const r = await api.probe(p);
    queue.push(r.error ? { id: nextId++, name: r.name, error: r.error, status: 'error' } : { id: nextId++, info: r.info, status: 'queued', f: 0 });
  }
  await replan();
}
$('add').onclick = async () => add(await api.pickVideos());
$('clear').onclick = () => { queue = queue.filter(busy); render(); };
$('max').oninput = replan; $('res').onchange = replan; $('cut').onchange = replan;
$('kind').onchange = () => { $('cut').style.display = sizeMode() ? 'none' : ''; $('mbw').style.display = sizeMode() ? '' : 'none'; replan(); };
// drag the grip in the Name header to resize that column (width kept in a CSS variable so render() doesn't lose it)
{ const th = document.querySelector('#compress th'), rz = document.createElement('div'); rz.className = 'rz'; rz.title = 'Drag to resize'; th.appendChild(rz);
  rz.addEventListener('mousedown', e => { e.preventDefault(); const x0 = e.clientX, w0 = th.offsetWidth; rz.classList.add('on');
    const mv = ev => document.documentElement.style.setProperty('--nw', Math.max(120, Math.min(520, w0 + ev.clientX - x0)) + 'px');
    const up = () => { rz.classList.remove('on'); removeEventListener('mousemove', mv); removeEventListener('mouseup', up); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up); }); }
$('browse').onclick = async () => { const d = await api.pickFolder(); if (d) { S = await api.setSettings({ saveDir: d }); showDest(); } };
document.addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drag'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drag'); });
document.addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('drag'); add([...e.dataTransfer.files].map(f => api.pathFor(f))); });
const byId = id => queue.find(x => x.id === Number(id));
api.onProgress(({ id, f }) => { const q = byId(id); if (q && q.status !== 'paused') { q.f = f; render(); } });
api.onEncoder(({ id, enc }) => { const q = byId(id); if (q) { q.enc = enc; render(); } });

// row buttons: pause / resume / cancel-remove
$('rows').addEventListener('click', async e => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const q = byId(b.closest('tr').dataset.id); if (!q) return;
  const a = b.dataset.a;
  if (a === 'pause' || a === 'resume') {
    b.disabled = true;
    if (await api.pause(q.id, a === 'pause')) q.status = a === 'pause' ? 'paused' : (q.mode || 'run');
    render();
  } else {
    queue = queue.filter(x => x !== q);
    if (busy(q)) { q.removed = true; api.cancel(q.id); }
    render();
  }
});

// right-click menu: move to top / move up / preview
const menu = $('menu'); let menuQ = null;
$('rows').addEventListener('contextmenu', e => {
  const tr = e.target.closest('tr'); if (!tr) return;
  e.preventDefault();
  menuQ = byId(tr.dataset.id); if (!menuQ || !menuQ.info) return;
  const queued = queue.filter(x => x.status === 'queued' && x.info), i = queued.indexOf(menuQ);
  const set = (m, on) => { menu.querySelector(`[data-m="${m}"]`).className = on ? '' : 'off'; };
  set('top', i > 0); set('up', i > 0);
  set('preview', !running && !queue.some(busy) && !menuQ.plan.alreadySmall);
  menu.style.display = 'block';
  menu.style.left = Math.min(e.clientX, innerWidth - menu.offsetWidth - 4) + 'px';
  menu.style.top = Math.min(e.clientY, innerHeight - menu.offsetHeight - 4) + 'px';
});
const hideMenu = () => { menu.style.display = 'none'; };
addEventListener('click', e => { if (!menu.contains(e.target)) hideMenu(); });
addEventListener('blur', hideMenu); $('rows').parentElement.addEventListener('scroll', hideMenu);
menu.addEventListener('click', async e => {
  const d = e.target.closest('[data-m]'); const q = menuQ; hideMenu();
  if (!d || !q || !queue.includes(q)) return;
  const queued = queue.filter(x => x.status === 'queued' && x.info);
  if (d.dataset.m === 'top' || d.dataset.m === 'up') {
    const target = d.dataset.m === 'top' ? queued[0] : queued[queued.indexOf(q) - 1];
    if (!target || target === q) return;
    queue.splice(queue.indexOf(q), 1);
    queue.splice(queue.indexOf(target), 0, q);
    render();
  } else if (d.dataset.m === 'preview') {
    q.prevStatus = q.status; q.status = 'preview'; q.mode = 'preview'; q.f = 0; q.error = ''; render();
    const r = await api.preview({ id: q.id, info: q.info, opts: opts() });
    q.status = q.prevStatus || 'queued'; q.mode = null; q.f = 0;
    if (r.error && r.error !== 'Cancelled') { q.status = 'error'; q.error = 'Preview failed: ' + r.error; }
    render();
  }
});

// ---- run the queue in its current order (order can change while running)
$('go').onclick = async () => {
  if (running) {
    stopping = true;
    const cur = queue.find(q => q.status === 'run' || q.status === 'paused');
    if (cur) api.cancel(cur.id);
    return;
  }
  if (queue.some(busy)) return; // a preview is running
  for (const q of queue) if (q.info && q.status === 'error') { q.status = 'queued'; q.error = ''; }
  running = true; stopping = false; $('go').textContent = 'Stop';
  let count = 0, failed = 0;
  for (;;) {
    const q = queue.find(x => x.info && x.status === 'queued');
    if (!q || stopping) break;
    q.status = 'run'; q.mode = 'run'; q.f = 0; q.error = ''; q.enc = null; render();
    const r = await api.compress({ id: q.id, info: q.info, opts: opts() });
    q.mode = null;
    if (q.removed) continue;
    if (r.ok) { q.status = 'done'; q.final = r.size; if (r.copied) q.enc = null; count++; }
    else if (r.skipped) q.status = 'skipped';
    else if (r.error === 'Cancelled') { q.status = 'queued'; q.f = 0; q.enc = null; }
    else { q.status = 'error'; q.error = r.error; q.f = 0; failed++; }
    render();
  }
  const finished = !stopping;
  running = false; $('go').textContent = 'Compress All';
  if (finished && count + failed > 0) {
    const after = $('after').value;
    api.done({ count, failed, after });
    if (after === 'shutdown') banner('Shutting down in 60 seconds.', 'Cancel shutdown', () => { api.abortShutdown(); banner(''); });
    $('after').value = 'none';
  }
  render();
};

// ---- history
async function renderHistory() {
  const h = await api.history();
  $('hempty').style.display = h.length ? 'none' : '';
  $('hrows').innerHTML = h.map((e, i) => `<tr><td class="n">${esc(e.name)}</td><td>${new Date(e.date).toLocaleString()}</td><td>${fmt(e.original)}</td><td>${fmt(e.final)}</td><td>${esc(e.resolution)}</td>
    <td class="n sub" title="${esc(e.location)}">${esc(e.location)}</td><td><button class="btn sm" data-f="${i}">Open file</button> <button class="btn sm" data-d="${i}">Open folder</button></td></tr>`).join('');
  $('hrows').querySelectorAll('button').forEach(b => b.onclick = () => (b.dataset.f !== undefined ? api.openFile(h[b.dataset.f].location) : api.openFolder(h[b.dataset.d].location)));
}
$('hclear').onclick = async () => { await api.clearHistory(); renderHistory(); };

// ---- settings
const map = { s_max: 'maxMB', s_res: 'resolution', s_exists: 'onExists', s_codec: 'codec', s_fps: 'fps', s_audio: 'audioKbps', s_format: 'format', s_speed: 'speed', s_hw: 'hw' };
function fillSettings() {
  $('s_dir').value = S.saveDir;
  for (const [id, k] of Object.entries(map)) $(id).value = String(S[k]);
  showDest();
}
for (const [id, k] of Object.entries(map)) $(id).onchange = async () => {
  const v = $(id).type === 'number' ? Math.max(1, Number($(id).value) || 1) : k === 'audioKbps' ? Number($(id).value) : k === 'hw' ? $(id).value === 'true' : $(id).value;
  S = await api.setSettings({ [k]: v });
  if (k === 'maxMB') $('max').value = v;
  if (k === 'resolution') $('res').value = v;
  replan();
};
$('s_browse').onclick = async () => { const d = await api.pickFolder(); if (d) { S = await api.setSettings({ saveDir: d }); fillSettings(); } };

// ---- updates
const ustat = t => { $('ustat').textContent = t; };
api.onUpdate(u => {
  if (u.state === 'downloading') ustat(`Downloading ${u.version}…`);
  else if (u.state === 'none') ustat('Up to date');
  else if (u.state === 'error') ustat('Update check failed');
  else if (u.state === 'ready') {
    ustat(`Version ${u.version} ready`);
    banner(`Framelite ${u.version} is ready to install.`, 'Restart to update', () => {
      if (running && !confirm('A compression is running and will stop. Restart now?')) return;
      api.installUpdate();
    });
  }
});
$('ucheck').onclick = async () => { ustat('Checking…'); const r = await api.checkUpdate(); if (r.state === 'dev') ustat('Updates work in the installed app'); };

(async () => {
  S = await api.getSettings(); fillSettings();
  $('max').value = S.maxMB; $('res').value = S.resolution;
  $('ver').textContent = await api.version();
  render();
})();
