import assert from 'node:assert/strict';
import test from 'node:test';
import { logicalDayKey, normalizeSettings, rangeLabel } from './model.mjs';
import { blockBudgets, periodPlanReview, recommendPlanBlock, removePlan, savePlan } from './plans.mjs';
import { freshState } from './storage.mjs';
import { addTask } from './tasks.mjs';

const local = (hour, minute = 0) => new Date(2025, 3, 17, hour, minute).getTime();
const range = (startHour, endHour) => ({ startHour, startMinute: 0, endHour, endMinute: 0 });
const entry = (settings, block, estimate, taskId) => ({
  taskId, block, range: rangeLabel(settings.blockTimeRanges[block]), estimate,
});

test('budget counts reserved estimates, excludes the task being edited and does not transfer old time slots', () => {
  const { settings } = freshState();
  const plans = [
    entry(settings, 0, 2, 'a'), entry(settings, 0, 3, 'b'), entry(settings, 1, 1, 'c'),
    { ...entry(settings, 0, 7, 'old'), range: '01:00–04:00' },
    { ...entry(settings, 0, 8, 'hidden'), block: 12 },
  ];
  const before = structuredClone(plans);
  assert.deepEqual(blockBudgets(settings, plans).slice(0, 2).map(b => b.planned), [5, 1]);
  assert.deepEqual(blockBudgets(settings, plans, 'a').slice(0, 2).map(b => b.planned), [3, 1]);
  assert.deepEqual(blockBudgets({ ...settings, enableBlockMode: false }, plans), []);
  assert.deepEqual(plans, before);
});

test('suggestions prefer a fitting active block and otherwise choose chronological order in a gap', () => {
  const settings = normalizeSettings({ blockCount: 4, blockPomoCount: 4,
    blockTimeRanges: [range(4, 6), range(18, 22), range(10, 12), range(14, 16)] });
  const budgets = blockBudgets(settings, [entry(settings, 2, 2, 'a')]);
  assert.equal(recommendPlanBlock(settings, budgets, 2, local(11)), 2); // exact fit
  assert.equal(recommendPlanBlock(settings, budgets, 3, local(11)), 3);
  assert.equal(recommendPlanBlock(settings, budgets, 4, local(12)), 3); // previous ended
  assert.equal(recommendPlanBlock(settings, budgets, 4, local(22)), null);
  for (const value of [0, 5, 1.5, NaN, 13])
    assert.equal(recommendPlanBlock(settings, budgets, value, local(11)), null);
});

test('the last block before the logical day boundary never spills into the next task day', () => {
  const { settings } = freshState();
  const budgets = blockBudgets(settings, [entry(settings, 6, 6, 'a')]);
  assert.equal(recommendPlanBlock(settings, budgets, 1, local(23)), 7); // 01:00, same task day
  assert.equal(recommendPlanBlock(settings, budgets, 1, local(0, 59)), 7);
  budgets[7].planned = 6;
  assert.equal(recommendPlanBlock(settings, budgets, 1, local(3, 59)), null);
  assert.equal(recommendPlanBlock(settings, budgets, 1, local(4)), 0);
  const fullDay = normalizeSettings({ blockCount: 1, blockTimeRanges: [range(9, 9)] });
  assert.equal(recommendPlanBlock(fullDay, blockBudgets(fullDay), 3, local(1)), 0);
});

function fixture() {
  const state = freshState();
  const now = local(10);
  const day = logicalDayKey(state.settings, now);
  const a = addTask(state.topThree, day, 0, '准备提纲', null);
  const b = addTask(state.topThree, day, 0, '写作', null);
  const draft = (task, block, estimate) => {
    const plans = state.plans[day];
    const prior = plans?.find(row => row.taskId === task.id);
    return { day, taskId: task.id, block, estimate, previousId: prior?.id ?? null,
      preview: { budget: blockBudgets(state.settings, plans, task.id)[block], previousPlan: prior && { ...prior } } };
  };
  return { state, now, day, a, b, draft };
}

test('over-budget is advisory; rescheduling and removing plans change only the affected reservations', () => {
  const { state, now, day, a, b, draft } = fixture();
  savePlan(state, now, draft(a, 1, 5));
  savePlan(state, now, draft(b, 1, 3));
  assert.equal(blockBudgets(state.settings, state.plans[day])[1].planned, 8);
  a.isCompleted = true;
  assert.equal(blockBudgets(state.settings, state.plans[day])[1].planned, 8);
  const id = state.plans[day][1].id;
  savePlan(state, now, draft(b, 2, 2));
  assert.equal(state.plans[day][1].id, id);
  removePlan(state, now, day, id);
  assert.deepEqual(blockBudgets(state.settings, state.plans[day]).slice(1, 3).map(b => b.planned), [5, 0]);
});

test('a concurrent reservation, target or time-range change cannot be saved using a stale preview', () => {
  const { state, now, day, a, b, draft } = fixture();
  const open = draft(a, 1, 3);
  savePlan(state, now, draft(b, 1, 4));
  assert.throws(() => savePlan(state, now, open), /预算已变化/);
  const next = draft(a, 1, 3);
  state.settings.blockPomoCount++;
  assert.throws(() => savePlan(state, now, next), /预算已变化/);
  state.settings.blockTimeRanges[1].startMinute++;
  assert.throws(() => savePlan(state, now, next), /时段已变化/);
  assert.equal(state.plans[day].length, 1);
});

test('stale edits of the same assignment are rejected even when its reserved budget is excluded', () => {
  const { state, now, day, a, b, draft } = fixture();
  savePlan(state, now, draft(a, 0, 2));
  const open = draft(a, 0, 1);
  savePlan(state, now, draft(a, 0, 3));
  assert.throws(() => savePlan(state, now, open), /任务的安排已变化/);
  const latest = draft(a, 0, 4);
  savePlan(state, now, draft(b, 1, 1)); // different block does not invalidate a's preview
  savePlan(state, now, latest);
  assert.equal(state.plans[day][0].estimate, 4);
});

test('period plan review compares original plan dates with exact matched completions only through cutoff',()=>{
  const state=freshState();
  const row=(id,taskId,estimate)=>({id,taskId,estimate,title:'合成',block:0,range:'08:00–10:00'});
  const session=(id,planId,taskId)=>({id,planId,taskId,minutes:25});
  state.plans={'2026-11-30':[row('old','t',3)],'2026-12-01':[row('p1','a',2)],'2026-12-03':[row('p2','b',1)]};
  state.histogram={
    '2026-12-01':{taskSessions:[session('s1','p1','a'),session('free',null,'a'),session('mismatch','p1','b'),session('old','old','t')]},
    '2026-12-02':{taskSessions:[session('s2','p1','a'),session('s2','p1','a'),session('premature','p2','b')]},
    '2026-12-04':{taskSessions:[session('later','p2','b')]},
  };
  const before=structuredClone(state);
  const report=periodPlanReview(state,'2026-12-01','2026-12-03');
  assert.deepEqual([report.count,report.estimated,report.actual,report.minutes,report.reached,report.noLinkedFocus],[2,3,2,50,1,1]);
  assert.deepEqual(report.rows.map(r=>[r.day,r.actual]),[['2026-12-01',2],['2026-12-03',0]]);
  assert.equal(periodPlanReview(state,'2026-12-01','2026-12-04').actual,3);
  assert.equal(periodPlanReview(state,'2026-12-05','2026-12-07').count,0);
  assert.throws(()=>periodPlanReview(state,'x','2026-12-07'),/无效/);
  assert.deepEqual(state,before);
});
