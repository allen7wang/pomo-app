import { logicalDayKey } from './model.mjs';
import { activeTasks, addTask, taskLimit } from './tasks.mjs';

// Pasted lines stay in the dialog until the user confirms the displayed selection.
export function previewImport(store, day, category, text) {
  if (!Number.isInteger(category) || category < 0 || category >= store.categoryNames.length)
    throw new Error('请选择有效的分类。');
  const lines = text.split(/\r\n|[\r\n]/).map(line => line.trim()).filter(Boolean);
  if (lines.length > 100) throw new Error('每次最多预览 100 行，请分批粘贴。');
  const existing = activeTasks(store, day, category);
  const taken = new Set(existing.map(task => task.title.trim()));
  let remaining = (taskLimit(category) ?? Infinity) - existing.length;
  return lines.map(title => {
    let reason = '';
    if (title.length > 120) reason = '超过 120 个字符';
    else if (taken.has(title)) reason = '同分类已有或清单内重复';
    else if (remaining <= 0) reason = '分类名额已满';
    else {
      taken.add(title);
      remaining--;
    }
    return { title, reason };
  });
}

export function importTasks(state, now, { day, category, text, expected }) {
  if (logicalDayKey(state.settings, now) !== day) throw new Error('已进入下一任务日，请重新打开导入窗口。');
  const titles = previewImport(state.topThree, day, category, text).filter(row => !row.reason).map(row => row.title);
  if (titles.length !== expected.length || titles.some((title, i) => title !== expected[i]))
    throw new Error('任务已变化，请核对更新后的预览。');
  if (!titles.length) throw new Error('没有可导入的任务。');
  for (const title of titles) addTask(state.topThree, day, category, title, state.topThree.cloudAccount || null);
  return `已导入 ${titles.length} 项任务。`;
}
