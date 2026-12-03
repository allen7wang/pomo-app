export const noteLimit = 400;

export function findSession(state, day, id) {
  return state.histogram[day]?.taskSessions?.find(session => session.id === id);
}

// Completion day is authoritative. Sessions within a histogram day are appended on settlement.
export function latestTaskSession(state, taskId, throughDay) {
  for (const day of Object.keys(state.histogram).filter(day => day <= throughDay).sort().reverse()) {
    const session = state.histogram[day].taskSessions?.findLast(item => item.taskId === taskId);
    if (session) return session;
  }
  return null;
}

export function saveFocusNote(state, day, id, previous, outcome, nextStep) {
  const session = findSession(state, day, id);
  if (!session) throw new Error('这条专注记录已移除。');
  if ((session.outcome ?? '') !== previous.outcome || (session.nextStep ?? '') !== previous.nextStep)
    throw new Error('笔记已在其他页面修改，请重新打开后编辑。');
  if ([outcome, nextStep].some(value => typeof value !== 'string' || value.length > noteLimit))
    throw new Error(`每栏最多 ${noteLimit} 个字符。`);
  for (const [key, value] of Object.entries({ outcome, nextStep })) {
    if (value.trim()) session[key] = value.trim();
    else delete session[key];
  }
  return '已保存专注笔记。';
}
