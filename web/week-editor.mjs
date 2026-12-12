import { addDays, rangeLabel } from './model.mjs';
import { parseWeeklyRows, previewWeekDay, saveWeekGoals } from './weekly-workspace.mjs';

const goalsOf = text => text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);

export function weekStamp(state, start) {
  const { blockCount, blockTimeRanges, enableBlockMode } = state.settings;
  return JSON.stringify([state.weeklyDrafts[start], state.weeklyImprovement[start],
    state.topThree.categoryNames, blockCount, blockTimeRanges, enableBlockMode]);
}

export function saveWeekEdit(state, start, stamp, values) {
  if (weekStamp(state, start) !== stamp) throw Error('周计划、分类或时段已变化，请重新打开后再确认。');
  const goals = goalsOf(values.get('goals'));
  const rows = parseWeeklyRows(state, start, values.get('rows'));
  if (!rows.length && !goals.length && !state.weeklyDrafts[start]) throw Error('先添加一件任务或填写一个目标。');
  saveWeekGoals(state, start, goals, rows);
}

// Keep the paste format and the editable cards in sync. Always serialize a blank card:
// the parser must reject an incomplete task instead of silently dropping it.
export function serializeWeek(rows, days) {
  return rows.map(row => [
    days.indexOf(row.day) + 1, row.category + 1, row.block + 1, row.estimate,
    row.title.replace(/[\t\r\n]/g, ' '), ...(row.priority ? [row.priority] : []),
  ].join('\t')).join('\n');
}

export function weekEditor({ form, state, start, today, days, editable, escape, icon, weekdayOf, categoryLabel }) {
  const { rows: raw, goals } = form.elements;
  const date = form.querySelector('#weekly-date');
  const list = form.querySelector('#week-cards');
  const preview = form.querySelector('#weekly-preview');
  const add = form.querySelector('#week-add');
  const note = form.querySelector('#week-dirty');
  const sticky = form.querySelector('.form-foot');
  sticky.prepend(note);
  const frozen = state.weeklyDrafts[start]?.days ?? {};
  const available = days.filter(day => !frozen[day]);
  const initial = [raw.value, goals.value];
  const changed = () => raw.value !== initial[0] || goals.value !== initial[1] || !!list.querySelector('[data-col=title]:invalid');
  const option = (value, text, selected) =>
    `<option value="${escape(value)}" ${value === selected ? 'selected' : ''}>${escape(text)}</option>`;
  function priorities(selected) {
    const names = goalsOf(goals.value).slice(0, 3);
    return option(0, '无关联', selected) + Array.from({length: Math.max(names.length, selected)}, (_, i) =>
      option(i + 1, (i + 1) + ' · ' + (names[i] || '目标缺失'), selected)).join('');
  }
  function append(row) {
    const card = document.createElement('fieldset');
    card.className = 'week-card';
    card.innerHTML = `
      <legend>计划任务</legend>
      <div class="week-title">
        <input data-col="title" aria-label="任务名称" placeholder="要完成什么？" maxlength="200" value="${escape(row.title)}" required>
        <button class="icon-button" type="button" aria-label="移除这项草案">${icon('trash')}</button>
      </div>
      <label>任务日<select data-col="day">${available.map(d => option(d, (d === today ? '今天' : weekdayOf(d)) + ' ' + d.slice(5), row.day)).join('')}</select></label>
      <label>分类<select data-col="category">${state.topThree.categoryNames.map((n,i) => option(i, categoryLabel(n, i), row.category)).join('')}</select></label>
      <label class="week-block">时间块<select data-col="block">${Array.from({length: state.settings.blockCount}, (_,i) =>
        option(i, 'B' + (i+1) + ' · ' + rangeLabel(state.settings.blockTimeRanges[i]), row.block)).join('')}</select></label>
      <label>预计番茄<input data-col="estimate" type="number" min="1" max="12" value="${row.estimate}" required></label>
      <label>优先目标<select data-col="priority">${priorities(row.priority || 0)}</select></label>`;
    card.querySelector('button').addEventListener('click', () => {
      card.remove();
      sync();
      add.focus();
    });
    list.append(card);
    return card;
  }

  function sync() {
    const records = [...list.children].map(card => {
      const read = field => card.querySelector('[data-col=' + field + ']').value;
      return { day: read('day'), title: read('title'), category: +read('category'),
        block: +read('block'), estimate: read('estimate'), priority: +read('priority') };
    });
    raw.value = serializeWeek(records, days);
    update();
  }

  function update() {
    const dirty = changed();
    note.hidden = !dirty;
    date.disabled = dirty;
    form.querySelector('#week-jump').disabled = dirty;
    for (const button of form.querySelectorAll('[data-saved]')) button.disabled = dirty;
    add.disabled = !available.length || list.childElementCount >= 70 || !state.settings.enableBlockMode;
    const errors = [];
    try {
      const test = { ...state };
      const parsed = parseWeeklyRows(test, start, raw.value);
      saveWeekGoals(test, start, goalsOf(goals.value), parsed);
      const tiles = days.map(day => {
        const p = previewWeekDay(test, start, day);
        const invalid = !p.applied && p.rows.length && p.errors.length;
        if (invalid) errors.push(day.slice(5) + ' ' + p.errors.join('、'));
        const count = p.rows.reduce((sum, r) => sum + r.estimate, 0);
        return `<div class="${invalid ? 'warn' : day === today ? 'today' : ''}">
          <span>${day === today ? '今天' : weekdayOf(day)}</span><strong>${day.slice(5)}</strong>
          <span>${p.applied ? '已应用' : count ? count + ' 番' : '—'}</span></div>`;
      });
      preview.innerHTML = '<div class="week-strip">' + tiles.join('') + '</div>';
      if (errors.length) preview.insertAdjacentHTML('beforeend', '<p class="week-warning">' + escape(errors.join(' · ')) + '</p>');
    } catch (error) {
      preview.textContent = error.message;
    }
  }
  function paste() {
    list.replaceChildren();
    try {
      const rows = parseWeeklyRows(state, start, raw.value);
      if (rows.some(row => frozen[row.day])) throw Error('已应用的日期不可改写。');
      rows.forEach(append);
      add.disabled = false;
    } catch {
      update();
      add.disabled = true;
      return;
    }
    update();
  }
  raw.addEventListener('input', paste);
  list.addEventListener('input', sync);
  goals.addEventListener('input', () => {
    for (const select of list.querySelectorAll('[data-col=priority]')) select.innerHTML = priorities(+select.value);
    update();
  });
  add.addEventListener('click', () => {
    const day = available.find(d => d >= today) ?? available[0];
    const card = append({day, category: 0, block: 0, estimate: 1, title: ''});
    sync();
    card.querySelector('input').focus();
  });
  editable.forEach(append);
  update();
  return changed;
}

export function weekDays(start) {
  return Array.from({length: 7}, (_, i) => addDays(start, i));
}
