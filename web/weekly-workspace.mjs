import {addDays, parseDayKey, logicalDayKey, newId, rangeLabel} from './model.mjs';
import {activeTasks, addTask, canAddTask, locate} from './tasks.mjs';
import {blockBudgets,savePlan} from './plans.mjs';
const valid=(b,m)=>{if(!b)throw Error(m);};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const identifier=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(s);
const bounded=(s,n)=>typeof s==='string'&&s.trim().length>0&&s.length<=n;
const within=(day,start)=>!!parseDayKey(day)&&day>=start&&day<=addDays(start,6);
export function decodeWeeks(raw){
  if(raw===undefined)return {};
  valid(raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).length<=52,'周工作区格式或数量无效。');
  const ids=new Set();
  for(const [start,draft] of Object.entries(raw)){
    valid(!!parseDayKey(start)&&exact(draft,['rows','days'])&&Array.isArray(draft.rows)&&draft.rows.length<=70&&draft.days&&typeof draft.days==='object'&&!Array.isArray(draft.days),'周草案无效。');
    for(const r of draft.rows){
      valid(exact(r,['id','day','title','category','categoryName','block','range','estimate',...(Object.hasOwn(r,'priority')?['priority']:[])])&&(!Object.hasOwn(r,'priority')||Number.isInteger(r.priority)&&r.priority>=1&&r.priority<=3)&&identifier(r.id)&&!ids.has(r.id)&&within(r.day,start)&&bounded(r.title,200)&&Number.isInteger(r.category)&&r.category>=0&&r.category<100&&bounded(r.categoryName,100)&&Number.isInteger(r.block)&&r.block>=0&&r.block<24&&bounded(r.range,40)&&Number.isInteger(r.estimate)&&r.estimate>=1&&r.estimate<=12,'周任务信息无效。');ids.add(r.id);
    }
    for(const [day,links] of Object.entries(draft.days)){
      const expected=draft.rows.filter(r=>r.day===day);
      valid(within(day,start)&&Array.isArray(links)&&links.length===expected.length&&expected.length>0,'日应用记录无效。');
      const seen=new Set();
      for(const l of links){valid(exact(l,['rowId','taskId','planId'])&&identifier(l.rowId)&&identifier(l.taskId)&&identifier(l.planId)&&expected.some(r=>r.id===l.rowId)&&!seen.has(l.rowId),'日应用关联无效。');seen.add(l.rowId);}
    }
  }
  return structuredClone(raw);
}
// Input is relative day, category and block (1-based), estimate and title; range and
// category label are captured at drafting time, not silently remapped at application.
export function parseWeeklyRows(state,start,raw){
  valid(!!parseDayKey(start)&&state.settings.enableBlockMode,'请选择日期并先开启时间块。');
  const lines=raw.trim().split(/\r?\n/).filter(Boolean),days=Array.from({length:7},(_,i)=>addDays(start,i));
  valid(lines.length<=70,'一周最多 70 项任务。');
  return lines.map((l,i)=>{
    const parts=l.split('\t'),[day,category,block,estimate,title,priority]=parts, c=Number(category)-1,b=Number(block)-1,n=Number(estimate);
    valid((parts.length===5||parts.length===6&&/^[1-3]$/.test(priority))&&/^[1-7]$/.test(day)&&Number.isInteger(c)&&c>=0&&c<state.topThree.categoryNames.length&&Number.isInteger(b)&&b>=0&&b<state.settings.blockCount&&Number.isInteger(n)&&n>=1&&n<=12&&bounded(title,200),'第 '+(i+1)+' 行格式无效。');
    return {id:newId(),day:days[Number(day)-1],title:title.trim(),category:c,categoryName:state.topThree.categoryNames[c],block:b,range:rangeLabel(state.settings.blockTimeRanges[b]),estimate:n,...(priority?{priority:Number(priority)}:{})};
  });
}
export function saveWeeklyDraft(state,start,rows){
  const prior=state.weeklyDrafts?.[start]??{rows:[],days:{}};
  // Applied days remain immutable, including their original planned row identity.
  const frozen=prior.rows.filter(r=>Object.hasOwn(prior.days,r.day));
  const old=prior.rows.filter(r=>!Object.hasOwn(prior.days,r.day));
  const used=new Set();
  const editable=rows.filter(r=>!Object.hasOwn(prior.days,r.day)).map(r=>{
    const signature=r=>JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k])=>k!=='id')));
    const match=old.find(o=>!used.has(o.id)&&signature(o)===signature(r));
    if(match){used.add(match.id);return {...r,id:match.id};}return r;
  });
  valid(!rows.some(r=>Object.hasOwn(prior.days,r.day)),'已应用日期不可改写，请从剩余日期开始。');
  state.weeklyDrafts=decodeWeeks({...state.weeklyDrafts,[start]:{rows:[...frozen,...editable],days:prior.days}});
}
export function copyWeek(state,from,to){
  const src=state.weeklyDrafts?.[from];valid(src&&!state.weeklyDrafts?.[to]&&parseDayKey(to)&&to>addDays(from,6),'复制目标需在本周之后且不存在草案。');
  const rows=src.rows.map(r=>({...r,id:newId(),day:addDays(to,Array.from({length:7},(_,i)=>addDays(from,i)).indexOf(r.day))}));
  saveWeekGoals(state,to,state.weeklyImprovement[from]?.goals||[],rows);
}
export function previewWeekDay(state,start,day){
  const draft=state.weeklyDrafts?.[start];valid(draft&&within(day,start),'找不到日期草案。');
  const rows=draft.rows.filter(r=>r.day===day), applied=!!draft.days[day];
  const errors=[],budgets=blockBudgets(state.settings,state.plans[day]??[]);
  if(!budgets.length)errors.push('时间块模式未开启。');
  const categories=new Map();
  for(const r of rows){
    const budget=budgets[r.block];
    if(state.topThree.categoryNames[r.category]!==r.categoryName||!budget||budget.range!==r.range){errors.push(r.title+'：分类或时段已变化。');continue;}
    budget.planned+=r.estimate;
    categories.set(r.category,(categories.get(r.category)||0)+1);
  }
  for(const [c,n] of categories)if(c<2&&activeTasks(state.topThree,day,c).length+n>3)errors.push(state.topThree.categoryNames[c]+'：超过当日 3 项上限。');
  for(const b of budgets)if(b.planned>b.target)errors.push('B'+(b.index+1)+'：超过预算 '+(b.planned-b.target)+' 个。');
  // Include the day tasks/plans and settings snapshot; apply checks under the app lock.
  const stamp=JSON.stringify([draft.rows.filter(r=>r.day===day),draft.days[day]??null,state.settings.blockCount,state.settings.enableBlockMode,state.settings.blockTimeRanges,state.settings.blockPomoCount,state.topThree.categoryNames,state.topThree.history[day]??null,state.plans[day]??[],state.topThree.cloudAccount]);
  return {rows,applied,errors,budgets,stamp};
}
export function applyWeekDay(state,now,start,day,preview){
  const current=previewWeekDay(state,start,day);
  valid(logicalDayKey(state.settings,now)===day,'仅可把今天的草案应用到今日任务。');
  valid(current.stamp===preview.stamp&&!current.applied&&current.rows.length&&!current.errors.length,'计划或当日记录已变化，或超出容量，请重新预览。');
  valid(state.timer.phase!=='POMODORO','请先完成或结束正在进行的专注。');
  // Work on a clone: the operation is atomic even if a later row cannot be saved.
  const next=structuredClone(state),links=[];
  for(const r of current.rows){
    valid(canAddTask(next.topThree,day,r.category),'任务容量已变化。');
    const task=addTask(next.topThree,day,r.category,r.title,next.topThree.cloudAccount||null);
    savePlan(next,now,{day,taskId:task.id,block:r.block,estimate:r.estimate,previousId:null});
    const plan=next.plans[day].find(p=>p.taskId===task.id);
    links.push({rowId:r.id,taskId:task.id,planId:plan.id});
  }
  next.weeklyDrafts[start].days[day]=links;decodeWeeks(next.weeklyDrafts);
  Object.assign(state,next);
}
export function weekReview(state,start,cutoff=addDays(start,6)){
  const draft=state.weeklyDrafts[start];valid(draft&&!!parseDayKey(cutoff),'找不到周工作区。');
  const links=Object.values(draft.days).flat();
  return draft.rows.map(r=>{
    const l=links.find(l=>l.rowId===r.id),p=l&&(state.plans[r.day]||[]).find(p=>p.id===l.planId&&p.taskId===l.taskId);
    const task=l&&locate(state.topThree,l.taskId);
    const seen=new Set(),sessions=[];
    if(l)for(const [day,record] of Object.entries(state.histogram).sort(([a],[b])=>a.localeCompare(b))){
      if(day<r.day||day>cutoff)continue;
      for(const session of record.taskSessions||[]){
        if(session.taskId===l.taskId&&session.planId===l.planId&&!seen.has(session.id)){seen.add(session.id);sessions.push({id:session.id,day,minutes:session.minutes});}
      }
    }
    return {...r,applied:!!l,taskId:l?.taskId??null,planId:l?.planId??null,
      status:!l?'unapplied':!task?'removed':task.key!==r.day?(task.task.isCompleted?'moved-completed':'moved'):task.task.isCompleted?'completed':'unfinished',
      actual:l?sessions.length:null,minutes:l?sessions.reduce((n,s)=>n+s.minutes,0):null,sessions,planRemoved:!!l&&!p};
  });
}

const reasons=['none','too-much','schedule-change','blocked','interrupted','replanned','other'];
const statuses=['unapplied','removed','moved','moved-completed','completed','unfinished'];
const goalList=x=>Array.isArray(x)&&x.length<=3&&x.every(g=>bounded(g,200))&&new Set(x).size===x.length;
export function decodeImprovements(raw,weeks){
  if(raw===undefined)return {};
  valid(raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).length<=52,'周改进记录无效。');
  const ids=new Set();
  for(const [start,x] of Object.entries(raw)){
    valid(!!parseDayKey(start)&&weeks[start]&&exact(x,['goals','reviews'])&&goalList(x.goals)&&Array.isArray(x.reviews)&&x.reviews.length<=12,'周目标或复盘无效。');
    for(const row of weeks[start].rows)valid(!row.priority||row.priority<=x.goals.length,'任务关联优先级目标不存在。');
    for(const review of x.reviews){
      valid(exact(review,['id','asOf','goals','rows'])&&identifier(review.id)&&!ids.has(review.id)&&!!parseDayKey(review.asOf)&&review.asOf>=start&&goalList(review.goals)&&Array.isArray(review.rows)&&review.rows.length<=70,'复盘快照无效。');ids.add(review.id);
      const rowIds=new Set();
      for(const r of review.rows){
        const keys=['id','day','title','category','categoryName','block','range','estimate','applied','taskId','planId','status','actual','minutes','sessions','planRemoved','reason','note',...(Object.hasOwn(r,'priority')?['priority']:[])];
        valid(exact(r,keys)&&identifier(r.id)&&!rowIds.has(r.id)&&within(r.day,start)&&bounded(r.title,200)&&Number.isInteger(r.category)&&r.category>=0&&r.category<100&&bounded(r.categoryName,100)&&Number.isInteger(r.block)&&r.block>=0&&r.block<24&&bounded(r.range,40)&&Number.isInteger(r.estimate)&&r.estimate>=1&&r.estimate<=12&&(!r.priority||Number.isInteger(r.priority)&&r.priority>=1&&r.priority<=review.goals.length)&&statuses.includes(r.status)&&typeof r.applied==='boolean'&&typeof r.planRemoved==='boolean'&&reasons.includes(r.reason)&&typeof r.note==='string'&&r.note.length<=300&&Array.isArray(r.sessions)&&r.sessions.length<=500,'复盘条目无效。');
        rowIds.add(r.id);
        const uniqueSessions=new Set();
        for(const s of r.sessions){valid(exact(s,['id','day','minutes'])&&identifier(s.id)&&!uniqueSessions.has(s.id)&&!!parseDayKey(s.day)&&s.day>=r.day&&s.day<=review.asOf&&Number.isInteger(s.minutes)&&s.minutes>0&&s.minutes<=1440,'专注证据无效。');uniqueSessions.add(s.id);}
        valid(r.applied?(identifier(r.taskId)&&identifier(r.planId)&&r.status!=='unapplied'&&r.actual===r.sessions.length&&r.minutes===r.sessions.reduce((n,s)=>n+s.minutes,0)):(r.taskId===null&&r.planId===null&&r.status==='unapplied'&&r.actual===null&&r.minutes===null&&!r.sessions.length&&!r.planRemoved),'复盘关联无效。');
      }
    }
  }
  for(const [start,draft] of Object.entries(weeks))valid(draft.rows.every(r=>!r.priority||r.priority<=(raw[start]?.goals.length||0)),'任务关联优先级目标不存在。');
  return structuredClone(raw);
}
export function saveWeekGoals(state,start,goals,rows){
  valid(goalList(goals),'最多三个不重复的明确优先目标。');
  const next=structuredClone(state),prior=next.weeklyImprovement[start]||{goals:[],reviews:[]};
  // Never relabel an applied task: its priority retains the exact goal text.
  const frozen=next.weeklyDrafts[start]?.rows.filter(r=>next.weeklyDrafts[start].days[r.day])||[];
  for(const r of frozen)valid(!r.priority||prior.goals[r.priority-1]===goals[r.priority-1],'不能改写已应用任务的目标。');
  saveWeeklyDraft(next,start,rows);
  next.weeklyImprovement[start]={goals:[...goals],reviews:prior.reviews};
  decodeImprovements(next.weeklyImprovement,next.weeklyDrafts);
  Object.assign(state,next);
}
export function previewWeekReview(state,start,asOf){
  const rows=weekReview(state,start,asOf),goals=state.weeklyImprovement[start]?.goals||[];
  return {rows,goals,asOf,stamp:JSON.stringify([rows,goals])};
}
export function recordWeekReview(state,start,asOf,preview,notes){
  const actual=previewWeekReview(state,start,asOf);
  valid(actual.stamp===preview.stamp&&actual.rows.length&&asOf>=start,'执行记录已变化，请重新预览。');
  const next=structuredClone(state),prior=next.weeklyImprovement[start]||{goals:[],reviews:[]};
  const rows=actual.rows.map(r=>({...r,reason:notes[r.id]?.reason||'none',note:notes[r.id]?.note||''}));
  valid(rows.every(r=>['completed','moved-completed'].includes(r.status)||r.reason!=='none'),'请为未完成或待应用任务明确复盘原因。');
  const review={id:newId(),asOf,goals:actual.goals,rows};
  next.weeklyImprovement[start]={goals:prior.goals,reviews:[...prior.reviews,review]};
  decodeImprovements(next.weeklyImprovement,next.weeklyDrafts);Object.assign(state,next);return review;
}
export function previewCarry(state,start,reviewId){
  const review=state.weeklyImprovement[start]?.reviews.find(r=>r.id===reviewId),target=addDays(start,7);
  valid(review&&!state.weeklyDrafts[target],'下一周已有草案或找不到复盘。');
  const current=weekReview(state,start,review.asOf);
  const rows=review.rows.filter(r=>['unfinished','unapplied'].includes(r.status)&&current.some(c=>c.id===r.id&&c.status===r.status&&c.taskId===r.taskId&&c.title===r.title));
  return {target,goals:review.goals,rows,stamp:JSON.stringify([target,review,rows,state.settings.blockTimeRanges,state.topThree.categoryNames,state.settings.blockCount])};
}
export function carryReview(state,start,reviewId,preview,rowIds){
  const current=previewCarry(state,start,reviewId);
  valid(current.stamp===preview.stamp&&rowIds.length&&new Set(rowIds).size===rowIds.length&&rowIds.every(id=>current.rows.some(r=>r.id===id)),'候选已变化，请重新预览。');
  const next=structuredClone(state);
  const rows=current.rows.filter(r=>rowIds.includes(r.id)).map(r=>({...Object.fromEntries(['title','category','categoryName','block','range','estimate','priority'].filter(k=>Object.hasOwn(r,k)).map(k=>[k,r[k]])),id:newId(),day:addDays(r.day,7)}));
  saveWeekGoals(next,current.target,current.goals,rows);
  for(const day of new Set(rows.map(r=>r.day)))valid(!previewWeekDay(next,current.target,day).errors.length,'下周容量或分类/时段有冲突，请调整当前选择。');
  Object.assign(state,next);
}
