'use strict';
// Compression engine: probing, bitrate planning, two-pass encoding, size verification.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MB = 1024 * 1024;
const SAFETY = 0.97; // aim 3% under the limit
const MIN_VIDEO_BPS = 40000;
const RES_HEIGHT = { '4K': 2160, '1080p': 1080, '720p': 720, '480p': 480 };
const NULL_DEV = process.platform === 'win32' ? 'NUL' : '/dev/null';

function binPath(pkg, envName, fallback) {
  if (process.env[envName]) return process.env[envName];
  try {
    let p = require(pkg);
    p = typeof p === 'string' ? p : p.path;
    p = p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    if (fs.existsSync(p)) return p;
  } catch (_) { /* fall through */ }
  return fallback;
}
const FFMPEG = () => binPath('ffmpeg-static', 'FFMPEG_PATH', 'ffmpeg');
const FFPROBE = () => binPath('ffprobe-static', 'FFPROBE_PATH', 'ffprobe');

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', d => (out += d));
    p.stderr.on('data', d => (err += d));
    p.on('error', reject);
    p.on('close', code => (code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').pop() || 'ffprobe failed'))));
  });
}

async function probe(file) {
  const json = JSON.parse(await run(FFPROBE(), ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
  const v = (json.streams || []).find(s => s.codec_type === 'video');
  if (!v) throw new Error('No video stream found');
  const a = (json.streams || []).find(s => s.codec_type === 'audio');
  const [n, d] = (v.avg_frame_rate || v.r_frame_rate || '30/1').split('/').map(Number);
  const duration = parseFloat(json.format.duration || v.duration);
  if (!(duration > 0)) throw new Error('Could not read duration');
  const size = fs.statSync(file).size;
  const totalBps = parseFloat(json.format.bit_rate) || (size * 8) / duration;
  const audioBps = a ? parseFloat(a.bit_rate) || 128000 : 0;
  return {
    path: file, name: path.basename(file), size, duration,
    width: v.width, height: v.height, fps: d ? n / d : 30,
    hasAudio: !!a, videoBps: Math.max(totalBps - audioBps, MIN_VIDEO_BPS),
  };
}

const even = n => Math.max(2, Math.round(n / 2) * 2);

// Pure planning: no I/O. opts: { maxMB | cutPct, resolution, audioKbps, fps }
function plan(info, opts) {
  // Cut mode: each file's own hard limit is its size minus the chosen cut. Size mode: one limit for all files.
  const maxBytes = opts.cutPct > 0 ? Math.max(1, Math.round(info.size * (1 - opts.cutPct / 100))) : opts.maxMB * MB;
  const targetH = RES_HEIGHT[opts.resolution];
  const outH = targetH ? Math.min(info.height, targetH) : info.height; // never upscale
  const k = outH / info.height;
  const outW = even(info.width * k);
  const outHe = even(outH);
  const downscale = outH < info.height;
  const fps = opts.fps && opts.fps !== 'Original' ? Math.min(Number(opts.fps), info.fps) : info.fps;

  let audioBps = info.hasAudio ? (opts.audioKbps || 128) * 1000 : 0;
  const budgetBps = (maxBytes * SAFETY * 8) / info.duration;
  if (audioBps && budgetBps - audioBps < budgetBps * 0.6) audioBps = Math.max(48000, Math.round(budgetBps * 0.15)); // tiny budgets: shrink audio
  let videoBps = Math.max(budgetBps - audioBps, MIN_VIDEO_BPS);
  videoBps = Math.min(videoBps, info.videoBps); // never inflate beyond the source

  const alreadySmall = info.size <= maxBytes && !downscale;
  const projected = alreadySmall ? info.size : Math.min(maxBytes, Math.round(((videoBps + audioBps) * info.duration) / 8 * 1.01));
  const bpp = videoBps / (outW * outHe * Math.max(fps, 1));
  let warning = null;
  if (!alreadySmall) {
    if (bpp < 0.035) warning = 'Very low quality';
    else if (bpp < 0.065) warning = 'Low quality';
  }
  return { videoBps: Math.floor(videoBps), audioBps, outW, outH: outHe, fps, alreadySmall, projected, warning, maxBytes };
}

function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  const { dir, name, ext } = path.parse(p);
  for (let i = 1; ; i++) {
    const c = path.join(dir, `${name} (${i})${ext}`);
    if (!fs.existsSync(c)) return c;
  }
}

function resolveOutput(info, s) {
  const ext = s.format === 'mkv' ? 'mkv' : 'mp4';
  const base = path.parse(info.name).name + '_compressed';
  let out = path.join(s.saveDir, `${base}.${ext}`);
  if (path.resolve(out) === path.resolve(info.path)) out = uniquePath(out); // originals are never touched
  if (fs.existsSync(out)) {
    if (s.onExists === 'skip') return null;
    if (s.onExists !== 'overwrite') out = uniquePath(out);
  }
  return out;
}

function ffmpeg(args, duration, onFrac, ctl) {
  return new Promise((resolve, reject) => {
    if (ctl.cancelled) return reject(new Error('Cancelled'));
    const p = spawn(FFMPEG(), ['-hide_banner', '-nostdin', '-progress', 'pipe:1', '-nostats', ...args], { windowsHide: true });
    ctl.child = p;
    if (ctl.paused) setPaused(p, true); // paused between passes: keep the next pass paused too
    let err = '', buf = '';
    p.stdout.on('data', d => {
      buf += d;
      const m = [...buf.matchAll(/out_time_(?:us|ms)=(\d+)/g)].pop();
      if (m) onFrac(Math.min(1, Number(m[1]) / 1e6 / duration));
      buf = buf.slice(-200);
    });
    p.stderr.on('data', d => (err = (err + d).slice(-2000)));
    p.on('error', reject);
    p.on('close', code => {
      ctl.child = null;
      if (ctl.cancelled) return reject(new Error('Cancelled'));
      code === 0 ? resolve() : reject(new Error(err.trim().split('\n').pop() || 'ffmpeg failed'));
    });
  });
}

const PRESETS = { fast: 'veryfast', balanced: 'faster', quality: 'medium' };
const HW = { h264: ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_videotoolbox'], h265: ['hevc_nvenc', 'hevc_qsv', 'hevc_amf', 'hevc_videotoolbox'] };
const hwCache = {};
// Find a working GPU encoder (NVENC / Quick Sync / AMF / VideoToolbox on Mac) by test-encoding a tiny clip. Cached.
async function detectHw(codec) {
  const c = codec === 'h265' ? 'h265' : 'h264';
  if (hwCache[c] !== undefined) return hwCache[c];
  let have = '';
  try { have = await run(FFMPEG(), ['-hide_banner', '-encoders']); } catch (_) { /* none */ }
  for (const name of HW[c]) {
    if (!have.includes(name)) continue;
    try {
      await run(FFMPEG(), ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.2', '-c:v', name, '-f', 'null', NULL_DEV]);
      return (hwCache[c] = name);
    } catch (_) { /* try next */ }
  }
  return (hwCache[c] = null);
}

// Input args; clip = { start, dur } trims to a short segment (used for previews).
const input = (info, clip) => ['-y', ...(clip ? ['-ss', String(clip.start), '-t', String(clip.dur)] : []), '-i', info.path];

function hwArgs(info, pl, s, enc, out, clip) {
  const a = [...input(info, clip), '-map', '0:v:0'];
  if (info.hasAudio) a.push('-map', '0:a:0');
  if (pl.outH < info.height) a.push('-vf', `scale=${pl.outW}:${pl.outH}:flags=bicubic`);
  if (pl.fps < info.fps - 0.01) a.push('-r', String(pl.fps));
  const b = pl.videoBps;
  const vt = enc.includes('videotoolbox');
  a.push('-c:v', enc, '-b:v', String(b));
  if (!vt) a.push('-maxrate', String(Math.round(b * 1.05)), '-bufsize', String(b * 2));
  a.push('-pix_fmt', 'yuv420p');
  if (enc.includes('nvenc')) a.push('-rc', 'vbr', '-preset', 'p4');
  else if (enc.includes('amf')) a.push('-rc', 'vbr_peak', '-quality', 'speed');
  if (enc.startsWith('hevc') && s.format !== 'mkv') a.push('-tag:v', 'hvc1');
  if (info.hasAudio) a.push('-c:a', 'aac', '-b:a', String(pl.audioBps));
  if (s.format !== 'mkv') a.push('-movflags', '+faststart');
  return [...a, out];
}

function encodeArgs(info, pl, s, pass, logBase, out, clip) {
  const hevc = s.codec === 'h265';
  const a = [...input(info, clip), '-map', '0:v:0'];
  if (pass === 2 && info.hasAudio) a.push('-map', '0:a:0');
  if (pl.outH < info.height) a.push('-vf', `scale=${pl.outW}:${pl.outH}:flags=lanczos`);
  if (pl.fps < info.fps - 0.01) a.push('-r', String(pl.fps));
  a.push('-c:v', hevc ? 'libx265' : 'libx264', '-b:v', String(pl.videoBps), '-preset', PRESETS[s.speed] || PRESETS.fast, '-pix_fmt', 'yuv420p');
  if (hevc) a.push('-x265-params', `pass=${pass}:stats=${logBase}.x265:log-level=error`);
  else a.push('-pass', String(pass), '-passlogfile', logBase);
  if (hevc && s.format !== 'mkv') a.push('-tag:v', 'hvc1');
  if (pass === 1) return [...a, '-an', '-f', 'null', NULL_DEV];
  if (info.hasAudio) a.push('-c:a', 'aac', '-b:a', String(pl.audioBps));
  if (s.format !== 'mkv') a.push('-movflags', '+faststart');
  return [...a, out];
}

const tmpBase = () => path.join(os.tmpdir(), 'framelite-' + process.pid + '-' + Date.now());
const cleanLogs = b => [b + '-0.log', b + '-0.log.mbtree', b + '.x265', b + '.x265.cutree'].forEach(f => fs.rmSync(f, { force: true }));

// One encode at cur.videoBps. Tries the GPU encoder `hw` first, falls back to CPU two-pass.
// Returns the GPU encoder used, or null for CPU. Reports which one via ctl.onEncoder.
async function encodeOnce(info, cur, s, hw, out, logBase, onFrac, ctl, clip) {
  const dur = clip ? clip.dur : info.duration;
  if (hw) {
    ctl.onEncoder && ctl.onEncoder('GPU');
    try {
      await ffmpeg(hwArgs(info, cur, s, hw, out, clip), dur, onFrac, ctl);
      return hw;
    } catch (e) {
      if (ctl.cancelled) throw e;
      cur = { ...cur, videoBps: Math.floor(cur.videoBps / 0.95) }; // undo the GPU margin
    }
  }
  ctl.onEncoder && ctl.onEncoder('CPU');
  await ffmpeg(encodeArgs(info, cur, s, 1, logBase, out, clip), dur, f => onFrac(f * 0.4), ctl);
  await ffmpeg(encodeArgs(info, cur, s, 2, logBase, out, clip), dur, f => onFrac(0.4 + f * 0.6), ctl);
  return null;
}

// Encode; verify the final size; re-encode lower if over the hard limit.
// settings: { saveDir, maxMB, resolution, codec, fps, audioKbps, format, onExists, speed, hw }
// ctl: { cancelled, child, onEncoder(label) } shared with the caller for cancel/pause.
async function compress(info, settings, onProgress, ctl = {}) {
  const pl = plan(info, settings);
  fs.mkdirSync(settings.saveDir, { recursive: true });
  const out = resolveOutput(info, settings);
  if (!out) return { skipped: true };
  if (pl.alreadySmall) {
    fs.copyFileSync(info.path, out);
    onProgress(1);
    return { outPath: out, size: info.size, copied: true };
  }
  const tmp = out + '.part' + path.extname(out);
  const logBase = tmpBase();
  const MAX_TRIES = 5;
  let hw = settings.hw === false ? null : await detectHw(settings.codec);
  let bps = hw ? pl.videoBps * 0.95 : pl.videoBps; // GPU rate control is looser: aim a little lower
  try {
    for (let t = 0; t < MAX_TRIES; t++) {
      if (t > 0) onProgress(0); // retry starts the bar over
      hw = await encodeOnce(info, { ...pl, videoBps: Math.floor(bps) }, settings, hw, tmp, logBase, onProgress, ctl);
      const size = fs.statSync(tmp).size;
      if (size <= pl.maxBytes) {
        fs.renameSync(tmp, out); // overwrites only when user chose overwrite (resolveOutput)
        onProgress(1);
        return { outPath: out, size, attempts: t + 1, gpu: !!hw };
      }
      // Over the hard limit: scale bitrate down by the overshoot plus extra margin.
      bps = bps * (pl.maxBytes / size) * 0.95;
      // The GPU can't hit tight limits reliably: finish the job on the CPU two-pass encoder.
      if (hw) { hw = null; bps = pl.videoBps * 0.97; continue; }
      if (bps < MIN_VIDEO_BPS) break;
    }
    throw new Error('Could not fit under the max size');
  } finally {
    fs.rmSync(tmp, { force: true });
    cleanLogs(logBase);
  }
}

// 10-second sample from the middle of the video at the bitrate the full job would use.
async function preview(info, settings, onProgress, ctl = {}) {
  const pl = plan(info, settings);
  if (pl.alreadySmall) return { outPath: info.path, unchanged: true };
  const dur = Math.min(10, info.duration);
  const clip = { start: Math.max(0, info.duration / 2 - dur / 2), dur };
  // Saved in a "Preview" folder inside the destination (never temp), so it's easy to find and delete.
  // Never overwrites an earlier preview.
  const dir = path.join(settings.saveDir, 'Preview');
  fs.mkdirSync(dir, { recursive: true });
  const out = uniquePath(path.join(dir, `${path.parse(info.name).name}_preview.${settings.format === 'mkv' ? 'mkv' : 'mp4'}`));
  const logBase = tmpBase();
  const hw = settings.hw === false ? null : await detectHw(settings.codec);
  try {
    const used = await encodeOnce(info, { ...pl, videoBps: Math.floor(hw ? pl.videoBps * 0.95 : pl.videoBps) }, settings, hw, out, logBase, onProgress, ctl, clip);
    return { outPath: out, gpu: !!used };
  } catch (e) {
    fs.rmSync(out, { force: true });
    throw e;
  } finally { cleanLogs(logBase); }
}

// Pause / resume a running ffmpeg. Windows has no SIGSTOP, so use NtSuspendProcess via PowerShell.
function setPaused(child, paused) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  if (process.platform !== 'win32') { child.kill(paused ? 'SIGSTOP' : 'SIGCONT'); return Promise.resolve(); }
  const fn = paused ? 'NtSuspendProcess' : 'NtResumeProcess';
  const ps = `$s='[DllImport("ntdll.dll")] public static extern int ${fn}(IntPtr h);';` +
    `$t=Add-Type -MemberDefinition $s -Name N -Namespace W -PassThru;` +
    `$t::${fn}((Get-Process -Id ${child.pid}).Handle)`;
  return new Promise(res => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true });
    p.on('close', res); p.on('error', res);
  });
}

module.exports = { detectHw, probe, plan, compress, preview, setPaused, resolveOutput, MB, SAFETY };
