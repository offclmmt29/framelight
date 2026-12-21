'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = b => (b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB');
let S = {}, queue = [], running = false, nextId = 1;

// ---- tabs
document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
  document.querySelectorAll('.tab,.view').forEach(e => e.classList.remove('on'));
  t.classList.add('on'); $(t.dataset.t).classList.add('on');
  if (t.dataset.t === 'history') renderHistory();
});

// ---- queue
const opts = () => ({ ...S, maxMB: Math.max(1, Number($('max').value) || 1), resolution: $('res').value });
async function replan() {
  for (const q of queue) q.plan = await api.plan(q.info, opts());
  render();
}
function render() {
  $('empty').style.display = queue.length ? 'none' : '';
  $('rows').innerHTML = queue.map(q => {
    const p = q.plan;
    if (q.error && !q.info) return `<tr><td class="n">${esc(q.name)}</td><td colspan="4" class="w">${esc(q.error)}</td><td></td></tr>`;
    const saved = Math.max(0, Math.round((1 - p.projected / q.info.size) * 100));
    const st = q.status === 'done' ? '100%' : q.status === 'run' ? Math.round(q.f * 100) + '%' : q.status === 'error' ? 'Failed' : q.status === 'skipped' ? 'Skipped' : 'Queued';
    const cls = q.status === 'error' ? 'err' : /%/.test(st) ? '' : 'st';
    const warn = p.warning ? `<span class="w">⚠ ${p.warning}</span>` : '<span class="none">—</span>';
    return `<tr><td class="n" title="${esc(q.info.path)}">${esc(q.info.name)}</td><td>${fmt(q.info.size)}</td>
      <td>${q.status === 'done' ? fmt(q.final) : (p.alreadySmall ? 'Unchanged' : fmt(p.projected))}</td>
      <td class="sv">${q.status === 'done' ? Math.max(0, Math.round((1 - q.final / q.info.size) * 100)) : saved}%</td><td>${warn}</td>
      <td><div class="pg"><div class="tr"><i style="width:${q.status === 'done' ? 100 : Math.round((q.f || 0) * 100)}%"></i></div><b class="${cls}" title="${esc(q.error || '')}">${st}</b></div></td></tr>`;
  }).join('');
  const ok = queue.filter(q => q.info);
  const tot = ok.reduce((a, q) => a + q.info.size, 0), proj = ok.reduce((a, q) => a + q.plan.projected, 0);
  $('f1').textContent = `${ok.length} video${ok.length === 1 ? '' : 's'} · ${fmt(tot)} total`;
  $('f2').textContent = ok.length ? `Projected total: ${fmt(proj)} · Saved ${Math.max(0, Math.round((1 - proj / tot) * 100))}%` : '';
}
async function add(paths) {
  const known = new Set(queue.map(q => q.info && q.info.path));
  for (const p of paths) {
    if (known.has(p)) continue;
    const r = await api.probe(p);
    queue.push(r.error ? { id: nextId++, name: r.name, error: r.error } : { id: nextId++, info: r.info, status: 'queued', f: 0 });
  }
  await replan();
}
$('add').onclick = async () => add(await api.pickVideos());
$('clear').onclick = () => { if (!running) { queue = []; render(); } };
$('max').oninput = replan; $('res').onchange = replan;
$('browse').onclick = async () => { const d = await api.pickFolder(); if (d) { S = await api.setSettings({ saveDir: d }); $('dest').value = S.saveDir; } };
document.addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drag'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drag'); });
document.addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('drag'); add([...e.dataTransfer.files].map(f => api.pathFor(f))); });
api.onProgress(({ id, f }) => { const q = queue.find(x => x.id === id); if (q) { q.f = f; render(); } });

$('go').onclick = async () => {
  if (running) { api.cancel(); running = false; return; }
  const todo = queue.filter(q => q.info && q.status !== 'done');
  if (!todo.length) return;
  running = true; $('go').textContent = 'Cancel'; $('clear').disabled = $('add').disabled = true;
  S = await api.getSettings();
  for (const q of todo) {
    if (!running) break;
    q.status = 'run'; q.f = 0; q.error = ''; render();
    const r = await api.compress({ id: q.id, info: q.info, opts: opts() });
    if (r.ok) { q.status = 'done'; q.final = r.size; } else if (r.skipped) q.status = 'skipped'; else { q.status = r.error === 'Cancelled' ? 'queued' : 'error'; q.error = r.error; q.f = 0; }
    render();
  }
  running = false; $('go').textContent = 'Compress All'; $('clear').disabled = $('add').disabled = false;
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
  $('dest').value = S.saveDir;
}
for (const [id, k] of Object.entries(map)) $(id).onchange = async () => {
  const v = $(id).type === 'number' ? Math.max(1, Number($(id).value) || 1) : k === 'audioKbps' ? Number($(id).value) : k === 'hw' ? $(id).value === 'true' : $(id).value;
  S = await api.setSettings({ [k]: v });
  if (k === 'maxMB') $('max').value = v; if (k === 'resolution') $('res').value = v;
  replan();
};
$('s_browse').onclick = async () => { const d = await api.pickFolder(); if (d) { S = await api.setSettings({ saveDir: d }); fillSettings(); } };

(async () => { S = await api.getSettings(); fillSettings(); $('max').value = S.maxMB; $('res').value = S.resolution; render(); })();
