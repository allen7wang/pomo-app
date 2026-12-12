import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createAmbient } from './qishi.mjs';

function fixture(localOnly = false) {
  const made = [], notices = [];
  const engine = createAmbient({
    localOnly, presets: [{ id: 'first', name: '合成样本', tracks: [{ file:'a.mp3', volume:50 },{ file:'b.mp3', volume:40 }] }],
    pageURL: 'http://127.0.0.1/habitica-pomodoro-web/', remember() {}, recall() {},
    onFallback(scene, preview) { notices.push([scene?.id, preview]); },
    createAudio() {
      const audio = {
        paused: true, src: '',
        addEventListener(type, callback) { if (type === 'error') this.fail = callback; },
        play() { this.paused = false; return Promise.resolve(); }, pause() { this.paused = true; },
        removeAttribute() { this.src = ''; }, load() {},
      };
      made.push(audio);
      return audio;
    },
  });
  return { made, notices, engine };
}

test('standalone audio uses only the packaged synthetic loop even with an upstream catalog', () => {
  const { made, engine } = fixture(true);
  const run = { enabled:true, running:true, phase:'focus', sessionId:'test', volume:.5 };
  assert.equal(engine.prepare(run).local,true);
  engine.reconcile(run);
  assert.equal(engine.preview(.25).local,true);
  assert.equal(made.length,2);
  assert.ok(made.every(a => a.src.endsWith('/audio/Soft%20Noise.wav')));
  assert.deepEqual(made.map(a => a.volume),[.5,.25]);
  engine.stopPreview();
  engine.stop();
  assert.ok(made.every(a => !a.src));
});

test('all failed tracks fall back only once, preserve pause/volume, and stop with the focus', () => {
  const { made, notices, engine } = fixture();
  const run = { enabled:true, running:true, phase:'focus', sessionId:'a', volume:.4 };
  engine.prepare(run); engine.reconcile(run);
  made[0].fail(); made[0].fail();
  assert.equal(made.length, 2);
  engine.reconcile({ ...run, running:false, volume:.2 });
  made[1].fail();
  assert.equal(made.length, 3);
  assert.deepEqual(notices, [['soft-noise', false]]);
  assert.equal(made[2].src, 'http://127.0.0.1/habitica-pomodoro-web/audio/Soft%20Noise.wav');
  assert.equal(made[2].paused, true);
  assert.equal(made[2].volume, .2);
  engine.reconcile(run);
  assert.equal(made[2].paused, false);
  assert.equal(made[2].loop, true);
  engine.stop();
  made[0].fail(); made[2].fail();
  assert.equal(made.length, 3);
  assert.equal(made[2].src, '');
});

test('preview fallback belongs to that preview and does not change the active focus or survive cancellation', () => {
  const { made, notices, engine } = fixture();
  engine.prepare({ enabled:true, running:true, volume:.3 });
  engine.preview(.5); made[2].fail(); made[3].fail();
  assert.deepEqual(notices, [['soft-noise', true]]);
  assert.equal(engine.scene.id, 'first');
  assert.equal(made[4].paused, false);
  engine.stopPreview(); made[2].fail();
  assert.equal(made[4].paused, true);
  assert.equal(made[0].paused, false);
  engine.stop();
});

test('bundled soft noise is non-silent four-second 16 kHz PCM', () => {
  const bytes = readFileSync(new URL('./audio/Soft Noise.wav', import.meta.url));
  assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
  assert.equal(bytes.readUInt16LE(20), 1);
  assert.equal(bytes.readUInt32LE(24), 16000);
  assert.equal(bytes.readUInt16LE(34), 16);
  assert.equal(bytes.readUInt32LE(40), 4 * 16000 * 2);
  assert.ok(bytes.subarray(44).some(byte => byte !== 0));
});
