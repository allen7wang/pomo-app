// Exercise the actual old readers and writers. Do not emulate them by downgrading
// the version number on a current record, which would leave newer fields behind.
import { execFileSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';

const releases = [
  ['3.2.0', 2, '9c48aa3a8f071b69042eae6ec4d6fde4ffb06807'],
  ['3.8.0', 3, '20c6bf6140b687d3016245582e9cd22b830ac911'],
  ['3.9.0', 4, 'cb63c74752c6cf0c2b3ad8901a5cf7e33de428bf'],
];

export async function historicalApps(work) {
  const apps = [];
  for (const [version, schema, commit] of releases) {
    const root = await mkdtemp(join(work, 'previous-'));
    const input = execFileSync('git', ['archive', '--format=tar', commit, 'web/index.html',
      'web/styles.css', 'web/*.mjs', 'web/*.png', 'web/qishi_presets.json'],
    { cwd: new URL('..', import.meta.url), maxBuffer: 4 * 1024 * 1024 });
    execFileSync('tar', ['-xf', '-', '-C', root], { input });
    apps.push({ version, schema, path: '/previous-' + version + '/', root: join(root, 'web') });
  }
  return apps;
}

// Evaluated inside the isolated browser on the historical application's own path.
export async function createHistory() {
  const { freshState, saveState, loadState, schemaVersion } = await import('./storage.mjs');
  const { addTask } = await import('./tasks.mjs');
  const { logicalDayKey, startPomodoro, settleTimer, abandon } = await import('./model.mjs');
  const state = freshState();
  const now = new Date(2026, 10, 16, 12).getTime();
  const day = logicalDayKey(state.settings, now);
  const task = addTask(state.topThree, day, 0, '整理访谈记录', null);
  if (schemaVersion >= 3) {
    const { savePlan } = await import('./plans.mjs');
    savePlan(state, now, {taskId: task.id, day, block: 0, estimate: 2, previousId: null});
  }
  state.settings.pomoDurationMins = 1;
  startPomodoro(state, now, { task });
  settleTimer(state, now + 60001);
  abandon(state, now + 60002);
  if (schemaVersion === 4) {
    const { saveFocusNote } = await import('./focus-notes.mjs');
    state.homeView = 'tasks';
    saveFocusNote(state, day, state.histogram[day].taskSessions[0].id,
      {outcome: '', nextStep: ''}, '完成初稿', '核对引文');
  }
  saveState(localStorage, state);
  if (!loadState(localStorage).writable) throw Error('Historical writer could not read its own fixture');
  return state;
}
