import assert from 'node:assert/strict';
import test from 'node:test';
import { logicalDayKey } from './model.mjs';
import { freshState } from './storage.mjs';
import { addTask, getTasks } from './tasks.mjs';
import { importTasks, previewImport } from './task-import.mjs';

const now = new Date(2025, 3, 6, 12).getTime();
function sample() {
  const state = freshState();
  return { state, day: logicalDayKey(state.settings, now) };
}

test('preview trims line endings, skips duplicates including completed tasks, and respects the three slots', () => {
  const { state, day } = sample();
  addTask(state.topThree, day, 0, '旧任务', null).isCompleted = true;
  const original = structuredClone(state);
  const text = '旧任务\r\n  甲\n\n甲\r乙\n丙\n' + '四'.repeat(121);
  const rows = previewImport(state.topThree, day, 0, text);
  assert.deepEqual(rows.filter(row => !row.reason).map(row => row.title), ['甲', '乙']);
  assert.deepEqual(rows.filter(row => row.reason).map(row => row.reason),
    ['同分类已有或清单内重复', '同分类已有或清单内重复', '分类名额已满', '超过 120 个字符']);
  assert.deepEqual(state, original);
  importTasks(state, now, { day, category: 0, text, expected: ['甲', '乙'] });
  assert.deepEqual(getTasks(state.topThree, day, 0).map(t => t.title), ['旧任务', '甲', '乙']);
  assert.throws(() => importTasks(state, now, { day, category: 0, text, expected: ['甲','乙'] }), /已变化/);
});

test('a changed selection or task day rejects the whole import while chores can accept 100 lines', () => {
  const { state, day } = sample();
  addTask(state.topThree, day, 0, '先到', null);
  const before = structuredClone(state);
  const draft = { day, category: 0, text: '甲\n乙\n丙', expected: ['甲','乙','丙'] };
  assert.throws(() => importTasks(state, now, draft), /已变化/);
  assert.throws(() => importTasks(state, now+86400000, draft), /任务日/);
  assert.throws(() => previewImport(state.topThree, day, -1, ''), /分类/);
  assert.throws(() => importTasks(state, now, { ...draft, text: '  ', expected: [] }), /没有/);
  assert.deepEqual(state, before);
  const expected = Array.from({ length: 100 }, (_, i) => '事项' + i);
  assert.throws(() => previewImport(state.topThree, day, 2, [...expected, '最后'].join('\n')), /100/);
  importTasks(state, now, { day, category: 2, text: expected.join('\n'), expected });
  const tasks = getTasks(state.topThree, day, 2);
  assert.deepEqual(tasks.map(t => t.title), expected);
  assert.equal(new Set(tasks.map(t => t.id)).size, 100);
});
