import { logicalDayKey, settleTimer } from './model.mjs';
import { loadState, saveState } from './storage.mjs';
import { upgradeStoredState } from './identity-state.mjs';
import { calendarBlocks, calendarFile } from './plan-calendar.mjs';

// Called under the browser lock. Settling a phase is independent of a form edit:
// even when validation fails, a completed focus still needs to be recorded.
export function applyLocalChange(storage, state, now, change, {
  writable = true, requireSave = Boolean(change), skipAfterSettle = false,
} = {}) {
  const settled = settleTimer(state, now);
  const editing = change && !(skipAfterSettle && settled.changed);
  let next = state, result = null, failure = null;
  if (editing) {
    try {
      if (requireSave && !writable) throw new Error('浏览器存储不可写，无法保存。请检查存储权限和可用空间。');
      next = structuredClone(state);
      result = change(next, now) ?? null;
    } catch (error) {
      next = state;
      failure = error;
    }
  }

  let saved = false;
  if (writable && (settled.changed || (editing && !failure))) {
    try {
      saveState(storage, next);
      saved = true;
    } catch {
      writable = false;
      if (requireSave) {
        next = state;
        result = null;
        failure = new Error('浏览器未能保存改动。请检查可用存储，刷新后再试。');
      }
    }
  }
  // Timers may run temporarily in memory. Never dispatch rewards or messages for
  // an uncommitted phase: the next page load could settle the same phase again.
  const effects = [...settled.effects, ...(result?.effects ?? [])]
    .filter(effect => saved || effect.kind === 'sound' || effect.kind === 'notify');
  return { state: next, result, failure, writable, effects, messages: settled.messages };
}

// Account plans and the old browser workspace can contain entirely different days.
// Revalidate against the same source used to construct the preview, even in read-only mode.
export async function confirmedCalendar(preview, { identity, storage }, clock = Date.now) {
  let latest;
  if (identity) {
    try { latest = upgradeStoredState((await identity.read()).state); }
    catch { throw new Error('暂时无法核对账号日程，请稍后再试。'); }
  } else {
    const loaded = loadState(storage);
    if (!loaded.writable) throw new Error('暂时无法核对本机日程，请检查浏览器存储。');
    latest = loaded.state;
  }
  const now = clock();
  if (logicalDayKey(latest.settings, now) !== preview.day ||
      JSON.stringify(calendarBlocks(latest, preview.day)) !== JSON.stringify(preview))
    throw new Error('日程已变化，请重新打开并确认。');
  if (!preview.blocks.length) throw new Error('没有可导出的时间块。');
  return calendarFile(preview, now);
}
