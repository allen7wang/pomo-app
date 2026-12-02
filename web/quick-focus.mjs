import { limits, logicalDayKey, startPomodoro } from './model.mjs';
import { addTask, isUnfinished, locate } from './tasks.mjs';

// Run inside the same locked write as task creation, so another tab cannot start twice.
export function startQuickFocus(state, now, { day, taskId, title, category, minutes }, owner = null) {
  if (state.timer.phase !== 'IDLE') throw new Error('已有计时或休息，请先结束当前阶段。');
  if (logicalDayKey(state.settings, now) !== day) throw new Error('已进入下一任务日，请重新打开快速专注。');
  const [min, max] = limits.pomoDurationMins;
  if (!Number.isInteger(minutes) || minutes < min || minutes > max) throw new Error(`专注时长须为 ${min} 到 ${max} 的整数。`);

  const store = state.topThree;
  let task;
  if (taskId) {
    const found = locate(store, taskId);
    if (found?.key !== day || !isUnfinished(found.task)) throw new Error('这项任务已变化，请重新选择今天的未完成任务。');
    task = found.task;
  } else {
    if (!Number.isInteger(category) || category < 0 || category >= store.categoryNames.length)
      throw new Error('请选择有效的任务分类。');
    if (typeof title !== 'string' || title.trim().length > 120) throw new Error('任务名称最多 120 个字符。');
    task = addTask(store, day, category, title, owner || store.cloudAccount || null);
  }

  // Capture the one-off duration in the normal phase snapshot without editing preferences.
  const run = { ...state, settings: { ...state.settings, pomoDurationMins: minutes }, timer: { ...state.timer } };
  const message = startPomodoro(run, now, { task, owner });
  state.timer = run.timer;
  return message;
}
