import { normalizeSettings, rangeLabel, rangeStart } from './model.mjs';

// Durations are measured from the existing task-day boundary, including the overnight block.
export const blockTemplates = [
  { id: 'workday', name: '工作日', minutes: [300, 180, 90, 270, 600] },
  { id: 'study', name: '晚间自习', minutes: [840, 90, 90, 420] },
  { id: 'classic', name: '全天三小时', minutes: Array(8).fill(180) },
];

export function templateRanges(templateId, settings) {
  const template = blockTemplates.find(item => item.id === templateId);
  if (!template) throw new Error('请选择一个时间块模板。');
  let start = rangeStart(settings.blockTimeRanges[0]);
  return template.minutes.map(duration => {
    const end = (start + duration) % 1440;
    const range = { startHour: Math.floor(start / 60), startMinute: start % 60, endHour: Math.floor(end / 60), endMinute: end % 60 };
    start = end;
    return range;
  });
}

export function applyBlockTemplate(settings, templateId, previewed) {
  const ranges = templateRanges(templateId, previewed);
  // Inactive slots can become active again. Check every slot this operation will replace.
  const changed = settings.enableBlockMode !== previewed.enableBlockMode || settings.blockCount !== previewed.blockCount ||
    ranges.some((_, i) => {
      const current = settings.blockTimeRanges[i];
      const original = previewed.blockTimeRanges[i];
      return current && original ? rangeLabel(current) !== rangeLabel(original) : current !== original;
    });
  if (changed) throw new Error('时间块已在其他页面修改，请关闭后重新预览。');
  return normalizeSettings({
    ...settings, enableBlockMode: true, blockCount: ranges.length,
    blockTimeRanges: [...ranges, ...settings.blockTimeRanges.slice(ranges.length)],
  });
}
