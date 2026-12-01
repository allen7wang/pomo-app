// A plan belongs to a task day. Labels and estimates survive later task or schedule changes.
import { logicalDayKey, newId, parseDayKey, rangeLabel } from './model.mjs';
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

export function savePlan(state, now, { day, taskId, block, estimate, previousId }) {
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
  const fields = { taskId, title: found.task.title, block, range: rangeLabel(settings.blockTimeRanges[block]), estimate };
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
