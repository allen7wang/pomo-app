import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { freshState, storageKey } from '../web/storage.mjs';
import { dayKey, addDays, logicalDayKey } from '../web/model.mjs';
const work = await mkdtemp(join(tmpdir(),'pomo-rhythm-'));
let chrome, server, ws;
async function until(fn) {
  for (let n=0;n<100;n++) {
    try {const result=await fn(); if(result)return result;} catch {}
    await delay(100);
  }
  throw Error('Timed out waiting for browser or server');
}
const stop=async child => {
  if(!child || child.exitCode!==null || child.signalCode!==null)return;
  const done=once(child,'close');child.kill();await done;
};
try {
  const web=join(dirname(fileURLToPath(import.meta.url)),'../web');
  server=spawn('python3',['-u','-m','http.server','0','--bind','127.0.0.1','--directory',web],{stdio:['ignore','pipe','ignore']});
  let line='';server.stdout.on('data',b=>line+=b);
  const url=await until(()=>line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]);
  chrome=spawn(process.env.CHROME_BIN||'/usr/bin/google-chrome',['--headless','--no-first-run','--no-default-browser-check',
    '--no-proxy-server','--disable-background-networking','--disable-component-update',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    '--remote-debugging-port=0','--user-data-dir='+work,'--window-size=1280,900','about:blank'],{stdio:'ignore'});
  const port=await until(async()=>(await readFile(join(work,'DevToolsActivePort'),'utf8')).split('\n')[0]);
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);await once(ws,'open');
  const pending=new Map();let seq=0;
  ws.onmessage=({data})=>{const {id,error,result}=JSON.parse(data);const p=pending.get(id);if(!p)return;pending.delete(id);error?p.reject(Error(error.message)):p.resolve(result)};
  const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description||expression);return result.result.value;};
  const today=dayKey(Date.now()), fresh=freshState();fresh.settings.pomoDurationMins=1;
  for (const [ago,minutes] of [[0,30],[1,25],[3,15],[8,10]]) fresh.histogram[addDays(today,-ago)]={pomodoros:1,minutes};
  const plan=(id)=>({id,taskId:'task-'+id,title:'合成任务 '+id,range:'08:00–10:00',block:0,estimate:2});
  const old=addDays(today,-8), yesterday=addDays(today,-1);
  fresh.plans[yesterday]=[plan('recent')]; fresh.plans[old]=[plan('older')];
  fresh.histogram[today].taskSessions=[{id:'s1',taskId:'task-recent',planId:'recent',title:'合成任务',minutes:30,startedAt:Date.now()}];
  fresh.histogram[old].taskSessions=[{id:'s2',taskId:'task-older',planId:'older',title:'旧任务',minutes:10,startedAt:0}];
  const seed=JSON.stringify(fresh);
  await call('Page.enable');await call('Page.addScriptToEvaluateOnNewDocument',{source:`if (location.origin === ${JSON.stringify(url)} && !localStorage.getItem(${JSON.stringify(storageKey)})) localStorage.setItem(${JSON.stringify(storageKey)},${JSON.stringify(seed)})`});
  await call('Page.navigate',{url:url+'/#review'});
  await until(()=>evaluate("document.querySelector('#review-rhythm')?.innerText"));
  assert.match(await evaluate("document.querySelector('#review-rhythm').innerText"),/最长连续专注\s*2 天/);
  assert.equal(await evaluate("document.querySelectorAll('#review-rhythm tbody tr').length"),7);
  assert.match(await evaluate("document.querySelector('#review-plan-period').innerText"), /预计番茄/);
  assert.equal(await evaluate("document.querySelectorAll('#review-plan-period tbody tr').length"),1);
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#review-plan-period tbody td'),t=>t.innerText)"),['2','1','-1']);
  const before=await evaluate('localStorage.getItem('+JSON.stringify(storageKey)+')');
  await evaluate("document.querySelector('[data-action=range][data-range=\"30\"]').click()");
  assert.match(await evaluate("document.querySelector('#review-rhythm').innerText"),/截至区间末日连续专注 2 天/);
  assert.equal(await evaluate("document.querySelectorAll('#review-plan-period tbody tr').length"),2);
  await call('Emulation.setDeviceMetricsOverride' ,{width:390,height:844,deviceScaleFactor:1,mobile:false});
  assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
  assert.equal(await evaluate('localStorage.getItem('+JSON.stringify(storageKey)+')'),before);
  await evaluate("location.hash='#tasks'"); await until(()=>evaluate("!document.querySelector('#view-tasks').hidden"));
  await evaluate("document.querySelector('[data-action=weekly-workspace]').click()");
  const logical=logicalDayKey(fresh.settings,Date.now());
  await evaluate(`{const f=document.querySelector('#weekly-date');f.value=${JSON.stringify(logical)};f.dispatchEvent(new Event('change'));}`);
  await until(()=>evaluate("document.querySelector('#weekly-preview') && document.querySelector('[name=rows]')"));
  await evaluate("const f=document.querySelector('[name=rows]');f.value='1\\t1\\t1\\t12\\t超预算';f.dispatchEvent(new Event('input'));");
  assert.match(await evaluate("document.querySelector('#weekly-preview').innerText"),/超过预算/);
  await evaluate("const g=document.querySelector('[name=goals]');g.value='合成优先目标';g.dispatchEvent(new Event('input'));");
  const weeklyText=Array.from({length:7},(_,i)=>(i+1)+'\t1\t1\t2\t合成周任务'+(i+1)+'\t1').join('\n');
  await evaluate(`{const f=document.querySelector('[name=rows]');f.value=${JSON.stringify(weeklyText)};f.dispatchEvent(new Event('input'));}`);
  assert.doesNotMatch(await evaluate("document.querySelector('#weekly-preview').innerText"),/超过预算/);
  assert.equal(await evaluate('localStorage.getItem('+JSON.stringify(storageKey)+')'),before);
  await evaluate("document.querySelector('dialog form').requestSubmit()");
  await until(()=>evaluate("!document.querySelector('dialog').open"));
  let stored=JSON.parse(await evaluate('localStorage.getItem('+JSON.stringify(storageKey)+')'));
  assert.equal(stored.weeklyDrafts[logical].rows.length,7);assert.deepEqual(stored.topThree.history,{});
  await evaluate("document.querySelector('[data-action=weekly-workspace]').click()");
  await evaluate(`{const f=document.querySelector('#weekly-date');f.value=${JSON.stringify(logical)};f.dispatchEvent(new Event('change'));}`);
  await until(()=>evaluate("document.querySelector('#apply-week-day')"));
  await evaluate("document.querySelector('#apply-week-day').click()");
  await until(()=>evaluate("document.querySelector('dialog').innerText.includes('应用今日草案')"));
  await evaluate("document.querySelector('dialog form').requestSubmit()");
  await until(()=>evaluate("!document.querySelector('dialog').open"));
  stored=JSON.parse(await evaluate('localStorage.getItem('+JSON.stringify(storageKey)+')'));
  assert.equal(stored.weeklyDrafts[logical].days[logical].length,1);
  assert.equal(stored.plans[logical].find(p=>p.id===stored.weeklyDrafts[logical].days[logical][0].planId).estimate,2);
  assert.equal(Object.keys(stored.topThree.history).length,1);assert.match(await evaluate("document.querySelector('#task-board').innerText"),/合成周任务1/);
  assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
  const link=stored.weeklyDrafts[logical].days[logical][0];
  await evaluate("document.querySelector('[data-action=focus][data-id="+JSON.stringify(link.taskId)+"]').click()");
  await until(()=>evaluate("JSON.parse(localStorage.getItem("+JSON.stringify(storageKey)+")).timer.phase==='POMODORO'"));
  await delay(62500);
  await until(()=>evaluate("Object.values(JSON.parse(localStorage.getItem("+JSON.stringify(storageKey)+")).histogram).some(row=>row.taskSessions?.some(s=>s.planId==="+JSON.stringify(link.planId)+"&&s.minutes===1))"));
  await evaluate("location.hash='#tasks'");await until(()=>evaluate("!document.querySelector('#view-tasks').hidden"));
  await evaluate("document.querySelector('[data-action=weekly-workspace]').click()");
  await evaluate("{const f=document.querySelector('#weekly-date');f.value="+JSON.stringify(logical)+";f.dispatchEvent(new Event('change'));}");
  await until(()=>evaluate("document.querySelector('#review-week')"));
  await evaluate("document.querySelector('#review-week').click()");
  await until(()=>evaluate("document.querySelector('[name^=reason-]')"));
  assert.match(await evaluate("document.querySelector('dialog').innerText"),/1 个 \/ 1 分/);
  await evaluate("document.querySelectorAll('[name^=reason-]').forEach(f=>f.value='schedule-change');document.querySelector('dialog form').requestSubmit()");
  await until(()=>evaluate("!document.querySelector('dialog').open"));
  const snapshot=JSON.parse(await evaluate('localStorage.getItem('+JSON.stringify(storageKey)+')'));
  assert.equal(snapshot.weeklyImprovement[logical].reviews[0].rows[0].actual,1);
  await evaluate("document.querySelector('[data-action=weekly-workspace]').click()");
  await evaluate("{const f=document.querySelector('#weekly-date');f.value="+JSON.stringify(logical)+";f.dispatchEvent(new Event('change'));}");
  await until(()=>evaluate("document.querySelector('.history-review')"));
  await evaluate("document.querySelector('.history-review').click()");
  await until(()=>evaluate("document.querySelector('[name=row]')"));
  await evaluate("Array.from(document.querySelectorAll('[name=row]')).slice(1).forEach(f=>f.checked=false);document.querySelector('dialog form').requestSubmit()");
  await until(()=>evaluate("!document.querySelector('dialog').open"));
  const after=JSON.parse(await evaluate('localStorage.getItem('+JSON.stringify(storageKey)+')'));
  assert.deepEqual(after.weeklyDrafts[logical],snapshot.weeklyDrafts[logical]);
  assert.deepEqual(after.histogram,snapshot.histogram);
  assert.equal(after.weeklyDrafts[addDays(logical,7)].rows.length,1);
  assert.equal(after.weeklyImprovement[addDays(logical,7)].goals[0],'合成优先目标');
  await call('Page.reload');await until(()=>evaluate("document.querySelector('#task-board')"));
  assert.deepEqual(JSON.parse(await evaluate('localStorage.getItem('+JSON.stringify(storageKey)+')')).weeklyImprovement,after.weeklyImprovement);
  console.log('PASS: real one-minute focus, exact historical review, selected next-week draft, persistence');
  console.log('PASS: real weekly workspace saves seven days separately; blocks overcapacity preview; applies only today and binds exact plan; mobile');
  console.log('PASS: real review route, seeded synthetic history, seven weekday rows, range recalculation, period plan rows and variance, mobile layout, no mutation');
} finally {
  ws?.close();await stop(chrome);await stop(server);await rm(work,{recursive:true,force:true});
}
