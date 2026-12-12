import assert from 'node:assert/strict';
import test from 'node:test';
import { startPomodoro } from './model.mjs';
import { calendarBlocks } from './plan-calendar.mjs';
import { savePlan } from './plans.mjs';
import { freshState, storageKey } from './storage.mjs';
import { addTask } from './tasks.mjs';
import { applyLocalChange, confirmedCalendar } from './state-changes.mjs';

const day = '2026-10-12';
const now = new Date(2026, 9, 12, 12).getTime();
const full = { setItem() { throw new DOMException('Full', 'QuotaExceededError'); } };
const withTask = () => {
  const state = freshState();
  const task = addTask(state.topThree, day, 0, '准备讲义', null);
  savePlan(state, now, { day, taskId: task.id, block: 3, estimate: 1, previousId: null });
  return state;
};
const storageOf = state => ({ getItem: key => key === storageKey ? JSON.stringify(state) : null });

test('ordinary edits require persistence by default and retain the original task when full', () => {
  const state = withTask(), before = structuredClone(state);
  const outcome = applyLocalChange(full, state, now, draft => {
    draft.topThree.history[day].taskGroups[0].pop();
    return { message: '已删除', effects: [{ kind: 'reward' }] };
  });
  assert.equal(outcome.writable, false);
  assert.match(outcome.failure.message, /未能保存/);
  assert.equal(outcome.result, null);
  assert.deepEqual(outcome.effects, []);
  assert.deepEqual(outcome.state, before);
  assert.deepEqual(state, before);
});

test('read-only browser storage blocks edits but allows explicit temporary focus', () => {
  const state = freshState();
  let ran = false;
  const blocked = applyLocalChange(full, state, now, () => { ran = true; }, { writable: false });
  assert.equal(ran, false);
  assert.match(blocked.failure.message, /不可写/);
  const focus = applyLocalChange(full, state, now, startPomodoro, { writable: false, requireSave: false });
  assert.equal(focus.failure, null);
  assert.equal(focus.state.timer.running, true);
  assert.equal(focus.writable, false);
});

test('a failed edit never leaks into a due focus settlement or its durable snapshot', () => {
  const state = freshState();
  startPomodoro(state, now);
  const storage = { setItem(key, value) { assert.equal(key, storageKey); this.saved = JSON.parse(value); } };
  const outcome = applyLocalChange(storage, state, state.timer.endsAt, draft => {
    draft.settings.pomoDurationMins = 60;
    throw new Error('计划已变化');
  });
  assert.match(outcome.failure.message, /已变化/);
  assert.equal(storage.saved.settings.pomoDurationMins, 25);
  assert.equal(storage.saved.histogram[day].pomodoros, 1);
  assert.deepEqual(outcome.state, storage.saved);
});

test('a temporary completion keeps local alerts and never returns uncommitted external effects', () => {
  const state = freshState();
  state.settings.pomoHabitPlus = true;
  startPomodoro(state, now, { owner: 'synthetic-owner' });
  const deadline = state.timer.endsAt;
  const durable = applyLocalChange({ setItem() {} }, structuredClone(state), deadline);
  assert.ok(durable.effects.some(effect => effect.kind === 'reward'));
  const temporary = applyLocalChange(full, state, deadline);
  assert.equal(temporary.writable, false);
  assert.equal(temporary.state.histogram[day].pomodoros, 1);
  assert.deepEqual(temporary.effects.map(effect => effect.kind), ['sound', 'notify']);
});

test('account calendar is verified against account data only, including read-only sessions', async () => {
  const state = withTask(), preview = calendarBlocks(state, day);
  const identity = { writable: false, read: async () => ({ state }) };
  let reads = 0;
  const storage = { getItem() { reads++; return null; } };
  const file = await confirmedCalendar(preview, { identity, storage }, () => now);
  assert.match(file, /准备讲义/);
  state.plans[day][0].estimate++;
  await assert.rejects(confirmedCalendar(preview, { identity, storage }, () => now), /日程已变化/);
  identity.read = async () => { throw new Error('unavailable'); };
  await assert.rejects(confirmedCalendar(preview, { identity, storage }, () => now), /核对账号/);
  assert.equal(reads, 0);
});

test('local calendar rejects changed plans and day rollover', async () => {
  const state = withTask(), preview = calendarBlocks(state, day), storage = storageOf(state);
  assert.match(await confirmedCalendar(preview, { storage }, () => now), /BEGIN:VEVENT/);
  await assert.rejects(confirmedCalendar(preview, { storage }, () => now + 86400000), /日程已变化/);
  state.plans[day][0].estimate++;
  await assert.rejects(confirmedCalendar(preview, { storage }, () => now), /日程已变化/);
});
