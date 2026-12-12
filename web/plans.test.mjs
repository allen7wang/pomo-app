import assert from 'node:assert/strict';
import test from 'node:test';
import { abandon, clearHistogram, logicalDayKey, pauseTimer, resumeTimer, setIdFactory, settleTimer, skipToBreak, startPomodoro } from './model.mjs';
import { planResults, removePlan, savePlan } from './plans.mjs';
import { earliestDate, focusReview } from './review.mjs';
import { decodeState, freshState, loadState, saveState, storageKey } from './storage.mjs';
import { addTask, moveTaskToToday, removeTask, setTaskTitle } from './tasks.mjs';

process.env.TZ = 'Asia/Shanghai';
let id = 0;
setIdFactory(() => 'FIXTURE-' + ++id);
const at = time => new Date('2024-04-' + time + '+08:00').getTime();
const start = at('02T23:59:00');
const day = '2024-04-02';

function fixture() {
  const state = freshState();
  state.settings.pomoDurationMins = 2;
  const task = addTask(state.topThree, day, 0, '整理提纲', null);
  const input = { day, taskId: task.id, block: 6, estimate: 2, previousId: null };
  savePlan(state, start, input);
  return { state, task, input, plan: state.plans[day][0] };
}

test('plans are local to the task day and a task has one editable assignment', () => {
  const { state, task, input, plan } = fixture();
  const originalId = plan.id;
  assert.throws(() => savePlan(state, start, input), /变化/);
  for (const [field, value] of [['block', 8], ['block', -1], ['estimate', 0], ['estimate', 13], ['estimate', 1.5]]) {
    assert.throws(() => savePlan(state, start, { ...input, previousId: originalId, [field]: value }));
  }
  savePlan(state, start, { ...input, previousId: originalId, block: 0, estimate: 3 });
  assert.deepEqual(state.plans[day].map(p => [p.id, p.block, p.range, p.estimate]), [[originalId, 0, '04:00–07:00', 3]]);
  assert.throws(() => savePlan(state, at('03T04:00:00'), { ...input, previousId: originalId }), /任务/);
  const next = moveTaskToToday(state.topThree, '2024-04-03', day, 0, task.id);
  assert.equal(next.id, task.id);
  startPomodoro(state, at('03T04:01:00'), { task: next });
  assert.equal(state.timer.taskFocus.planId, undefined, 'carrying the task does not carry its plan');
  assert.throws(() => removePlan(state, at('03T04:01:00'), day, originalId), /下一任务日/);
});

test('a paused task focus restored after midnight credits its original plan once', () => {
  const { state, task, plan } = fixture();
  startPomodoro(state, start, { task });
  pauseTimer(state, start + 30_000);
  let saved = decodeState(JSON.parse(JSON.stringify(state)));
  assert.equal(saved.timer.taskFocus.planId, plan.id);
  resumeTimer(saved, at('03T04:01:00'));
  const end = saved.timer.endsAt;
  assert.equal(logicalDayKey(saved.settings, end), '2024-04-03');
  settleTimer(saved, end);
  saved = decodeState(JSON.parse(JSON.stringify(saved)));
  settleTimer(saved, end + 60_000);
  const [row] = planResults(saved, day);
  assert.deepEqual([row.actual, row.minutes], [1, 2]);
  const report = focusReview(7, '2024-04-03', saved);
  assert.equal(earliestDate(saved), day);
  assert.equal(report.selectedDay(day).hasRecords, true, 'plan-only day is selectable');
  assert.equal(report.selectedDay(day).minutes, 0);
  assert.equal(report.selectedDay('2024-04-03').minutes, 2);
  assert.equal(report.totals.activeDays, 1);
  assert.equal(report.taskCsv.split('\r\n').length, 3, 'one CSV row for one completed focus');
  assert.ok(report.taskCsv.includes('2024-04-03,'));
  clearHistogram(saved);
  assert.equal(planResults(saved, day)[0].actual, 0, 'clearing focus history leaves the estimate');
});

test('edits, abandoned or skipped sessions and a fresh assignment never duplicate work', () => {
  const { state, task, input, plan } = fixture();
  startPomodoro(state, start, { task });
  abandon(state, start + 1000);
  startPomodoro(state, start + 2000, { task });
  skipToBreak(state, start + 3000);
  assert.equal(planResults(state, day)[0].actual, 0);
  startPomodoro(state, start + 4000, { task });
  settleTimer(state, state.timer.endsAt);
  savePlan(state, start + 130_000, { ...input, previousId: plan.id, estimate: 3 });
  assert.equal(planResults(state, day)[0].actual, 1);
  removePlan(state, start + 140_000, day, plan.id);
  savePlan(state, start + 150_000, input);
  assert.notEqual(state.plans[day][0].id, plan.id);
  assert.equal(planResults(state, day)[0].actual, 0);
  assert.equal(focusReview(7, '2024-04-03', state).totals.pomodoros, 1);
});

test('planning survives rename, task deletion and block reconfiguration', () => {
  const { state, task } = fixture();
  startPomodoro(state, start, { task });
  setTaskTitle(state.topThree, day, day, 0, task.id, '新任务名');
  removeTask(state.topThree, day, day, 0, task.id);
  state.settings.blockCount = 1;
  settleTimer(state, state.timer.endsAt);
  const [row] = planResults(decodeState(state), day);
  assert.deepEqual([row.title, row.range, row.estimate, row.actual], ['整理提纲', '22:00–01:00', 2, 1]);
});

test('v2 history remains unchanged on read; first new write uses schema 6', () => {
  const { state, task } = fixture();
  const raw = structuredClone(state);
  raw.version = 2;
  delete raw.plans; delete raw.weeklyDrafts; delete raw.weeklyImprovement;
  raw.histogram[day] = { pomodoros: 1, minutes: 25, taskSessions: [{ id: 'old', taskId: task.id, title: task.title, minutes: 25, startedAt: start }] };
  let stored = JSON.stringify(raw);
  const storage = { getItem: k => k === storageKey ? stored : null, setItem: (k,v) => { assert.equal(k, storageKey); stored = v; } };
  const loaded = loadState(storage);
  assert.equal(loaded.writable, true);
  assert.equal(loaded.dirty, false);
  assert.equal(stored, JSON.stringify(raw));
  assert.deepEqual(loaded.state.plans, {});
  savePlan(loaded.state, start, { day, taskId: task.id, block: 1, estimate: 1, previousId: null });
  assert.equal(planResults(loaded.state, day)[0].actual, 0, 'pre-plan sessions remain ordinary focus history');
  saveState(storage, loaded.state);
  assert.equal(JSON.parse(stored).version, 6);
  assert.deepEqual(loadState(storage).state, loaded.state);
});

test('malformed plan rows cannot create phantom records or inflate progress', () => {
  const { state, plan } = fixture();
  state.plans[day].push(null, { ...plan }, { ...plan, taskId: 'bad', estimate: 1.5 });
  state.plans.invalid = [plan];
  const loaded = decodeState(state);
  assert.deepEqual(Object.keys(loaded.plans), [day]);
  assert.equal(planResults(loaded, day).length, 1);
});
