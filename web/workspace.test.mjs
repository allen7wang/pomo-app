import assert from 'node:assert/strict';
import test from 'node:test';
import { configureWorkspace, landingView } from './workspace.mjs';
import { freshState, loadState, saveState, storageKey } from './storage.mjs';

test('a workspace can choose its landing view without an account, a deep link or active timer wins', () => {
  const state = freshState();
  assert.equal(landingView(state, ''), 'focus');
  for (const view of ['habitica', 'tasks', 'focus']) {
    configureWorkspace(state, view, 'keep', structuredClone(state));
    assert.equal(landingView(state, ''), view);
    assert.equal(landingView(state, 'review'), 'review');
  }
  configureWorkspace(state, 'tasks', 'study', structuredClone(state));
  assert.equal(state.settings.blockCount, 4);
  state.timer.phase = 'MANUAL_BREAK';
  assert.equal(landingView(state, ''), 'focus');
  assert.equal(landingView(state, 'tasks'), 'tasks');
});

test('configuration preserves concurrent unrelated edits and rejects conflicting previews atomically', () => {
  const state = freshState();
  const previous = structuredClone(state);
  state.settings.breakDuration = 9;
  configureWorkspace(state, 'tasks', 'workday', previous);
  assert.equal(state.settings.breakDuration, 9);
  assert.throws(() => configureWorkspace(state, 'habitica', 'keep', previous), /其他页面/);
  const staleTimes = structuredClone(state);
  state.settings.blockCount = 2;
  assert.throws(() => configureWorkspace(state, 'focus', 'classic', staleTimes), /其他页面/);
  assert.equal(state.homeView, 'tasks');
  assert.equal(state.settings.blockCount, 2);
});

test('opening v3 leaves stored bytes untouched, first save upgrades and malformed preferences use the default', () => {
  let raw = JSON.stringify({ version: 3, homeView: ['tasks'], histogram: { '2025-01-02': { minutes: 25, pomodoros: 1 } } });
  const storage = { getItem: key => key === storageKey ? raw : null, setItem: (_, value) => { raw = value; } };
  const before = raw;
  const loaded = loadState(storage);
  assert.equal(raw, before);
  assert.equal(loaded.state.homeView, null);
  assert.equal(loaded.dirty, false);
  configureWorkspace(loaded.state, 'tasks', 'keep', loaded.state);
  saveState(storage, loaded.state);
  assert.equal(JSON.parse(raw).version, 4);
  assert.equal(loadState(storage).state.histogram['2025-01-02'].minutes, 25);
  assert.equal(loadState(storage).state.homeView, 'tasks');
});
