import assert from 'node:assert/strict';
import test from 'node:test';
import { abandon, dayKey, logicalDayKey, pauseTimer, resumeTimer, settleTimer, startPomodoro, takeBreak } from './model.mjs';
import { planResults, savePlan } from './plans.mjs';
import { startQuickFocus } from './quick-focus.mjs';
import { focusReview, taskHistory } from './review.mjs';
import { decodeState, freshState } from './storage.mjs';
import { addTask, getTasks, toggleTask } from './tasks.mjs';

const start = new Date(2025, 5, 5, 12).getTime();
function draft(state, now = start) {
  return { day: logicalDayKey(state.settings, now), title: '  整理资料  ', category: 0, minutes: 1 };
}

test('new quick focus creates one daily task and a restorable one-off timer, without editing settings', () => {
  const state = freshState();
  const prefs = structuredClone(state.settings);
  const input = draft(state);
  startQuickFocus(state, start, input);
  const [task] = getTasks(state.topThree, input.day, 0);
  assert.equal(task.title, '整理资料');
  assert.equal(state.timer.taskFocus.taskId, task.id);
  assert.equal(state.timer.totalSeconds, 60);
  assert.equal(state.timer.phaseSnapshot.business.pomoDurationMins, 1);
  pauseTimer(state, start + 10_000);
  const restored = decodeState(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.timer.pausedRemaining, 50);
  resumeTimer(restored, start + 70_000);
  settleTimer(restored, start + 120_000);
  settleTimer(restored, start + 125_000);
  const history = taskHistory(focusReview(7, dayKey(start), restored), task.id);
  assert.deepEqual([history.title, history.minutes, history.pomodoros], ['整理资料', 1, 1]);
  assert.deepEqual(restored.settings, prefs);
  abandon(restored, start + 126_000);
  startPomodoro(restored, start + 127_000);
  assert.equal(restored.timer.totalSeconds, prefs.pomoDurationMins * 60);
});

test('quick focus on an existing planned task retains its ID, assignment and captured title across midnight', () => {
  const now = new Date(2025, 5, 5, 23, 59).getTime();
  const state = freshState();
  const input = draft(state, now);
  const task = addTask(state.topThree, input.day, 1, '读书笔记', null);
  savePlan(state, now, { day: input.day, taskId: task.id, block: 6, estimate: 3, previousId: null });
  startQuickFocus(state, now, { ...input, taskId: task.id, minutes: 2 });
  assert.equal(getTasks(state.topThree, input.day, 1).length, 1);
  assert.equal(getTasks(state.topThree, input.day, 0).length, 0);
  task.title = '重命名';
  settleTimer(state, now + 120_000);
  const [plan] = planResults(state, input.day);
  assert.deepEqual([plan.estimate, plan.actual, plan.minutes], [3, 1, 2]);
  const sessions = state.histogram[dayKey(now + 120_000)].taskSessions;
  assert.deepEqual(sessions.map(s => [s.taskId, s.title]), [[task.id, '读书笔记']]);
});

test('invalid inputs and full categories never create a task or a timer', () => {
  const state = freshState();
  const input = draft(state);
  for (const [field, values] of Object.entries({
    category: [-1, 0.5, 3], minutes: [0, 121, 1.5, NaN, Infinity], title: ['  ', '字'.repeat(121)],
  })) for (const value of values) {
    const before = structuredClone(state);
    assert.throws(() => startQuickFocus(state, start, { ...input, [field]: value }));
    assert.deepEqual(state, before);
  }
  for (let i = 0; i < 3; i++) addTask(state.topThree, input.day, 0, '样本' + i, null);
  const full = structuredClone(state);
  assert.throws(() => startQuickFocus(state, start, input), /3 件/);
  assert.deepEqual(state, full);
  startQuickFocus(state, start, { ...input, category: 2, minutes: 120 });
  assert.equal(state.timer.totalSeconds, 7200);
  assert.equal(getTasks(state.topThree, input.day, 2).length, 1);
});

test('repeated submissions cannot replace a running focus, paused focus or rest', () => {
  const state = freshState();
  const input = draft(state);
  startQuickFocus(state, start, input);
  const check = () => {
    const before = structuredClone(state);
    assert.throws(() => startQuickFocus(state, start + 1_000, input), /当前阶段/);
    assert.deepEqual(state, before);
  };
  check();
  pauseTimer(state, start + 500);
  check();
  abandon(state, start + 800);
  takeBreak(state, start + 900, 5);
  check();
  assert.equal(Object.keys(state.histogram).length, 0);
});

test('stale task selection and a crossed task-day boundary leave the latest workspace intact', () => {
  const now = new Date(2025, 5, 6, 3, 59).getTime();
  const state = freshState();
  const input = draft(state, now);
  const task = addTask(state.topThree, input.day, 0, '已完成', null);
  toggleTask(state.topThree, input.day, input.day, 0, task.id);
  const before = structuredClone(state);
  for (const taskId of [task.id, 'missing']) {
    assert.throws(() => startQuickFocus(state, now, { ...input, taskId }), /任务已变化/);
  }
  assert.throws(() => startQuickFocus(state, now + 60_000, input), /下一任务日/);
  assert.deepEqual(state, before);
});
