import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// PARITY_DIR lets the suite run against another checkout of the shared scenarios.
const parity = process.env.PARITY_DIR ? new URL(`file://${process.env.PARITY_DIR.replace(/\/?$/, '/')}`) : new URL('../parity/', import.meta.url);
const fixture = JSON.parse(readFileSync(new URL('focus_review.json', parity)));
const { dayKey } = await import('./model.mjs');
const { decodeState } = await import('./storage.mjs');
const { chronologicalSessions, duration, earliestDate, focusReview, focusRhythm, historySummary, nextPage, pageEnd, pageForDate, taskHistory } = await import('./review.mjs');

// Records go through the same lenient decoder the page uses.
const records = data => decodeState({ histogram: data.histogram ?? {}, dailyBlocks: data.dailyBlocks ?? {}, blockHistory: data.blockHistory ?? {}, plants: data.plants ?? {} });
function fixtureDay(t) {
  const previous = process.env.TZ;
  process.env.TZ = fixture.zone;
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  return dayKey(new Date(fixture.instant).getTime());
}

test('review windows match the native reference dataset byte for byte', t => {
  const today = fixtureDay(t);
  assert.equal(today, '2024-03-12', '02:00 local is still the same calendar day');
  assert.equal(dayKey(new Date('2024-03-12T06:30:00Z').getTime()), '2024-03-11');
  const data = records(fixture);
  for (const window of fixture.windows) {
    const review = focusReview(window.days, today, data);
    assert.equal(review.days.length, window.days);
    assert.equal(review.startKey, window.start);
    assert.equal(review.endKey, window.end);
    assert.equal(review.totals.pomodoros, window.pomodoros);
    assert.equal(review.totals.minutes, window.minutes);
    assert.equal(review.totals.activeDays, window.activeDays);
    assert.equal(review.selectedDay(null).key, window.defaultDay);
    if (window.csvRows) assert.equal(review.csv, window.csvRows.join('\r\n') + '\r\n');
  }
  const week = focusReview(7, today, data);
  assert.equal(week.csvFilename, '专注复盘-2024-03-06-2024-03-12.csv');
  assert.ok(!week.csv.includes('Private') && !week.csv.includes('2024-03-13') && !week.csv.startsWith('﻿'));
  const [legacy, overlap, plantOnly] = [week.days[1], week.days[3], week.days[4]];
  assert.deepEqual(legacy.blocks.map(block => [block.index, block.completedPomodoros, block.isCompleted]), [[4, 3, true]]);
  assert.deepEqual(overlap.blocks.map(block => [block.index, block.completedPomodoros, block.goal]), [[0, 0, 'Reset'], [1, 2, 'Private, focus']]);
  assert.ok(plantOnly.hasRecords && plantOnly.wilted === 2 && plantOnly.trees === 1 && plantOnly.pomodoros === 0);
  assert.deepEqual(week.totals, { pomodoros: 3, minutes: 60, activeDays: 2, completedBlocks: 3, shrubs: 2, trees: 2, wilted: 3 });
  assert.equal(earliestDate(data), fixture.earliest);
  assert.equal(earliestDate(records({})), null);
  const empty = focusReview(30, today, records({}));
  assert.ok(empty.days.some(day => day.key === '2024-02-29') && !empty.hasRecords);
  assert.equal(focusReview(90, today, records({})).startKey, '2023-12-14');
});

test('single-day session details: start order, unknown starts last, completion-day attribution', { skip: !fixture.taskTimeline && 'parity fixture predates 3.2' }, t => {
  const today = fixtureDay(t);
  const timeline = fixture.taskTimeline;
  const data = records({ histogram: timeline.histogram });
  const review = focusReview(7, today, data);
  const day = review.selectedDay(timeline.day);
  const ordered = chronologicalSessions(day.taskSessions);
  assert.deepEqual(ordered.map(session => session.id), timeline.orderedIDs);
  assert.ok(ordered.slice(-4).every(session => session.startedAt <= 0), 'missing, null and negative starts are unknown');
  assert.equal(dayKey(ordered[2].startedAt), timeline.legacyDay, 'a late session started on the previous day');
  const legacy = review.selectedDay(timeline.legacyDay);
  assert.ok(legacy.taskSessions.length === 0 && legacy.pomodoros === 1);
  const sessionOnly = review.selectedDay(timeline.sessionOnlyDay);
  assert.ok(sessionOnly.hasRecords && sessionOnly.pomodoros === 0 && sessionOnly.minutes === 0);
  assert.deepEqual(day.taskSessions.length, 7);
  const tasks = focusReview(1, timeline.day, data).tasks;
  assert.deepEqual(tasks.map(task => [task.title, task.minutes, task.pomodoros]), [['定稿', 35, 2], ['校对', 35, 5]]);
  assert.deepEqual([review.totals.pomodoros, review.totals.minutes], [9, 105]);
  assert.equal(review.taskCsv, timeline.taskCSVRows.join('\r\n') + '\r\n');
  assert.equal(review.taskCsvFilename, '任务专注-2024-03-06-2024-03-12.csv');
});

test('task CSV guards formula cells and quotes', () => {
  const data = records({ histogram: { '2024-03-12': { pomodoros: 1, minutes: 5, taskSessions: [
    { id: 'A', taskId: '=cmd', title: ' -1 "x"', minutes: 5, startedAt: 1 },
  ] } } });
  assert.equal(focusReview(1, '2024-03-12', data).taskCsv.split('\r\n')[1], `2024-03-12,"'=cmd","' -1 ""x""",5`);
});

test('paging keeps a fixed anchor and returns to the rolling window', () => {
  let page = { anchor: '2024-03-12', offset: -1 };
  assert.equal(pageEnd(page, 7), '2024-03-05');
  page = { anchor: '2024-03-12', offset: -2 };
  assert.deepEqual(nextPage(page, 7, '2024-03-12'), { anchor: '2024-03-12', offset: -1 });
  assert.equal(nextPage({ anchor: '2024-03-12', offset: -1 }, 7, '2024-03-12'), null, 'the next window reaches today');
  assert.deepEqual(nextPage({ anchor: '2024-03-12', offset: -1 }, 7, '2024-03-13'), { anchor: '2024-03-12', offset: 0 }, 'after midnight the anchored page does not slide');
});

test('date jumps find the requested day at range boundaries, including leap day and DST', t => {
  const today = fixtureDay(t);
  const earliest = '2023-10-01';
  const data = records(fixture);
  for (const range of [7, 30, 90]) {
    assert.equal(pageForDate(today, today, range, earliest), null);
    const recent = focusReview(range, today, data);
    assert.equal(pageForDate(recent.startKey, today, range, earliest), null);
    for (const target of ['2024-03-05', '2024-02-29', '2024-01-01', earliest]) {
      const page = pageForDate(target, today, range, earliest);
      const report = focusReview(range, page ? pageEnd(page, range) : today, data);
      assert.ok(report.startKey <= target && target <= report.endKey);
      assert.equal(report.selectedDay(target).key, target);
    }
  }
  assert.deepEqual(pageForDate('2024-03-05', today, 7, earliest), { anchor: today, offset: -1 });
  assert.deepEqual(pageForDate('2024-02-27', today, 7, earliest), { anchor: today, offset: -2 });
  assert.equal(pageForDate('2024-03-13', today, 7, earliest), undefined);
  assert.equal(pageForDate('2024-02-30', today, 7, earliest), undefined);
  assert.equal(pageForDate('', today, 7, earliest), undefined);
  assert.equal(pageForDate('2023-09-30', today, 7, earliest), undefined);
  assert.equal(pageForDate(today, today, 5, earliest), undefined);
  assert.equal(pageForDate('2024-03-11', today, 7), undefined, 'empty history only allows today');
  const empty = focusReview(7, '2024-01-01', records({}));
  assert.equal(empty.hasRecords, false);
  assert.equal(empty.selectedDay('2023-12-31').key, '2023-12-31');
});

test('history summary and durations use the native wording', () => {
  const summary = historySummary({ a: { pomodoros: 3, minutes: 90 }, b: { pomodoros: 1, minutes: 25 } });
  assert.deepEqual([summary.pomodoros, summary.minutes, summary.average], [4, 115, 2]);
  assert.deepEqual([duration(45), duration(120), duration(135)], ['45 分钟', '2 小时', '2 小时 15 分']);
});

// A carried task has a stable ID even when renamed. The histogram is the source of
// truth for its completion day, including sessions imported without a start time.
function historyFixture() {
  const session = (id, taskId, title, minutes, startedAt) => ({ id, taskId, title, minutes, startedAt });
  const histogram = {
    '2024-03-12': { taskSessions: [
      session('legacy', 'draft', '旧版导入', 3, null),
      session('overnight', 'draft', '初稿', 5, Date.parse('2024-03-11T23:59:00Z')),
      session('new', 'draft', '定稿', 7, Date.parse('2024-03-12T10:00:00Z')),
      session('another', 'other', '定稿', 22, Date.parse('2024-03-12T12:00:00Z')),
    ] },
    '2024-03-06': { taskSessions: [
      session('early', 'draft', '提纲', 10, Date.parse('2024-03-06T21:00:00Z')),
    ] },
    '2024-03-05': { taskSessions: [session('before', 'draft', '准备', 4, 0)] },
    '2024-03-13': { taskSessions: [session('future', 'draft', '明天', 12, 0)] },
    '2024-03-10': { pomodoros: 1, minutes: 25 }, // a focus without a linked task
  };
  return records({ histogram });
}

test('task history is grouped by completion date with the original title and duration of each focus', () => {
  const report = focusReview(7, '2024-03-12', historyFixture());
  const detail = taskHistory(report, 'draft');
  assert.deepEqual([detail.title, detail.pomodoros, detail.minutes], ['定稿', 4, 25]);
  assert.deepEqual(detail.days.map(day => [day.key, day.minutes]), [['2024-03-12', 15], ['2024-03-06', 10]]);
  assert.deepEqual(detail.days[0].sessions.map(row => [row.id, row.title, row.minutes]), [
    ['new', '定稿', 7], ['overnight', '初稿', 5], ['legacy', '旧版导入', 3],
  ]);
  assert.equal(detail.days[0].sessions[2].startedAt, 0);
});

test('same-title tasks stay separate and unassigned or missing tasks have no history', () => {
  const report = focusReview(7, '2024-03-12', historyFixture());
  const other = taskHistory(report, 'other');
  assert.deepEqual([other.title, other.pomodoros, other.minutes], ['定稿', 1, 22]);
  assert.equal(taskHistory(report, '定稿'), null);
  assert.equal(taskHistory(report, 'missing'), null);
  assert.equal(taskHistory(focusReview(7, '2024-04-12', historyFixture()), 'draft'), null);
});

test('task history follows the selected window and includes archived sessions with no current task', () => {
  const data = historyFixture();
  assert.deepEqual(data.topThree.history, {});
  const older = taskHistory(focusReview(7, '2024-03-05', data), 'draft');
  assert.deepEqual(older.days.map(day => day.key), ['2024-03-05']);
  for (const range of [30, 90]) {
    const detail = taskHistory(focusReview(range, '2024-03-12', data), 'draft');
    assert.deepEqual(detail.days.map(day => day.key), ['2024-03-12', '2024-03-06', '2024-03-05']);
    assert.equal(detail.minutes, 29);
    assert.equal(detail.pomodoros, 5);
  }
});

test('opening histories does not reorder stored sessions or change either report export', () => {
  const data = historyFixture();
  const before = structuredClone(data);
  const report = focusReview(7, '2024-03-12', data);
  const originalOrder = report.days.at(-1).taskSessions.map(row => row.id);
  for (const task of report.tasks) {
    const detail = taskHistory(report, task.id);
    assert.equal(task.minutes, detail.days.reduce((sum, day) => sum + day.minutes, 0));
    assert.equal(task.pomodoros, detail.days.reduce((sum, day) => sum + day.sessions.length, 0));
  }
  assert.deepEqual(report.days.at(-1).taskSessions.map(row => row.id), originalOrder);
  assert.deepEqual(data, before);
  const after = focusReview(7, '2024-03-12', data);
  assert.equal(report.taskCsv, after.taskCsv);
  assert.equal(report.csv, after.csv);
});


test('focus rhythm distinguishes inactive days and uses whole-window weekday denominators',()=>{
  const data = records({ histogram:{
    '2024-03-04':{pomodoros:1,minutes:20}, '2024-03-05':{pomodoros:1,minutes:30},
    '2024-03-11':{pomodoros:1,minutes:40}, '2024-03-12':{pomodoros:1,minutes:50},
    '2024-03-13':{pomodoros:1,minutes:90},
  } });
  const report = focusReview(9,'2024-03-12',data), rhythm=focusRhythm(report);
  assert.equal(rhythm.longest,2);
  assert.equal(rhythm.endingStreak,2);
  assert.deepEqual(rhythm.weekdays[1],{weekday:1,days:2,activeDays:2,minutes:60,averageMinutes:30});
  assert.deepEqual(rhythm.weekdays[2],{weekday:2,days:2,activeDays:2,minutes:80,averageMinutes:40});
  assert.equal(rhythm.weekdays[3].averageMinutes,0);
  assert.equal(focusRhythm(focusReview(10,'2024-03-14',data)).endingStreak,0);
  assert.equal(focusRhythm(focusReview(1,'2024-03-12',data)).weekdays[1].averageMinutes,null);
});
