import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays } from './model.mjs';
import { comparePeriods, focusReview } from './review.mjs';
import { freshState } from './storage.mjs';

test('adjacent periods cover leap day, calendar boundaries and free focus without changing the export', () => {
  for (const range of [7, 30, 90]) {
    const data = freshState();
    const currentEnd = '2024-03-03';
    const previousEnd = addDays(currentEnd, -range);
    const previousStart = addDays(previousEnd, 1-range);
    data.histogram[previousStart] = { minutes: 40, pomodoros: 2 };
    data.histogram[previousEnd] = { minutes: 10, pomodoros: 1 };
    data.histogram[addDays(previousStart, -1)] = { minutes: 99, pomodoros: 1 };
    data.histogram[addDays(previousEnd, 1)] = { minutes: 25, pomodoros: 1 };
    const report = focusReview(range, currentEnd, data);
    const snapshot = structuredClone(data);
    const { previous, changes } = comparePeriods(report, data);
    assert.deepEqual([previous.startKey, previous.endKey], [previousStart, previousEnd]);
    assert.deepEqual([previous.totals.minutes, previous.totals.activeDays, report.totals.minutes], [50, 2, 25]);
    assert.deepEqual(changes, []);
    assert.deepEqual(data, snapshot);
    assert.equal(focusReview(range, currentEnd, data).csv, report.csv);
  }
});

test('task changes include previous-only and new tasks, join renamed IDs, and keep namesakes separate', () => {
  const data = freshState();
  function session(id, title, minutes) { return { id, taskId: id, title, minutes, startedAt: 0 }; }
  data.histogram['2024-02-28'] = { minutes: 21, pomodoros: 2, taskSessions: [session('a','旧标题',6),session('b','同名',15)] };
  data.histogram['2024-03-06'] = { minutes: 16, pomodoros: 2, taskSessions: [session('a','新标题',3),session('c','同名',13)] };
  const { changes } = comparePeriods(focusReview(7, '2024-03-06', data), data);
  assert.deepEqual(changes, [{ id:'b', title:'同名', before:15, now:0 }, { id:'c', title:'同名', before:0, now:13 },
    { id:'a', title:'新标题', before:6, now:3 }]);
  assert.equal(comparePeriods(focusReview(7, '2024-01-01', data), data).previous.totals.activeDays, 0);
});
