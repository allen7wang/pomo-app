import test from 'node:test';
import assert from 'node:assert/strict';
import { freshState } from './storage.mjs';
import { parseWeeklyRows, applyWeekDay, previewWeekDay } from './weekly-workspace.mjs';
import { weekDays, weekStamp, saveWeekEdit, serializeWeek } from './week-editor.mjs';
import { logicalDayKey } from './model.mjs';

const now = Date.now();
const start = logicalDayKey(freshState().settings, now);
const days = weekDays(start);
const fields = (rows, goals = '') => new Map(Object.entries({rows, goals}));

test('cards round-trip through paste including week rollover and optional priorities', () => {
  const state = freshState();
  const dates = weekDays('2026-12-29');
  assert.equal(dates[6], '2027-01-04');
  const text = '1\t1\t2\t3\t阅读\t1\n7\t3\t1\t1\t整理';
  const rows = parseWeeklyRows(state, dates[0], text);
  assert.equal(serializeWeek(rows, dates), text);
  rows[1].title = '总结\t计划\n下一步';
  assert.equal(parseWeeklyRows(state, dates[0], serializeWeek(rows, dates))[1].title, '总结 计划 下一步');
});

test('blank drafts, missing goals and partially filled cards do not consume any of the 52 week slots', () => {
  const state = freshState();
  const before = structuredClone(state);
  for (const text of ['', '1\t1\t1\t2\t', '4\t2\t1\t1\t写作\t1', '4\t2\t1\t0\t写作']) {
    assert.throws(() => saveWeekEdit(state, start, weekStamp(state,start), fields(text)));
    assert.deepEqual(state, before);
  }
});

test('week change guard includes category, block, other edits but excludes running clock', () => {
  const state = freshState();
  const original = weekStamp(state, start);
  const input = fields('1\t1\t1\t1\t写作\t1', '交稿');
  for (const alter of [
    s => { s.topThree.categoryNames[0] = '主业'; },
    s => { s.settings.blockCount--; },
    s => { s.settings.blockTimeRanges[0].startMinute = 30; },
    s => saveWeekEdit(s, start, original, fields('', '新目标')),
  ]) {
    const latest = freshState();
    alter(latest);
    const before = structuredClone(latest);
    assert.throws(() => saveWeekEdit(latest,start,original,input), /已变化/);
    assert.deepEqual(latest,before);
  }
  state.timer.combo = 1;
  saveWeekEdit(state,start,original,input);
  assert.equal(state.weeklyDrafts[start].rows.length,1);
});

test('editing tomorrow leaves the applied task, goal and day links intact', () => {
  const state = freshState();
  const save = data => saveWeekEdit(state, start, weekStamp(state,start), data);
  save(fields('1\t1\t1\t1\t写作\t1', '交稿'));
  applyWeekDay(state, now, start, start, previewWeekDay(state, start, start));
  const original = structuredClone(state.weeklyDrafts[start]);
  const tomorrow = serializeWeek([{day: days[1], category: 1, block: 0, estimate: 2, title: '阅读'}], days);
  assert.throws(() => save(fields(tomorrow, '改写')), /不能改写/);
  save(fields(tomorrow, '交稿'));
  assert.deepEqual(state.weeklyDrafts[start].days, original.days);
  assert.deepEqual(state.weeklyDrafts[start].rows[0], original.rows[0]);
  assert.equal(state.weeklyDrafts[start].rows[1].title, '阅读');
});
