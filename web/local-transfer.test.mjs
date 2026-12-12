import test from 'node:test';
import assert from 'node:assert/strict';
import { freshState, loadState, storageKey, legacyKey } from './storage.mjs';
import { addDays, logicalDayKey, startPomodoro, settleTimer, abandon } from './model.mjs';
import { addTask } from './tasks.mjs';
import { savePlan } from './plans.mjs';
import { parseWeeklyRows, saveWeekGoals, recordWeekReview, previewWeekReview } from './weekly-workspace.mjs';
import { capture, commitTransfer, makeFile, maxFileBytes, pastWeeks, preview, readFile, summarize, replacementImpact,
  changedDates, inspectFile, previewWeeks, reserveLocalSession, writeExclusive } from './local-transfer.mjs';

const now = new Date(2026,11,12,12,0).getTime();
const today = logicalDayKey(freshState().settings,now);
const earlier = addDays(today,-7);
function memory(state = freshState()) {
  const values = new Map(state ? [[storageKey, JSON.stringify(state)]] : []);
  return {
    getItem: k => values.get(k) ?? null,
    setItem(k,v) { values.set(k,v); },
  };
}
function week(state, key = earlier) {
  const rows = parseWeeklyRows(state,key,'1\t1\t1\t1\t周计划\t1');
  saveWeekGoals(state,key,['整理样本'],rows);
  const p = previewWeekReview(state,key,today);
  recordWeekReview(state,key,today,p,{[rows[0].id]:{reason:'other',note:'下次继续'}});
}
function example() {
  const state = freshState();
  week(state);
  const task = addTask(state.topThree,today,0,'合成任务',null);
  savePlan(state,now,{taskId:task.id,day:today,block:0,estimate:1,previousId:null});
  state.settings.pomoDurationMins=1;
  startPomodoro(state,now,{task,owner:null});
  settleTimer(state,now+60001);
  abandon(state,now+60002);
  state.histogram[today].taskSessions[0].outcome='已核验';
  return state;
}
const fileOf = async state => readFile(await makeFile(capture(memory(state)),now));

test('workspace including reviewed weeks, a completed focus, task, note and plants round trips',async()=>{
  const data = example();
  const file = await fileOf(data);
  const target = memory(null);
  const snap = capture(target);
  const plan = preview(snap,file,now);
  assert.deepEqual(summarize(plan.next),{tasks:1,plans:1,minutes:1,notes:1,weeks:1,reviews:1});
  assert.equal(target.getItem(storageKey),null);
  const after = commitTransfer(target,snap,plan,now);
  assert.deepEqual(loadState(target).state,data);
  assert.throws(()=>preview(after,file,now),/相同/);
  commitTransfer(target,after,{action:'undo',next:snap.state},now);
  assert.deepEqual(loadState(target).state,freshState());
});

test('equal totals still highlight changed dates, changed weeks and local preferences before replacement',()=>{
  const before = example();
  const after = structuredClone(before);
  after.topThree.history[today].taskGroups[0][0].title='同一天改名';
  after.histogram[today].taskSessions[0].outcome='另一份笔记';
  after.weeklyDrafts[earlier].rows[0].title='另一条安排';
  after.weeklyImprovement[earlier].goals=['不同目标'];
  after.settings.sound = !before.settings.sound;
  assert.deepEqual(summarize(before),summarize(after));
  assert.deepEqual(replacementImpact(before,after),{days:1,weeks:1,settings:true});
  assert.deepEqual(replacementImpact(freshState(),before),{days:0,weeks:0,settings:true});
});

test('a pending update from a legacy tab cannot be omitted from a backup',()=>{
  const data=example();
  data.legacy={tasks:[],sessions:[]};
  const target=memory(data);
  const legacy={timer:{},settings:{},blocks:{},tasks:[],sessions:[{id:'old',end:now,minutes:2}]};
  target.setItem(legacyKey,JSON.stringify(legacy));
  assert.throws(()=>capture(target),/迁移/);
  assert.equal(target.getItem(storageKey),JSON.stringify(data));
});

test('source integration options are excluded, destination choices preserved',async()=>{
  const data=example(), dst=freshState();
  data.settings.pomodoroTaskId='synthetic-reference';
  data.settings.customPomodoroTask=true;
  data.settings.breakExtentionNotify=true;
  dst.settings.blockRewardEnabled=false;
  const text=await makeFile(capture(memory(data)),now);
  assert.doesNotMatch(text,/synthetic-reference/);
  const plan=preview(capture(memory(dst)),await readFile(text),now);
  assert.equal(plan.next.settings.blockRewardEnabled,false);
  assert.equal(plan.next.settings.customPomodoroTask,false);
  assert.equal(plan.next.settings.breakExtentionNotify,false);
  assert.equal(data.settings.customPomodoroTask,true);
});

test('invalid envelope, oversized, changed, raw account state, unsupported version and damaged files fail closed',async()=>{
  const raw=await makeFile(capture(memory(example())),now);
  for (const text of ['{', JSON.stringify(example()),raw.replace('合成任务','内容变化'),raw.replace('"version":1','"version":9')]) {
    await assert.rejects(()=>readFile(text));
  }
  await assert.rejects(()=>readFile('a'.repeat(maxFileBytes+1)),/12 MB/);
});

test('even checksummed files must pass independent state validation',async()=>{
  const good=JSON.parse(await makeFile(capture(memory(example())),now));
  for (const edit of [
    s=>{s.timer.running=true;s.timer.endsAt=now+5000;},
    s=>{s.settings.pomoHabitPlus=true;},
    s=>{s.topThree.cloudAccount='owner';},
    s=>{s.topThree.deletedCloudIds=['old'];},
    s=>{s.topThree.history[today].taskGroups[0][0].habiticaTaskId='foreign';},
    s=>{s.topThree.history[today].taskGroups[0].push({...s.topThree.history[today].taskGroups[0][0]});},
    s=>{s.topThree.history.unknown=s.topThree.history[today];},
    s=>{s.histogram[today].taskSessions[0].startedAt=1e40;},
    s=>{s.dailyBlocks[today].blockProgress[0]=1e10;},
    s=>{s.extra=true;},
  ]) {
    const {sha256,...body}=structuredClone(good);
    edit(body.data);
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(body)));
    await assert.rejects(()=>readFile(JSON.stringify({...body,sha256:Buffer.from(digest).toString('hex')})),/不完整/);
  }
});

test('live, paused and waiting timer phases never transfer',()=>{
  const state=freshState();
  startPomodoro(state,now,{task:null,owner:null});
  assert.throws(()=>capture(memory(state)),/计时/);
  state.timer.running=false;state.timer.endsAt=0;state.timer.pausedRemaining=100;
  assert.throws(()=>capture(memory(state)),/计时/);
  state.timer.phase='MANUAL_BREAK';
  assert.throws(()=>capture(memory(state)));
});

test('stale preview checks both storage keys, quota failure leaves the original intact',async()=>{
  const file=await fileOf(example());
  for(const key of [storageKey,legacyKey]) {
    const target=memory(), snap=capture(target);
    const plan=preview(snap,file,now);
    target.setItem(key,'changed');
    assert.throws(()=>commitTransfer(target,snap,plan,now),/已变化/);
    assert.equal(target.getItem(key),'changed');
  }
  const target=memory(), snap=capture(target);
  target.setItem=()=>{throw Error('quota');};
  assert.throws(()=>commitTransfer(target,snap,preview(snap,file,now),now),/原记录已保留/);
  assert.equal(target.getItem(storageKey),snap.current);
});

test('archiving a past week requires matching content and retains task and focus history',async()=>{
  const state=example();
  week(state, today);
  assert.deepEqual(pastWeeks(state,now),[earlier]);
  const storage=memory(state), snap=capture(storage);
  await assert.rejects(()=>makeFile(snap,now,[today]),/已经结束/);
  const file=await readFile(await makeFile(snap,now,[earlier]));
  assert.ok(!Object.hasOwn(file.data,'topThree'));
  assert.throws(()=>preview(snap,file,now),/重复/);
  const plan=preview(snap,file,now,true);
  assert.throws(()=>commitTransfer(storage,snap,plan,now-86400000),/变化/);
  const archived=commitTransfer(storage,snap,plan,now);
  assert.deepEqual(archived.state.topThree,state.topThree);
  assert.deepEqual(archived.state.histogram,state.histogram);
  assert.equal(archived.state.weeklyImprovement[earlier],undefined);
  const recovered=commitTransfer(storage,archived,preview(archived,file,now),now);
  assert.deepEqual(recovered.state,state);
  const stale=structuredClone(file);
  stale.data.weeklyDrafts[earlier].rows[0].title='新任务';
  assert.throws(()=>preview(recovered,stale,now,true),/不一致/);
});

test('a full workspace can free a slot, keep 52 weekly records and refuse over-capacity restore',async()=>{
  const state=freshState();
  for(let i=1;i<=52;i++)week(state,addDays(today,-7*i));
  const snap=capture(memory(state));
  const file=await readFile(await makeFile(snap,now,[earlier]));
  const plan=preview(snap,file,now,true);
  assert.equal(summarize(plan.next).weeks,51);
  week(plan.next,today);
  assert.throws(()=>preview(capture(memory(plan.next)),file,now),/52/);
});

test('a transfer cannot race a different tab holding a session lock', async()=>{
  let releaseLock=false;
  const locks={request:async(key,options,callback)=>{
    if(!callback)return options();
    if(options.mode==='shared') { releaseLock=true;await callback({});releaseLock=false;return; }
    return callback(releaseLock?null:{});
  }};
  let writes=0;
  const release=await reserveLocalSession(locks);
  await assert.rejects(()=>writeExclusive(locks,()=>writes++),/另一个页面/);
  assert.equal(writes,0);
  release();await Promise.resolve();
  await writeExclusive(locks,()=>writes++);
  assert.equal(writes,1);
  assert.throws(()=>writeExclusive(null,()=>writes++),/Web Locks/);
});

test('detail lists only existing dates changed or lost, with no task or note contents',async()=>{
  const before=example(), after=structuredClone(before);
  after.histogram[today].taskSessions[0].outcome='别的结果';
  delete after.plans[today];
  after.weeklyImprovement[earlier].goals=['私密目标'];
  const changes=changedDates(before,after);
  assert.deepEqual(changes,{days:[[today,['移除排期','变更专注和笔记']]],weeks:[[earlier,['变更周目标和复盘']]]});
  assert.deepEqual(changedDates(freshState(),before),{days:[],weeks:[]});
});

test('read-only file inspection works on an identical backup and distinguishes changed weeks',async()=>{
  const data=example(), storage=memory(data), original=storage.getItem(storageKey);
  const full=await fileOf(data);
  const same=inspectFile(capture(storage),full,now);
  assert.deepEqual(same.totals,summarize(data));
  assert.equal(same.weeks[0].status,'本机已有');
  assert.equal(same.free,51);
  full.data.weeklyImprovement[earlier].goals=['另一目标'];
  assert.equal(inspectFile(capture(storage),full,now).weeks[0].status,'本机版本不同');
  assert.equal(storage.getItem(storageKey),original);
});

test('recover only selected missing weeks from either file; protect local, future and stale records',async()=>{
  const source=example(), extra=addDays(earlier,-7);
  week(source,extra);
  const target=memory(example()), snap=capture(target);
  const full=await fileOf(source);
  const archive=await readFile(await makeFile(capture(memory(source)),now,[earlier,extra]));
  assert.equal(inspectFile(snap,archive,now).totals,null);
  for(const file of [full,archive]){
    for(const selection of [[],[extra,extra],[earlier],[today],[extra,earlier]])
      assert.throws(()=>previewWeeks(snap,file,now,selection),/请选择/);
    const plan=previewWeeks(snap,file,now,[extra]);
    assert.deepEqual(plan.next.histogram,snap.state.histogram);
    assert.deepEqual(plan.next.weeklyImprovement[earlier],snap.state.weeklyImprovement[earlier]);
    assert.deepEqual(plan.next.weeklyImprovement[extra],source.weeklyImprovement[extra]);
    assert.throws(()=>commitTransfer(target,snap,plan,now-15*86400000),/任务日/);
    assert.equal(target.getItem(storageKey),snap.current);
  }
  const plan=previewWeeks(snap,full,now,[extra]);
  commitTransfer(target,snap,plan,now);
  assert.equal(summarize(loadState(target).state).reviews,2);
  assert.throws(()=>commitTransfer(target,snap,plan,now),/变化/);
});
