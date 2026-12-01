import assert from 'node:assert/strict';
import test from 'node:test';
import { applyBlockTemplate, blockTemplates, templateRanges } from './block-templates.mjs';
import { logicalDayKey, normalizeSettings, rangeContains, rangeLabel, startPomodoro, settleTimer } from './model.mjs';
import { planResults, savePlan } from './plans.mjs';
import { freshState, loadState, saveState } from './storage.mjs';
import { addTask } from './tasks.mjs';

test('every preview covers each wall-clock minute exactly once from the existing task-day boundary', () => {
  for (const boundary of [0, 240, 1357]) {
    const settings = normalizeSettings({ blockTimeRanges: [
      { startHour: Math.floor(boundary / 60), startMinute: boundary % 60, endHour: 1, endMinute: 0 },
    ] });
    for (const template of blockTemplates) {
      const ranges = templateRanges(template.id, settings);
      const next = applyBlockTemplate(settings, template.id, settings);
      assert.deepEqual(next.blockTimeRanges.slice(0, next.blockCount), ranges);
      assert.equal(next.blockCount, template.minutes.length);
      for (let minute = 0; minute < 1440; minute++) {
        assert.equal(ranges.filter(range => rangeContains(range, minute)).length, 1);
        const now = new Date(2024, 3, 3, 0, minute).getTime();
        assert.equal(logicalDayKey(next, now), logicalDayKey(settings, now));
      }
    }
  }
});

test('workday and evening presets have usable working periods and restore classic three-hour slots', () => {
  const { settings } = freshState();
  const labels = id => templateRanges(id, settings).map(rangeLabel);
  assert.deepEqual(labels('workday'), ['04:00–09:00', '09:00–12:00', '12:00–13:30', '13:30–18:00', '18:00–04:00']);
  assert.deepEqual(labels('study'), ['04:00–18:00', '18:00–19:30', '19:30–21:00', '21:00–04:00']);
  assert.deepEqual(labels('classic'), settings.blockTimeRanges.map(rangeLabel));
});

test('a smaller template re-enables blocks and retains inactive ranges, goals, tasks and target', () => {
  const settings = normalizeSettings({
    enableBlockMode: false, blockCount: 10, blockPomoCount: 3, blockGoals: Array(10).fill('阅读'),
    blockTasks: Array.from({ length: 10 }, (_, i) => [{ id: 'task-' + i, title: '块任务', estimatedPomo: 2 }]),
  });
  const original = structuredClone(settings);
  const applied = applyBlockTemplate(settings, 'study', original);
  assert.equal(applied.enableBlockMode, true);
  assert.equal(applied.blockCount, 4);
  assert.equal(applied.blockPomoCount, 3);
  assert.deepEqual(applied.blockTimeRanges.slice(4), original.blockTimeRanges.slice(4));
  assert.deepEqual(applied.blockTasks, original.blockTasks);
  assert.deepEqual(applied.blockGoals, original.blockGoals);
  assert.deepEqual(settings, original);
  assert.deepEqual(applyBlockTemplate(applied, 'study', applied), applied);
});

test('a stale preview rejects conflicting schedules and keeps concurrent unrelated edits', () => {
  const { settings } = freshState();
  const latest = structuredClone(settings);
  latest.pomoDurationMins = 10;
  latest.blockGoals[1] = '后来编辑';
  const applied = applyBlockTemplate(latest, 'study', settings);
  assert.equal(applied.pomoDurationMins, 10);
  assert.equal(applied.blockGoals[1], '后来编辑');
  latest.blockTimeRanges[1].endMinute++;
  assert.throws(() => applyBlockTemplate(latest, 'study', settings), /重新预览/);
  assert.throws(() => applyBlockTemplate({ ...settings, enableBlockMode: false }, 'study', settings), /重新预览/);
  assert.throws(() => applyBlockTemplate({ ...settings, blockCount: 2 }, 'study', settings), /重新预览/);
  assert.throws(() => applyBlockTemplate(settings, 'unknown', settings), /请选择/);
});

test('a running planned focus survives a template switch, reload and settlement under its original block', () => {
  const state = freshState();
  const now = new Date(2024, 3, 2, 23, 0).getTime();
  const day = logicalDayKey(state.settings, now);
  const task = addTask(state.topThree, day, 0, '晚间阅读', null);
  savePlan(state, now, { day, taskId: task.id, block: 6, estimate: 2, previousId: null });
  startPomodoro(state, now, { task });
  const before = structuredClone(state);
  state.settings = applyBlockTemplate(state.settings, 'study', state.settings);
  assert.deepEqual({ ...state, settings: before.settings }, before);
  const values = new Map();
  const storage = { setItem: (key, value) => values.set(key, value), getItem: key => values.get(key) ?? null };
  saveState(storage, state);
  const restored = loadState(storage).state;
  settleTimer(restored, restored.timer.endsAt);
  const [plan] = planResults(restored, day);
  assert.deepEqual([plan.range, plan.estimate, plan.actual, plan.minutes], ['22:00–01:00', 2, 1, 25]);
  assert.equal(restored.dailyBlocks[day].blockProgress[6], 1);
  assert.equal(restored.plants[day].attempts[6][0], 'shrub');
  assert.equal(restored.settings.blockCount, 4);
});
