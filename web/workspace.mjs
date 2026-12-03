import { applyBlockTemplate } from './block-templates.mjs';

export const homeViews = { focus: '专注计时', tasks: '每日规划', habitica: 'Habitica 手动连接' };

export function landingView(state, hash) {
  if (['focus', 'tasks', 'review', 'habitica'].includes(hash)) return hash;
  if (state.timer.phase !== 'IDLE') return 'focus';
  return state.homeView ?? 'focus';
}

export function configureWorkspace(state, view, template, original) {
  if (typeof view !== 'string' || !Object.hasOwn(homeViews, view)) throw new Error('请选择一个首页。');
  if (state.homeView !== original.homeView) throw new Error('首页已在其他页面更改，请重新打开。');
  if (template !== 'keep') state.settings = applyBlockTemplate(state.settings, template, original.settings);
  state.homeView = view;
  return '工作区设置已保存。';
}
