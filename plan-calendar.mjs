import { addDays, rangeEnd, rangeLabel, rangeStart } from './model.mjs';
import { locate } from './tasks.mjs';

export function calendarBlocks(state, day) {
  const blocks = new Map();
  const settings = state.settings;
  const boundary = rangeStart(settings.blockTimeRanges[0]);
  let skipped = 0;
  for (const plan of state.plans[day] ?? []) {
    const range = settings.blockTimeRanges[plan.block];
    if (!settings.enableBlockMode || plan.block >= settings.blockCount || !range || plan.range !== rangeLabel(range)) {
      skipped++;
      continue;
    }
    if (!blocks.has(plan.block)) {
      const startDay = rangeStart(range) < boundary ? addDays(day, 1) : day;
      const endDay = rangeEnd(range) <= rangeStart(range) ? addDays(startDay, 1) : startDay;
      const [start, end] = plan.range.split('–');
      blocks.set(plan.block, { anchorId: plan.id, block: plan.block, start: startDay + ' ' + start, end: endDay + ' ' + end, tasks: [] });
    }
    const found = locate(state.topThree, plan.taskId);
    blocks.get(plan.block).tasks.push({ title: found?.key === day ? found.task.title : plan.title, estimate: plan.estimate });
  }
  return { day, skipped, blocks: [...blocks.values()].sort((a, b) => a.start.localeCompare(b.start) || a.block - b.block) };
}

function textValue(value) {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replaceAll('\\', '\\\\').replace(/\r\n|[\r\n]/g, '\\n').replace(/[,;]/g, c => '\\' + c);
}

// Fold content lines by UTF-8 octets without splitting a character.
function fold(line) {
  const encoder = new TextEncoder();
  let output = '', bytes = 0;
  for (const char of line) {
    const length = encoder.encode(char).length;
    if (bytes + length > 75) { output += '\r\n '; bytes = 1; }
    output += char;
    bytes += length;
  }
  return output;
}

export function calendarFile(preview, now) {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const localTime = value => value.replace(/[-:]/g, '').replace(' ', 'T') + '00';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Pomo//Time Blocks//ZH', 'CALSCALE:GREGORIAN'];
  for (const { anchorId, block, start, end, tasks } of preview.blocks) {
    const desc = tasks.map(t => t.title + ' · 预计 ' + t.estimate + ' 个番茄').join('\n');
    lines.push('BEGIN:VEVENT', 'UID:' + textValue(`pomo-${anchorId}-${preview.day}-b${block + 1}@local.invalid`), 'DTSTAMP:' + stamp,
      'DTSTART:' + localTime(start), 'DTEND:' + localTime(end),
      'SUMMARY:' + textValue(`B${block + 1} · ${tasks.map(t => t.title).join('、')}`),
      'DESCRIPTION:' + textValue(desc), 'END:VEVENT');
  }
  return [...lines, 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n';
}
