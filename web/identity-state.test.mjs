import assert from 'node:assert/strict';
import test from 'node:test';
import { initialState, importOriginal, validateState } from './identity-state.mjs';
import { storageKey, legacyKey } from './storage.mjs';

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
  assert.throws(()=>importOriginal(backup(JSON.stringify({...initialState(),version:3}))));
  assert.throws(()=>importOriginal({...backup(JSON.stringify(initialState())),records:{[storageKey]:'{}',token:'private'}}));
  assert.throws(()=>validateState({version:2}));
});
