// A plan belongs to a task day. Labels and estimates survive later task or schedule changes.
import { logicalDayKey, minuteOfDay, newId, parseDayKey, rangeContains, rangeLabel, rangeStart } from './model.mjs';
import { isUnfinished, locate } from './tasks.mjs';

const validEstimate = value => Number.isInteger(value) && value >= 1 && value <= 12;

export function decodeDayPlans(raw, day) {
  if (!parseDayKey(day) || !Array.isArray(raw)) return null;
  const tasks = new Set();
  const rows = [];
  for (const row of raw) {
    if (!row || !['id', 'taskId', 'title', 'range'].every(key => typeof row[key] === 'string' && row[key].trim()) ||
        !Number.isInteger(row.block) || row.block < 0 || row.block >= 24 || !validEstimate(row.estimate) || tasks.has(row.taskId)) continue;
    tasks.add(row.taskId);
    rows.push({ id: row.id, taskId: row.taskId, title: row.title, block: row.block, range: row.range, estimate: row.estimate });
  }
  return rows.length ? rows : null;
}

// A saved estimate reserves part of the block's daily target, even after the task is
// finished. An archived time range must never consume the budget of its replacement.
export function blockBudgets(settings, plans = [], editingTaskId = null) {
  if (!settings.enableBlockMode) return [];
  const budgets = settings.blockTimeRanges.slice(0, settings.blockCount).map((range, index) => ({
    index, range: rangeLabel(range), planned: 0, target: settings.blockPomoCount,
  }));
  for (const plan of plans) {
    const budget = budgets[plan.block];
    if (budget && plan.taskId !== editingTaskId && plan.range === budget.range) budget.planned += plan.estimate;
  }
  return budgets;
}

// Prefer an active range, then the next start before the task-day boundary. Block
// numbers need not be chronological. Gaps do not make the previous block eligible.
export function recommendPlanBlock(settings, budgets, estimate, now) {
  if (!validEstimate(estimate)) return null;
  const minute = minuteOfDay(now);
  const boundary = rangeStart(settings.blockTimeRanges[0]);
  const minutesLeftInDay = 1440 - ((minute - boundary + 1440) % 1440);
  let best = null;
  let shortestWait = minutesLeftInDay;
  for (const { index, planned, target } of budgets) {
    if (planned + estimate > target) continue;
    const range = settings.blockTimeRanges[index];
    const wait = rangeContains(range, minute) ? 0 : (rangeStart(range) - minute + 1440) % 1440;
    if (wait < shortestWait) {
      best = index;
      shortestWait = wait;
    }
  }
  return best;
}

export function savePlan(state, now, { day, taskId, block, estimate, previousId, preview }) {
  const found = locate(state.topThree, taskId);
  const settings = state.settings;
  if (logicalDayKey(settings, now) !== day || found?.key !== day || !isUnfinished(found.task))
    throw new Error('任务已变化，请重新选择今天的未完成任务。');
  if (!settings.enableBlockMode || !Number.isInteger(block) || block < 0 || block >= settings.blockCount)
    throw new Error('这个时间块已不可用，请重新选择。');
  if (!validEstimate(estimate)) throw new Error('预计番茄须为 1 到 12 的整数。');
  const plans = state.plans[day] ?? [];
  const existing = plans.find(item => item.taskId === taskId);
  if ((existing?.id ?? null) !== previousId) throw new Error('安排已变化，请重新打开。');
  const range = rangeLabel(settings.blockTimeRanges[block]);
  if (preview) {
    const prior = preview.previousPlan;
    if (existing?.estimate !== prior?.estimate || existing?.block !== prior?.block || existing?.range !== prior?.range)
      throw new Error('任务的安排已变化，请关闭后重新排期。');
    if (range !== preview.budget.range) throw new Error('所选时段已变化，请关闭后重新排期。');
    const budget = blockBudgets(settings, plans, taskId)[block];
    if (budget.target !== preview.budget.target || budget.planned !== preview.budget.planned)
      throw new Error('所选时段的预算已变化，请关闭后重新查看。');
  }
  const fields = { taskId, title: found.task.title, block, range, estimate };
  if (existing) Object.assign(existing, fields);
  else state.plans[day] = [...plans, { id: newId(), ...fields }];
}

export function removePlan(state, now, day, id) {
  if (day !== logicalDayKey(state.settings, now)) throw new Error('已进入下一任务日，原安排保留在复盘中。');
  const remaining = (state.plans[day] ?? []).filter(item => item.id !== id);
  if (remaining.length) state.plans[day] = remaining;
  else delete state.plans[day];
}

// Read the same completed sessions used by the timer and CSV. A late finish belongs to
// its completion date for statistics, and to its original plan for effort comparison.
export function planResults(state, day) {
  const rows = (state.plans[day] ?? []).map(plan => ({ ...plan, actual: 0, minutes: 0 }));
  if (!rows.length) return rows;
  const byId = new Map(rows.map(row => [row.id, row]));
  for (const record of Object.values(state.histogram)) {
    for (const session of record.taskSessions ?? []) {
      const row = byId.get(session.planId);
      if (row && row.taskId === session.taskId) {
        row.actual++;
        row.minutes += session.minutes;
      }
    }
  }
  return rows.sort((a, b) => a.block - b.block);
}

/** Period estimates grouped by original plan day, actuals only through window end.
 * Session matching uses plan AND task ID; unrelated time is never assigned to a plan.
 * A record with a finish on a later day can appear in a subsequent review but not an earlier cutoff.
 */
export function periodPlanReview(state, start, end) {
  if (!parseDayKey(start) || !parseDayKey(end) || start > end) throw new Error('无效复盘范围。');
  const rows = Object.entries(state.plans ?? {}).filter(([day])=>parseDayKey(day) && day>=start && day<=end)
    .sort(([a],[b])=>a.localeCompare(b)).flatMap(([day, plans])=>plans.map(plan=>({...plan,day,actual:0,minutes:0})));
  const byId = new Map();
  for (const row of rows) {
    if (!byId.has(row.id)) byId.set(row.id, []);
    byId.get(row.id).push(row);
  }
  const seen = new Set();
  for (const [day, record] of Object.entries(state.histogram ?? {}).sort(([a],[b])=>a.localeCompare(b))) {
    if (!parseDayKey(day) || day>end) continue;
    for (const session of record.taskSessions ?? []) {
      const eligible=(byId.get(session.planId) ?? []).filter(row=>row.taskId===session.taskId && row.day<=day);
      if (!session.id || seen.has(session.id) || eligible.length!==1) continue;
      seen.add(session.id);
      eligible[0].actual++;
      eligible[0].minutes+=session.minutes;
    }
  }
  return {count:rows.length,estimated:rows.reduce((n,r)=>n+r.estimate,0),actual:rows.reduce((n,r)=>n+r.actual,0),
    minutes:rows.reduce((n,r)=>n+r.minutes,0),noLinkedFocus:rows.filter(r=>r.actual===0).length,
    reached:rows.filter(r=>r.actual>=r.estimate).length,rows};
}
