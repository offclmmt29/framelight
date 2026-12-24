'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const engine = require('../src/engine');

const info = { path: 'x.mp4', name: 'x.mp4', size: 1e9, duration: 600, width: 1920, height: 1080, fps: 30, hasAudio: true, videoBps: 12e6 };

test('plan keeps projected size under the limit with margin', () => {
  const p = engine.plan(info, { maxMB: 200, resolution: '1080p' });
  assert.ok(p.projected <= 200 * engine.MB * 0.99);
  assert.ok((p.videoBps + p.audioBps) * 600 / 8 <= 200 * engine.MB * 0.97 + 1);
});
test('never upscales', () => {
  const p = engine.plan({ ...info, height: 720, width: 1280 }, { maxMB: 200, resolution: '4K' });
  assert.strictEqual(p.outH, 720);
});
test('warns on low quality', () => {
  assert.strictEqual(engine.plan(info, { maxMB: 20, resolution: 'Original' }).warning, 'Very low quality');
  assert.strictEqual(engine.plan(info, { maxMB: 600, resolution: 'Original' }).warning, null);
});
test('small files are left unchanged', () => {
  const p = engine.plan({ ...info, size: 5e6 }, { maxMB: 200, resolution: 'Original' });
  assert.ok(p.alreadySmall);
});

const hasFfmpeg = spawnSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-version']).status === 0;
test('end-to-end: output never exceeds max, original untouched', { skip: !hasFfmpeg }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-'));
  const src = path.join(dir, 'in.mp4');
  spawnSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '20', '-c:v', 'libx264', '-b:v', '6M', '-c:a', 'aac', src]);
  const before = fs.statSync(src).size;
  const i = await engine.probe(src);
  const s = { saveDir: path.join(dir, 'out'), maxMB: 3, resolution: '480p', codec: 'h264', fps: 'Original', audioKbps: 128, format: 'mp4', onExists: 'rename' };
  const r = await engine.compress(i, s, () => {});
  assert.ok(r.size <= 3 * engine.MB, `size ${r.size}`);
  assert.strictEqual(fs.statSync(r.outPath).size, r.size);
  assert.strictEqual(fs.statSync(src).size, before);
});

test('preview makes a short clip and pause/resume does not break encoding', { skip: !hasFfmpeg }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-'));
  const src = path.join(dir, 'in.mp4');
  spawnSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine', '-t', '30', '-c:v', 'libx264', '-b:v', '4M', '-c:a', 'aac', src]);
  const i = await engine.probe(src);
  const s = { saveDir: path.join(dir, 'out'), maxMB: 2, resolution: 'Original', codec: 'h264', fps: 'Original', audioKbps: 96, format: 'mp4', onExists: 'rename', hw: false };
  const p = await engine.preview(i, s, () => {});
  assert.strictEqual(path.dirname(p.outPath), path.join(s.saveDir, 'Preview'));
  assert.strictEqual(path.basename(p.outPath), 'in_preview.mp4');
  const pi = await engine.probe(p.outPath);
  assert.ok(Math.abs(pi.duration - 10) < 0.6, `preview ${pi.duration}s`);
  const ctl = {};
  const run = engine.compress(i, s, () => {}, ctl);
  await new Promise(r => setTimeout(r, 400));
  ctl.paused = true; await engine.setPaused(ctl.child, true);
  await new Promise(r => setTimeout(r, 400));
  ctl.paused = false; await engine.setPaused(ctl.child, false);
  const r = await run;
  assert.ok(r.size <= 2 * engine.MB);
});

test('cut mode limits each file to its own size minus the cut', () => {
  const p = engine.plan(info, { cutPct: 50, maxMB: 1, resolution: 'Original' });
  assert.strictEqual(p.maxBytes, 5e8);
  assert.strictEqual(p.alreadySmall, false);
  const small = engine.plan({ ...info, size: 1e8, duration: 60 }, { cutPct: 90, maxMB: 1000, resolution: 'Original' });
  assert.strictEqual(small.maxBytes, 1e7);
  assert.strictEqual(small.alreadySmall, false);
});
