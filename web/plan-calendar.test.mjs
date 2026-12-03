import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarBlocks, calendarFile } from './plan-calendar.mjs';
import { savePlan } from './plans.mjs';
import { freshState } from './storage.mjs';
import { addTask } from './tasks.mjs';

const day = '2024-02-29';
const now = new Date(2024, 1, 29, 12).getTime();
function fixture() {
  const state = freshState();
  for (const [i, block] of [6, 6, 7].entries()) {
    const task = addTask(state.topThree, day, 0, '任务' + i, null);
    savePlan(state, now, { day, taskId: task.id, block, estimate: 2, previousId: null });
  }
  return state;
}

test('groups same-block tasks, resolves midnight and next-day starts against the task day, and reads only', () => {
  const data = fixture(), before = structuredClone(data);
  const preview = calendarBlocks(data, day);
  assert.deepEqual(preview.blocks.map(row => [row.start, row.end, row.tasks.length]), [
    ['2024-02-29 22:00', '2024-03-01 01:00', 2], ['2024-03-01 01:00', '2024-03-01 04:00', 1],
  ]);
  assert.equal(preview.skipped, 0);
  assert.deepEqual(data, before);
  data.settings.enableBlockMode = false;
  assert.deepEqual(calendarBlocks(data, day), { day, blocks:[], skipped:3 });
});

test('a changed slot is excluded while an equal-endpoint day runs 24 hours', () => {
  const data = fixture();
  data.settings.blockTimeRanges[6].startHour = 23;
  const range = data.settings.blockTimeRanges[7];
  range.endHour = range.startHour;
  data.plans[day][2].range = '01:00–01:00';
  const preview = calendarBlocks(data, day);
  assert.equal(preview.skipped, 2);
  assert.equal(preview.blocks[0].end, '2024-03-02 01:00');
});

test('calendar text folds UTF-8 by octet, escapes titles and has stable event identities', () => {
  const data = fixture();
  data.topThree.history[day].taskGroups[0][0].title = '中'.repeat(40) + '\n行,;\\';
  const p = calendarBlocks(data, day);
  const file = calendarFile(p, now);
  assert.ok(file.endsWith('END:VCALENDAR\r\n'));
  assert.ok(file.split('\r\n').every(s => Buffer.byteLength(s) <= 75));
  const unfolded = file.replaceAll('\r\n ', '');
  assert.ok(unfolded.includes('中'.repeat(40) + '\\n行\\,\\;\\\\'));
  assert.ok(unfolded.includes('DTEND:20240301T010000'));
  assert.equal((file.match(/BEGIN:VEVENT/g) ?? []).length, 2);
  assert.deepEqual(file.match(/^UID:.*$/gm), calendarFile(p, now + 60000).match(/^UID:.*$/gm));
  assert.notDeepEqual(file.match(/^UID:.*$/gm), calendarFile(calendarBlocks(fixture(), day), now).match(/^UID:.*$/gm));
});
