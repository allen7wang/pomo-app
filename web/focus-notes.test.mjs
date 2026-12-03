import assert from 'node:assert/strict';
import test from 'node:test';
import { findSession, latestTaskSession, saveFocusNote } from './focus-notes.mjs';
import { decodeState } from './storage.mjs';
import { focusReview } from './review.mjs';

const day = '2025-06-03';
const empty = { outcome: '', nextStep: '' };
function fixture() {
  const session = (id, taskId) => ({ id, taskId, title: '同名', minutes: 1, startedAt: 0 });
  return decodeState({ histogram: {
    '2025-06-02': { pomodoros: 1, minutes: 1, taskSessions: [session('old', 'a')] },
    [day]: { pomodoros: 2, minutes: 2, taskSessions: [session('new', 'a'), session('other', 'b')] },
  } });
}

test('notes survive reload on the exact session, support clearing and leave focus/CSV totals unchanged', () => {
  const data = fixture();
  const before = focusReview(7, day, data);
  saveFocusNote(data, day, 'new', empty, '  草稿 <i>  ', ' 写结尾 ');
  const restored = decodeState(JSON.parse(JSON.stringify(data)));
  assert.equal(latestTaskSession(restored, 'a', day).nextStep, '写结尾');
  assert.equal(latestTaskSession(restored, 'b', day).nextStep, undefined);
  assert.equal(latestTaskSession(restored, 'a', '2025-06-02').id, 'old');
  const after = focusReview(7, day, restored);
  assert.equal(after.csv, before.csv);
  assert.equal(after.taskCsv, before.taskCsv);
  saveFocusNote(restored, day, 'new', { outcome:'草稿 <i>', nextStep:'写结尾' }, '', ' ');
  assert.deepEqual(findSession(restored, day, 'new'), findSession(fixture(), day, 'new'));
});

test('stale, missing and oversized note edits cannot replace any other content', () => {
  const data = fixture();
  saveFocusNote(data, day, 'new', empty, '甲', '');
  const before = structuredClone(data);
  assert.throws(() => saveFocusNote(data, day, 'new', empty, '乙', ''), /其他页面/);
  assert.throws(() => saveFocusNote(data, day, 'old', empty, '乙', ''), /已移除/);
  assert.throws(() => saveFocusNote(data, day, 'other', empty, '甲', '字'.repeat(401)), /400/);
  assert.deepEqual(data, before);
});
