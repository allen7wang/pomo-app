import assert from 'node:assert/strict';
import test from 'node:test';
import { initialState, importOriginal, validateState, upgradeStoredState } from './identity-state.mjs';
import { storageKey, legacyKey, schemaVersion } from './storage.mjs';

const backup = (v2=null,v1=null) => ({format:'pomo-identity-original',version:1,records:{[storageKey]:v2,[legacyKey]:v1}});
test('complete current state can be restored without changing its stored content', () => {
  const state=initialState();
  const source=JSON.stringify(state);
  assert.deepEqual(importOriginal(backup(source)),validateState(state));
  assert.equal(backup(source).records[storageKey],source);
});
test('empty, malformed, future or unrelated source keys never imply an existing owner backup', () => {
  assert.throws(()=>importOriginal(backup()));
  assert.throws(()=>importOriginal(backup('{')));
  assert.throws(()=>importOriginal(backup(JSON.stringify({...initialState(),version:schemaVersion+1}))));
  assert.throws(()=>importOriginal({...backup(JSON.stringify(initialState())),records:{[storageKey]:'{}',token:'private'}}));
  assert.throws(()=>validateState({version:2}));
});

test('formats 2 and 3 preserve existing history, plans and workspace data through format 4 migration', () => {
  const state = initialState();
  state.histogram['2026-12-08'] = { pomodoros: 1, minutes: 25, weekday: 'Monday',
    taskSessions: [{ id: 'session-one', taskId: 'task-one', title: 'Focus', minutes: 25, startedAt: 1 }] };
  const two = { ...state, version: 2 };
  delete two.plans; delete two.homeView; delete two.weeklyDrafts; delete two.weeklyImprovement;
  const planned = {...state, plans:{'2026-12-08':[{id:'plan-one',taskId:'task-one',title:'Focus',block:0,range:'04:00–07:00',estimate:1}]}};
  const three = { ...planned, version: 3 };
  delete three.homeView; delete three.weeklyDrafts; delete three.weeklyImprovement;
  for (const [original,expected] of [[two,state], [three,planned]]) {
    assert.deepEqual(upgradeStoredState(original), expected);
    assert.deepEqual(importOriginal(backup(JSON.stringify(original))), expected);
  }
});

test('old records with unknown or invalid data remain rejected rather than truncated', () => {
  const old = {...initialState(), version:2};
  delete old.plans; delete old.homeView; delete old.weeklyDrafts; delete old.weeklyImprovement;
  assert.throws(() => upgradeStoredState({...old, unknownHistory:['keep-me']}));
  assert.throws(() => upgradeStoredState({...old, histogram:{bad:{minutes: -1}}}));
});
