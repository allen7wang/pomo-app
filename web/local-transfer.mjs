// Portable browser workspaces and dated week archives. No identity session or API client.
import { addDays, defaultSettings, logicalDayKey, parseDayKey } from './model.mjs';
import { allTasks, emptyCloudState } from './tasks.mjs';
import { freshState, loadState, legacyKey, storageKey } from './storage.mjs';
import { upgradeStoredState } from './identity-state.mjs';
import { decodeWeeks, decodeImprovements } from './weekly-workspace.mjs';

export const maxFileBytes = 12 * 1024 * 1024;
export const sessionLock = storageKey + ':local-transfer';
// Share the lock across linked tabs. A transfer can only commit with exclusive
// access, so it never replaces a workspace while a sync session is open.
export function reserveLocalSession(locks) {
  if (!locks) return Promise.resolve(() => {});
  return new Promise((resolve, reject) => {
    locks.request(sessionLock, {mode:'shared'}, () => new Promise(release => resolve(release))).catch(reject);
  });
}

export function writeExclusive(locks, write) {
  if (!locks) throw Error('当前浏览器不支持多页写入保护，请在支持 Web Locks 的浏览器恢复。');
  return locks.request(sessionLock, {ifAvailable:true}, lock => {
    requireThat(lock, '另一个页面正在连接或处理数据，请先断开连接或等待操作完成。');
    return locks.request(storageKey, write);
  });
}

const format = 'pomo-local';
const encoder = new TextEncoder();
const fail = message => { throw new Error(message); };
const requireThat = (ok, message = '记录结构异常，无法安全读取。') => { if (!ok) fail(message); };
const count = obj => Object.keys(obj).length;
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && keys.length === count(obj) && keys.every(k => Object.hasOwn(obj, k));
const bounded = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const timestamp = t => Number.isFinite(t) && t >= 0 && t < 8640000000000000;
const external = ['customPomodoroTask', 'pomodoroTaskId', 'customSetTask', 'pomodoroSetTaskId',
  'pomoHabitPlus', 'pomoHabitMinus', 'pomoSetHabitPlus', 'breakExtentionFails', 'breakExtentionNotify',
  'longBreakNotify', 'blockRewardEnabled'];

function localOnly(state) {
  const store = state.topThree;
  const clean = !store.cloudAccount && !count(store.cloudStates) &&
    Object.keys(emptyCloudState()).every(key => !count(store[key])) &&
    allTasks(store).every(task => !task.habiticaTaskId && !task.cloudAccount && !task.cloudCreateAttempt);
  requireThat(clean, '此工作区有关联的 Habitica 记录或同步队列，仅支持独立的本机工作区。');
}

function checkIds(rows, seen = new Set()) {
  for (const row of rows) {
    requireThat(typeof row.id === 'string' && row.id.trim() && !seen.has(row.id), '发现空白或重复的记录编号。');
    seen.add(row.id);
  }
}

// Older decoders intentionally repair partial storage. Transfers must instead be
// lossless and safe to render, including arrays derived from saved progress counts.
function checkedState(raw) {
  const groups = raw?.topThree?.categoryNames?.length;
  requireThat(bounded(groups, 100) && groups >= 3);
  for (const day of Object.values(raw.topThree.history)) requireThat(day.taskGroups.length === groups);
  const state = upgradeStoredState(raw);
  const t = state.timer;
  requireThat(t.phase === 'IDLE' && !t.running && !t.endsAt && !t.pausedRemaining &&
    !t.totalSeconds && !t.phaseSnapshot && !t.phaseID && !t.customBreak,
    '计时仍在进行或暂停中，请结束专注和休息后再操作。');
  localOnly(state);
  for (const map of [state.topThree.history, state.histogram, state.plans, state.dailyBlocks,
    state.blockHistory, state.plants]) {
    for (const [key, value] of Object.entries(map)) {
      requireThat(parseDayKey(key) && (!Object.hasOwn(value, 'date') || value.date === key), '记录日期无效。');
    }
  }
  for (const day of Object.values(state.dailyBlocks)) {
    requireThat(day.blockProgress.length <= 24 && day.blockProgress.every(n => bounded(n, 10000)), '时间块进度超出范围。');
  }
  for (const entries of Object.values(state.blockHistory)) {
    for (const row of entries) requireThat(parseDayKey(row.date) && bounded(row.blockIndex, 23) &&
      bounded(row.pomodoros, 10000) && (row.completedAt === null || timestamp(row.completedAt)));
  }
  for (const plant of Object.values(state.plants)) {
    requireThat(plant.attempts.length <= 24 && plant.trees.length <= 24 && plant.trees.every(n => bounded(n, 10000)));
  }
  const sessions = new Set();
  for (const day of Object.values(state.histogram)) {
    requireThat(bounded(day.minutes, 1000000) && bounded(day.pomodoros, 10000));
    const items = day.taskSessions ?? [];
    checkIds(items, sessions);
    checkIds((day.unassignedFocusIDs ?? []).map(id => ({id})), sessions);
    requireThat(items.every(row => timestamp(row.startedAt) && bounded(row.minutes, 1440)));
  }
  const tasks = allTasks(state.topThree);
  checkIds(tasks.filter(task => !task.movedToToday));
  for (const day of Object.values(state.topThree.history)) checkIds(day.taskGroups.flat());
  checkIds(Object.values(state.plans).flat());
  checkIds(state.settings.blockTasks.flat());
  return state;
}

export function summarize(state) {
  const days = Object.values(state.histogram);
  const weeks = Object.keys(state.weeklyDrafts).sort();
  return {
    tasks: allTasks(state.topThree).filter(t => !t.movedToToday).length,
    plans: Object.values(state.plans).flat().length,
    minutes: days.reduce((sum, d) => sum + d.minutes, 0),
    notes: days.flatMap(d => d.taskSessions ?? []).filter(s => s.outcome || s.nextStep).length,
    weeks: weeks.length,
    reviews: Object.values(state.weeklyImprovement).reduce((n, item) => n + item.reviews.length, 0),
  };
}

// Compare only dates and categories. Titles, notes and identifiers stay out of the preview.
const dayFields = {history:'任务', plans:'排期', histogram:'专注和笔记', dailyBlocks:'时间块',
  blockHistory:'达标记录', plants:'种植'};
const weekFields = {weeklyDrafts:'周计划',weeklyImprovement:'周目标和复盘'};
const field = (state, key) => key === 'history' ? state.topThree.history : state[key];
const different = (a,b) => JSON.stringify(a) !== JSON.stringify(b);

export function changedDates(before, after) {
  function compare(fields) {
    const rows = new Map();
    for (const [key, label] of Object.entries(fields)) {
      const target = field(after, key);
      for (const [date, value] of Object.entries(field(before, key))) {
        if (!different(value, target[date])) continue;
        if (!rows.has(date)) rows.set(date, []);
        rows.get(date).push((Object.hasOwn(target, date) ? '变更' : '移除') + label);
      }
    }
    return [...rows].sort(([a],[b]) => b.localeCompare(a));
  }
  return {days:compare(dayFields), weeks:compare(weekFields)};
}

export function replacementImpact(before, after, changes = changedDates(before, after)) {
  const settings = different(before.settings,after.settings) || before.homeView !== after.homeView ||
    different(before.topThree.categoryNames,after.topThree.categoryNames);
  return {days:changes.days.length, weeks:changes.weeks.length, settings};
}

// The file has already passed checksum and schema validation in readFile().
export function inspectFile(snapshot, file, now) {
  const source = file.data, local = snapshot.state;
  const today = logicalDayKey(local.settings, now);
  const weeks = Object.keys(source.weeklyDrafts).sort().map(key => {
    const present = Object.hasOwn(local.weeklyDrafts, key);
    const status = present ? (different(pickWeeks(local,[key]), pickWeeks(source,[key])) ? '本机版本不同' : '本机已有')
      : addDays(key,6) >= today ? '尚未结束' : '可补回';
    return {key, status, rows:source.weeklyDrafts[key].rows.length, reviews:source.weeklyImprovement[key]?.reviews.length ?? 0};
  });
  return {weeks, free:52-count(local.weeklyDrafts), totals:file.kind === 'workspace' ? summarize(source) : null};
}

export function previewWeeks(snapshot, file, now, selected) {
  const {weeks,free} = inspectFile(snapshot,file,now);
  const available = new Set(weeks.filter(w => w.status === '可补回').map(w => w.key));
  requireThat(selected.length && new Set(selected).size === selected.length && selected.every(k=>available.has(k)),
    '请选择已结束且本机没有的周。');
  requireThat(selected.length <= free, '剩余周计划名额不足，请减少勾选。');
  const plan = preview(snapshot, {kind:'weeks', data:pickWeeks(file.data, selected)}, now);
  return {...plan, pastOnly:true};
}

export function capture(storage) {
  const current = storage.getItem(storageKey);
  const legacy = storage.getItem(legacyKey);
  requireThat(current !== null || legacy === null, '旧版记录尚未迁移完成，请重新打开番时。');
  if (legacy !== null) {
    const loaded = loadState({getItem:key => key === storageKey ? current : legacy});
    requireThat(loaded.writable && !loaded.dirty, '旧版记录有新改动，请重新打开番时完成迁移。');
  }
  const state = current === null ? freshState() : checkedState(JSON.parse(current));
  return {current, legacy, state};
}

export function pastWeeks(state, now) {
  const today = logicalDayKey(state.settings, now);
  return Object.keys(state.weeklyDrafts).filter(key => addDays(key, 6) < today).sort();
}

function pickWeeks(state, selected) {
  const pick = map => Object.fromEntries(selected.filter(k => Object.hasOwn(map, k)).map(k => [k, map[k]]));
  return {weeklyDrafts:pick(state.weeklyDrafts), weeklyImprovement:pick(state.weeklyImprovement)};
}

function verifyWeeks(data) {
  requireThat(exact(data, ['weeklyDrafts', 'weeklyImprovement']) && count(data.weeklyDrafts) > 0);
  const weeks = decodeWeeks(data.weeklyDrafts);
  return {weeklyDrafts:weeks, weeklyImprovement:decodeImprovements(data.weeklyImprovement, weeks)};
}

async function checksum(document) {
  const bytes = encoder.encode(JSON.stringify(document));
  requireThat(bytes.length + 90 <= maxFileBytes, '文件超过 12 MB，请减少选中的周数。');
  requireThat(globalThis.crypto?.subtle, '此环境无法校验文件，请在本机或安全连接下打开番时。');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
}

export async function makeFile(snapshot, now, selected = null) {
  const source = checkedState(snapshot.state);
  const kind = selected ? 'weeks' : 'workspace';
  let data;
  if (selected) {
    const candidates = pastWeeks(source, now);
    requireThat(selected.length && selected.every(k => candidates.includes(k)), '只能整理已经结束的周。');
    data = verifyWeeks(pickWeeks(source, selected));
  } else {
    data = source;
    // Third-party preferences are local to the destination and never imported.
    const defaults = defaultSettings();
    for (const key of external) data.settings[key] = defaults[key];
  }
  const body = {format, version:1, kind, savedAt:now, data};
  return JSON.stringify({...body, sha256:await checksum(body)});
}

export async function readFile(text) {
  requireThat(encoder.encode(text).length <= maxFileBytes, '文件超过 12 MB。');
  let doc;
  try { doc = JSON.parse(text); } catch { fail('文件不是有效的 JSON，请重新选择。'); }
  requireThat(exact(doc, ['format','version','kind','savedAt','data','sha256']) &&
    doc.format === format && doc.version === 1 && ['weeks','workspace'].includes(doc.kind) &&
    Number.isSafeInteger(doc.savedAt) && timestamp(doc.savedAt), '请选择番时「数据与备份」导出的工作区备份或周归档文件。');
  const {sha256, ...body} = doc;
  requireThat(await checksum(body) === sha256, '文件校验失败，内容可能已损坏或被修改。');
  try {
    if (body.kind === 'weeks') body.data = verifyWeeks(body.data);
    else {
      body.data = checkedState(body.data);
      const defaults = defaultSettings();
      requireThat(external.every(k => body.data.settings[k] === defaults[k]));
    }
  } catch { fail('文件内的记录不完整或含不支持的字段，请保留原始文件。'); }
  return body;
}

// Prepare without mutating the source. Offloading is only offered for an archive
// that has been read back from disk and still matches every selected local week.
export function preview(snapshot, file, now, remove = false) {
  const next = structuredClone(snapshot.state);
  if (file.kind === 'workspace') {
    requireThat(!remove, '此处只能核对周归档。要恢复整个工作区，请切换至「备份与恢复」。');
    const restored = checkedState(file.data);
    for (const key of external) restored.settings[key] = next.settings[key];
    requireThat(JSON.stringify(next) !== JSON.stringify(restored), '文件内容与当前工作区相同，没有需要恢复的记录。');
    return {next:restored, action:'replace', keys:[]};
  }
  const weeks = verifyWeeks(file.data);
  const keys = Object.keys(weeks.weeklyDrafts).sort();
  if (remove) {
    const eligible = pastWeeks(next, now);
    requireThat(keys.every(k => eligible.includes(k)), '该文件包含尚未结束或已经移出的周。');
    requireThat(JSON.stringify(pickWeeks(next, keys)) === JSON.stringify(pickWeeks(weeks, keys)),
      '本机周计划与文件不一致，请重新导出后再整理。');
    for (const key of keys) {
      delete next.weeklyDrafts[key];
      delete next.weeklyImprovement[key];
    }
  } else {
    requireThat(keys.every(k => !next.weeklyDrafts[k]), '本机已有同日起始的周计划，无法重复导入。');
    requireThat(count(next.weeklyDrafts) + keys.length <= 52, '导入后超过 52 周，请先整理过往周计划。');
    Object.assign(next.weeklyDrafts, weeks.weeklyDrafts);
    Object.assign(next.weeklyImprovement, weeks.weeklyImprovement);
  }
  return {next:checkedState(next), action:remove ? 'remove' : 'append', keys};
}

export function commitTransfer(storage, snapshot, plan, now) {
  requireThat(snapshot.current === storage.getItem(storageKey) && snapshot.legacy === storage.getItem(legacyKey),
    '预览后本机记录已变化，请重新打开「数据与备份」核对。');
  if (plan.pastOnly) {
    const today = logicalDayKey(snapshot.state.settings, now);
    requireThat(plan.keys.every(k => addDays(k,6)<today), '任务日已变化，请重新预览。');
  }
  if (plan.action === 'remove') {
    const eligible = pastWeeks(snapshot.state, now);
    requireThat(plan.keys.every(k => eligible.includes(k)), '任务日已变化，请重新预览。');
  }
  const state = checkedState(plan.next);
  const current = JSON.stringify(state);
  // The v1 key is never altered. Reject a restore that would silently merge an
  // unrelated v1 ledger the next time this browser opens.
  const loaded = loadState({getItem:key => key === storageKey ? current : snapshot.legacy}, now);
  requireThat(loaded.writable && !loaded.dirty, '本机旧版记录与备份不一致，请先在空白浏览器工作区恢复。');
  try { storage.setItem(storageKey, current); }
  catch { fail('浏览器空间不足或禁止写入，原记录已保留。'); }
  return {current, legacy:snapshot.legacy, state};
}
