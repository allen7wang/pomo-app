import { addDays, dayKey } from './model.mjs';
import {
  capture, commitTransfer, makeFile, maxFileBytes, pastWeeks, preview, readFile,
  changedDates, inspectFile, previewWeeks, replacementImpact, summarize, writeExclusive,
} from './local-transfer.mjs';

const labels = {tasks:'每日任务', plans:'排期', minutes:'专注分钟', notes:'专注笔记', weeks:'周计划', reviews:'周复盘'};
const actions = {
  replace: ['恢复工作区', '替换本机的任务、计划、专注记录和常规设置。保留当前设备的场景与第三方设置。'],
  append: ['导回归档周', '只补回下列日期的周计划和复盘。每日任务、排期与专注历史保持不变。'],
  remove: ['移出已归档的周', '已与本机记录逐项核对。仅移出所列周计划和周复盘，保留每日任务、排期与专注历史。'],
  undo: ['撤销上次更改', '恢复到上次操作前的本机工作区。'],
};
const daySpan = key => {
  const end = addDays(key, 6);
  return key + ' — ' + (end.slice(0,4) === key.slice(0,4) ? end.slice(5) : end);
};
const num = value => value.toLocaleString('zh-CN');
const same = (a, b) => a.current === b.current && a.legacy === b.legacy;
function impactNotice(from, to) {
  const changes = changedDates(from,to);
  const {days, weeks, settings} = replacementImpact(from, to, changes);
  const affected = [days && days + ' 天的记录', weeks && weeks + ' 周的安排或复盘', settings && '工作区设置'].filter(Boolean);
  if (!affected.length) return '';
  return `<div class="transfer-impact">以下本机内容会被更改或移除，请先保留副本。
    <strong>${affected.join('、')}</strong>
    ${days || weeks ? `<details id="transfer-details"><summary>查看受影响的日期</summary>
      <ul class="date-list">${[...changes.days,...changes.weeks].map(([date,list])=>`<li>${date} · ${list.join('、')}</li>`).join('')}</ul>
    </details>` : ''}
    <button type="button" class="text-button" id="backup-before-restore">下载当前工作区</button></div>`;
}
const summaryTable = (from, to) => {
  const a = summarize(from), b = summarize(to);
  return `<table class="transfer-compare"><thead><tr><th>项目</th><th>本机</th><th>操作后</th></tr></thead>
    <tbody>${Object.entries(labels).map(([key,label]) => `<tr><th scope="row">${label}</th><td>${num(a[key])}</td>
      <td class="${b[key] === a[key] ? '' : 'changed'}">${num(b[key])}</td></tr>`).join('')}</tbody></table>`;
};

// The rollback copy stays in this tab and expires on a new write or reload.
// Never place a second full copy in localStorage when space is already limited.
let undo = null;

export function openDataCenter({dialog, storage, download, ensureLocal, refresh, icon}, initial = 'workspace') {
  const control = selector => dialog.querySelector(selector);
  const root = document.createElement('div');
  root.className = 'data-center';
  dialog.classList.add('wide');
  dialog.replaceChildren(root);
  const active = () => dialog.open && dialog.contains(root);
  const close = `<button type="button" class="icon-button" aria-label="关闭" data-action="close">${icon('close')}</button>`;
  const header = `<div class="panel-heading"><h2 id="dialog-title">数据与备份</h2>${close}</div>`;
  let epoch = 0;
  let snapshot;
  let busy = false;
  let selected = new Set();

  function report(text, problem = false) {
    const field = control('#transfer-status');
    if (!field) return;
    field.textContent = text;
    field.classList.toggle('problem', problem);
    if (problem) field.focus({preventScroll:true});
  }
  function resetPreview() {
    epoch++;
    control('#transfer-preview').replaceChildren();
    report('');
  }
  function current() {
    ensureLocal();
    const fresh = capture(storage);
    if (!same(snapshot, fresh)) throw Error('本机记录已变化，请重新打开「数据与备份」后再试。');
    return fresh;
  }
  async function backup(keys = null) {
    const latest = current();
    const data = await makeFile(latest, Date.now(), keys);
    if (!active()) return;
    current();
    const now = new Date();
    const time = [now.getHours(),now.getMinutes(),now.getSeconds()].map(n => String(n).padStart(2,'0')).join('');
    const name = (keys ? '番时周归档-' : '番时工作区-') + dayKey(now) + '-' + time + '.json';
    download(data, name, 'application/json;charset=utf-8');
    report(keys ? '请选取下载的周归档文件进行核对。此时尚未移出任何记录。' : '已请求下载。请检查文件已保存，可重新选取文件进行核对。');
  }
  async function commit(plan, token) {
    if (busy) return;
    busy = true;
    control('#transfer-confirm').disabled = true;
    try {
      await writeExclusive(navigator.locks, () => {
        if (!active() || epoch !== token || !control('#transfer-agree')?.checked) return;
        ensureLocal();
        const written = commitTransfer(storage, snapshot, plan, Date.now());
        undo = plan.action === 'undo' ? null : {after:written, before:snapshot.state};
        snapshot = written;
        refresh(written.state);
        selected.clear();
        draw('workspace');
        report(actions[plan.action][0] + '已完成。');
      });
    } catch (error) {
      if (active() && epoch === token) {
        report(error.message, true);
        control('#transfer-confirm').disabled = false;
      }
    } finally { busy = false; }
  }

  function compare(plan, savedAt) {
    const token = epoch;
    const [title, copy] = actions[plan.action];
    const area = control('#transfer-preview');
    area.innerHTML = `<h3 tabindex="-1">${title}</h3>
      ${savedAt != null ? `<p class="verified">${icon('check')} 文件校验通过 · ${new Date(savedAt).toLocaleString('zh-CN')}</p>` : ''}
      <p>${copy}</p>
      ${plan.keys.length ? `<ul class="date-list">${plan.keys.map(k => '<li>' + daySpan(k) + '</li>').join('')}</ul>` : ''}
      ${plan.action === 'replace' ? impactNotice(snapshot.state, plan.next) : ''}
      ${summaryTable(snapshot.state, plan.next)}
      ${plan.action === 'replace' ? '<p>只使用可信来源的文件。校验可发现内容损坏，无法确认文件来源。</p>' : ''}
      <label class="consent"><input type="checkbox" id="transfer-agree">我已核对，确认${title}${plan.action === 'replace' ? '并覆盖本机现有记录' : ''}</label>
      <div class="transfer-actions"><button type="button" class="button button-quiet" id="transfer-cancel">取消</button>
        <button type="button" class="button button-primary" id="transfer-confirm" disabled>${title}</button></div>`;
    const saveCurrent = control('#backup-before-restore');
    if (saveCurrent) saveCurrent.onclick = () => backup().catch(error => report(error.message, true));
    control('#transfer-agree').onchange = event => { control('#transfer-confirm').disabled = !event.target.checked || busy; };
    control('#transfer-confirm').onclick = () => commit(plan, token);
    control('#transfer-cancel').onclick = () => { resetPreview(); control('#transfer-file').focus(); };
    area.querySelector('h3').focus({preventScroll:true});
    area.scrollIntoView({block:'start'});
  }

  function inspect(file) {
    const {weeks,free,totals} = inspectFile(current(),file,Date.now());
    const area = control('#transfer-preview');
    area.innerHTML = `<h3 tabindex="-1">${totals ? '工作区备份' : '周归档'} · 校验通过</h3>
      <p class="verified">${new Date(file.savedAt).toLocaleString('zh-CN')} · 未写入本机</p>
      <p>${totals ? Object.entries(labels).map(([key,label])=>label+' '+num(totals[key])).join(' · ') : '文件含 '+weeks.length+' 周计划及对应复盘。'}</p>
      <p>校验可以发现文件损坏，无法确认来源。只从可信文件中提取材料。</p>
      ${weeks.length ? `<h3>只补回已结束的周</h3><p>本机剩余 ${free} 个名额。保留同日起始的本机版本，不导入每日任务、专注记录和设置。</p>
      <div class="archive-list" id="week-options">${weeks.map(w=>`<label>
        <input type="checkbox" value="${w.key}" ${w.status !== '可补回' || !free ? 'disabled' : ''}>
        <strong>${daySpan(w.key)}</strong><small>${w.rows} 项 · ${w.reviews} 次复盘 · ${w.status}</small></label>`).join('')}</div>
      <button class="button button-primary" type="button" id="preview-weeks" disabled>预览勾选的周</button>` : '<p>文件没有周计划。</p>'}`;
    const button = control('#preview-weeks');
    if (button) {
      const keys = () => [...area.querySelectorAll('#week-options input:checked')].map(box=>box.value);
      control('#week-options').onchange = () => {
        const n = keys().length;
        button.disabled = n === 0 || n > free;
        button.textContent = n ? '预览补回 ' + n + ' 周' : '预览勾选的周';
        report(n>free ? '名额不足，请少选 '+(n-free)+' 周。' : '', n>free);
      };
      button.onclick = () => {
        try { compare(previewWeeks(current(),file,Date.now(),keys()),file.savedAt); }
        catch (error) { report(error.message,true); }
      };
    }
    area.querySelector('h3').focus();
  }

  async function pick(file, remove, inspectOnly) {
    resetPreview();
    if (!file) return;
    const token = epoch;
    try {
      if (file.size > maxFileBytes) throw Error('文件超过 12 MB，请选择较小的备份。');
      report('正在校验文件…');
      const data = await readFile(await file.text());
      if (!active() || token !== epoch) return;
      report('');
      if (inspectOnly) return inspect(data);
      const plan = preview(current(), data, Date.now(), remove);
      if (remove && selected.size && (plan.keys.length !== selected.size || plan.keys.some(k => !selected.has(k))))
        throw Error('归档文件和勾选的周不一致，请重新核对。');
      report('');
      compare(plan, data.savedAt);
    } catch (error) {
      if (active() && token === epoch) report(error.message, true);
    }
  }
  function draw(tab) {
    epoch++;
    const archive = tab === 'weeks', inspectOnly = tab === 'inspect';
    const summary = summarize(snapshot.state);
    const candidates = pastWeeks(snapshot.state, Date.now());
    const canUndo = undo && same(snapshot, undo.after);
    const choices = candidates.map(key => {
      const rows = snapshot.state.weeklyDrafts[key].rows;
      const n = snapshot.state.weeklyImprovement[key]?.reviews.length ?? 0;
      return `<label><input type="checkbox" value="${key}" ${selected.has(key) ? 'checked' : ''}>
        <strong>${daySpan(key)}</strong><small>${rows.length} 项计划 · ${n} 次复盘</small></label>`;
    }).join('');
    root.innerHTML = `${header}
      <div class="data-switch" role="group" aria-label="数据管理方式">
        <button type="button" data-transfer-tab="workspace" aria-pressed="${tab === 'workspace'}">备份与恢复</button>
        <button type="button" data-transfer-tab="inspect" aria-pressed="${inspectOnly}">核验与提取</button>
        <button type="button" data-transfer-tab="weeks" aria-pressed="${archive}">整理周计划</button>
      </div>
      ${canUndo ? '<div class="rollback"><span>本页可撤销一次，刷新或改动后失效。</span><button class="text-button" id="transfer-undo" type="button">撤销上次更改</button></div>' : ''}
      <div class="data-totals">
        <div><strong>${num(summary.tasks)}</strong>每日任务</div>
        <div><strong>${num(summary.minutes)}</strong>专注分钟</div>
        <div><strong>${num(summary.notes)}</strong>专注笔记</div>
        <div><strong>${summary.weeks}<small> / 52</small></strong>已用周数</div>
      </div>
      ${inspectOnly ? '' : archive ? `<section><h3>选择已结束的周</h3><p>归档包含周目标、任务和复盘。下载并核对后可腾出周计划名额。导回时请用「备份与恢复」。</p>
        ${choices ? `<div class="archive-list">${choices}</div>` : '<p class="no-weeks">还没有已结束的周。当前周和未来计划会保留。</p>'}
        <button class="button button-primary" id="download-weeks" type="button" disabled></button></section>` :
        `<section><h3>备份本机工作区</h3><p>保存任务、排期、周计划、复盘、笔记、种植和常规设置。场景偏好与第三方设置留在本机。</p>
        <button type="button" class="button button-primary" id="download-workspace">${icon('download')} 下载备份</button></section>`}
      <section><h3>${inspectOnly ? '验证备份文件' : archive ? '核对归档后移出' : '从文件恢复'}</h3>
      <p>${inspectOnly ? '只读检查工作区备份或周归档，可从文件中单独补回缺少的历史周。' : archive ? '选取已下载的周归档。只有与本机完全一致的周才能移出。' : '选取番时工作区备份或周归档，先核对差异，再决定是否写入。'}</p>
      <label class="file-select">${icon('plus')} ${archive ? '核对周归档' : '选择 JSON 文件'}<input type="file" id="transfer-file" accept=".json,application/json"></label>
      </section>
      <div id="transfer-preview"></div>
      <p class="local-copy">只在当前浏览器处理。文件含明文记录，请妥善保存。单个文件最大 12 MB。</p>
      <p role="status" tabindex="-1" id="transfer-status"></p>`;
    for (const button of root.querySelectorAll('[data-transfer-tab]')) {
      button.onclick = () => { draw(button.dataset.transferTab); control('.data-switch [aria-pressed=true]').focus(); };
    }
    if (canUndo) control('#transfer-undo').onclick = () => {
      resetPreview();
      compare({action:'undo', next:undo.before, keys:[]});
    };
    if (archive) {
      const button = control('#download-weeks');
      const label = () => {
        button.disabled = selected.size === 0;
        button.textContent = selected.size ? '下载 ' + selected.size + ' 周归档' : '下载周归档';
      };
      for (const box of root.querySelectorAll('.archive-list input')) {
        box.onchange = () => {
          if (box.checked) selected.add(box.value); else selected.delete(box.value);
          resetPreview();
          label();
        };
      }
      label();
      button.onclick = () => backup([...selected].sort()).catch(error => report(error.message, true));
    } else if (!inspectOnly) control('#download-workspace').onclick = () => backup().catch(error => report(error.message, true));
    control('#transfer-file').onchange = event => {
      const input = event.target;
      const file = input.files[0];
      input.value = '';
      void pick(file, archive, inspectOnly);
    };
    dialog.scrollTop = 0;
  }
  try {
    ensureLocal();
    snapshot = capture(storage);
    if (undo && !same(snapshot, undo.after)) undo = null;
    draw(initial);
  } catch (error) {
    root.innerHTML = header + '<p class="problem" role="alert"></p>';
    root.querySelector('p').textContent = error instanceof SyntaxError || error instanceof TypeError ? '本机数据格式异常，请保留原记录。' : error.message;
  }
  dialog.showModal();
}
