import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { writeFile, readdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { validateState } from '../web/identity-state.mjs';
import { dayKey, addDays, weekdayName } from '../web/model.mjs';
import { schemaVersion, storageKey } from '../web/storage.mjs';
import { historicalApps, createHistory } from './upgrade-fixtures.mjs';
import { parseWeeklyRows, saveWeekGoals, recordWeekReview, previewWeekReview } from '../web/weekly-workspace.mjs';

const work = await mkdtemp(join(tmpdir(),'pomo-rhythm-'));
let chrome, server, ws;
const hub=process.env.POMO_WORKBENCH;
const shotDir=process.env.POMO_SHOTS;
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
  const web=process.env.POMO_WEB || join(dirname(fileURLToPath(import.meta.url)),'../web');
  const base='/habitica-pomodoro-web/';
  const historical = process.argv.includes('--upgrades') ? await historicalApps(work) : [];
  const types={'.mjs':'text/javascript','.js':'text/javascript','.json':'application/json','.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.mp3':'audio/mpeg','.wav':'audio/wav','.ogg':'audio/ogg'};
  // The account fixture has no token or external service. It can only simulate a rejected save.
  const audioRequests=[];
  let accountFixture=null;
  server=createServer(async(req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    if(accountFixture && path.startsWith('/api/')) {
      const failed = req.method === 'PUT';
      const body = path === '/api/account' ? {email:'demo@example.invalid',issuer:'local',subject:'sample'} :
        failed ? {error:'Synthetic write failure'} : {context:'local-test',revision:1,state:accountFixture};
      res.writeHead(failed ? 409 : 200, {'Content-Type':types['.json']});
      return res.end(JSON.stringify(body));
    }
    if(path==='/auth/status'){res.writeHead(200,{'Content-Type':types['.json']});return res.end('{}');}
    if(path==='/'){res.writeHead(302,{Location:'/project-web-hub/'});return res.end();}
    if (path.includes('/qishi-meditation-web/') || path.endsWith('.mp3')) audioRequests.push(path);
    const previous = historical.find(release => path.startsWith(release.path));
    const app = path.startsWith(base), root = previous?.root ?? (app ? web : hub);
    if(!root||(!app&&!previous&&!path.startsWith('/project-web-hub/'))){res.writeHead(404);return res.end();}
    const prefix = previous?.path ?? (app ? base : '/project-web-hub/');
    const name=decodeURIComponent(path.slice(prefix.length))||'index.html';
    const file=resolve(root,name),mime=types[extname(file)];
    try {
      if(!file.startsWith(resolve(root)+sep)||!mime)throw Error();
      let contents=await readFile(file);
      if(accountFixture && app && name==='index.html')contents=contents.toString().replace('<head>',
        '<head><meta name="identity-app" content="pomo"><meta name="identity-context" content="local-test">');
      res.writeHead(200,{'Content-Type':mime,'Cache-Control':'no-store'});res.end(contents);
    } catch {res.writeHead(404);res.end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  chrome=spawn(process.env.CHROME_BIN||'/usr/bin/google-chrome',['--headless','--no-first-run','--no-default-browser-check',
    '--no-proxy-server','--disable-sync','--disable-extensions','--disable-gpu','--disable-background-networking','--disable-component-update',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    '--remote-debugging-port=0','--user-data-dir='+work,'--window-size=1280,900','about:blank'],{stdio:'ignore'});
  const port=await until(async()=>(await readFile(join(work,'DevToolsActivePort'),'utf8')).split('\n')[0]);
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);await once(ws,'open');
  const exceptions=[];const pending=new Map();let seq=0;
  ws.onmessage=({data})=>{const {id,error,result,method,params}=JSON.parse(data);
    if(method==='Runtime.exceptionThrown') exceptions.push(params.exceptionDetails.exception?.description);
    if(method==='Network.requestWillBeSent'&&params.request.url.startsWith('http')&&!params.request.url.startsWith(url+'/'))exceptions.push(params.request.url);
    const p=pending.get(id);if(!p)return;pending.delete(id);error?p.reject(Error(error.message)):p.resolve(result)};
  const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{const result=await call('Runtime.evaluate',{expression,userGesture:true,awaitPromise:true,returnByValue:true});if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description||expression);return result.result.value;};
  await call('Runtime.enable');await call('Network.enable');await call('Page.enable');
  await call('Network.setBlockedURLs',{urls:['https://*']});
  const screen=(width,height)=>call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<500});
  const wait=expr=>until(()=>evaluate(expr)).catch(async()=>{
    await shot('error');
    throw Error('Timeout: '+expr+' '+JSON.stringify(exceptions)+' '+await evaluate('document.body.innerText.slice(-550)'));
  });
  const click=async selector=>{
    const el='document.querySelector('+JSON.stringify(selector)+')';
    await wait(el+'?.getClientRects().length && !'+el+'.disabled');
    const {x,y}=await evaluate('(()=>{const e='+el+';e.scrollIntoView({block:"center",behavior:"instant"});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()');
    for(const type of ['mousePressed','mouseReleased'])await call('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
    await delay(90);
  };
  const fill=async(selector,value)=>evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.value=${JSON.stringify(value)};for(const t of ['input','change'])el.dispatchEvent(new Event(t,{bubbles:true}));})()`);
  const shot=async name=>{
    if(!shotDir)return;
    await delay(180);
    const png=await call('Page.captureScreenshot');
    await writeFile(join(shotDir,name+'.png'),Buffer.from(png.data,'base64'));
  };
  const enter=async()=>{
    await call('Page.navigate',{url:url+(hub?'/project-web-hub/':base)});
    if(hub)await click('a[href="/habitica-pomodoro-web/"]');
    await wait('document.querySelector("#timer-primary")?.innerText.trim() && location.pathname==="'+base+'"');
    await delay(200);
  };
  await call('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:work});
  await screen(1366,860);await enter();
  console.log((await call('Browser.getVersion')).product,hub?'Workbench → 番时':'Direct',await evaluate('document.title'));
  const submit='dialog [type=submit]', close='dialog .panel-heading [data-action=close]';
  const closed=()=>wait('!document.querySelector("dialog").open');
  const get=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const read=selector=>evaluate(get(selector)+'.innerText');
  const saved=()=>evaluate('JSON.parse(localStorage.getItem('+JSON.stringify(storageKey)+'))');
  const escapeKey=async()=>{
    for(const type of ['keyDown','keyUp'])await call('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await delay(100);
  };
  const fits=async label=>{
    const sizes=await evaluate('[innerWidth,document.documentElement.scrollWidth,...Array.from(document.querySelectorAll("dialog[open]"),d=>d.scrollWidth-d.clientWidth)]');
    assert.ok(sizes[1]<=sizes[0] && !sizes[2],label+': '+sizes);
  };
  await shot('home');await fits('desktop');
  const localAudio=JSON.parse(await readFile(join(web,'qishi_presets.json'),'utf8')).localOnly;
  if(localAudio)assert.deepEqual(await readdir(join(web,'audio')),['Soft Noise.wav']);
  for(const width of [800,600,320,390]){
    await screen(width,844);await fits('focus');
    if(width===390)await shot('phone');
  }
  const scene=()=>evaluate('document.body.dataset.focusScene');
  const chooseScene=async name=>click('.scene-picker input[value='+name+']');
  await click('[data-action=scene]');await chooseScene('lake');await fits('scene preview');
  assert.equal(await scene(),'lake');await shot('scenes');
  await escapeKey();await closed();assert.equal(await scene(),'forest');
  await click('[data-action=scene]');await chooseScene('night');await click(submit);await closed();
  await enter();assert.equal(await scene(),'night');assert.equal(await saved(),null);
  await screen(320,690);await fits('night 320');await shot('night-small');
  await click('[data-action=scene]');await chooseScene('forest');await fits('scene picker 320');
  await evaluate('Storage.prototype.setItem=()=>{throw new DOMException("Quota","QuotaExceededError")}');
  await click(submit);assert.match(await read('.scene-picker .form-error'),/场景未保存/);
  await click('.scene-picker [data-dismiss-scene]');await closed();assert.equal(await scene(),'night');
  await screen(390,844);await enter();await shot('night');
  console.log('PASS preview lake, Escape, save night, quota failure, cancel, reload, no task changes');
  await click('[data-action=settings]');
  await click('[data-section=sound]');
  await fits('sound');await shot('sound');
  if(localAudio){
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#settings-sound select")].map(s=>s.options.length)'),[2,2,2]);
    await click('[data-sound=ambient]');
    assert.match(await read('.dialog-message'),/轻柔底噪/);
  }
  assert.equal(await evaluate(get('#settings-sound a')+'.getAttribute("href")'),'./credits.html');
  await click('[data-section=timer]');
  await fill('[name=pomoDurationMins]',0);
  await click('[data-section=privacy]');await click(submit);
  assert.equal(await evaluate(get('#settings-timer')+'.hidden'),false);
  await fill('[name=pomoDurationMins]',25);await click(close);await closed();
  assert.equal(await saved(),null);
  await click('[data-view=habitica]');await fits('optional connection');await shot('habitica');
  await click('#habitica-body [data-section=habitica]');
  await wait('!document.querySelector("#settings-habitica").hidden');await fits('connection settings');
  await click(close);await click('[data-view=focus]');
  assert.equal(await saved(),null);
  console.log('PASS responsive home, settings navigation, validation and cancel');
  await click('[data-view=tasks]');await shot('tasks');
  await click('[data-action=weekly-workspace]');
  await click('#week-add');await fill('[data-col=title]','本机交付检查');
  await fill('[data-col=estimate]',12);
  assert.match(await read('#weekly-preview'),/超过预算/);
  await fill('[data-col=estimate]',2);await fill('[name=goals]','完成发布验收');
  await fill('[data-col=priority]',1);await shot('week');await fits('week');
  await screen(320,690);await fits('small week');
  await screen(1366,860);await shot('week-wide');
  await click(close);assert.equal(await evaluate(get('dialog')+'.open'),true);
  await escapeKey();assert.equal(await evaluate(get('dialog')+'.open'),true);
  await click(submit);await closed();
  const draft=await saved();
  assert.equal(Object.values(draft.weeklyDrafts)[0].rows[0].priority,1);
  assert.deepEqual(draft.topThree.history,{});
  await click('[data-action=weekly-workspace]');
  await fill('[data-col=title]','不应覆盖保存记录');
  for(const selector of ['#weekly-date','#week-jump','#apply-week-day','#copy-week','#review-week']) {
    assert.equal(await evaluate(get(selector)+'.disabled'),true,selector);
  }
  await click('#discard-week');await closed();assert.deepEqual(await saved(),draft);
  await click('.due-week [data-action=weekly-workspace]');await click('#apply-week-day');
  await wait('document.querySelector("#dialog-title").innerText==="应用今日草案"');
  assert.match(await read('dialog'),/本机交付检查/);
  await click(submit);await closed();
  assert.match(await read('#task-board'),/本机交付检查/);
  const applied=await saved();
  assert.equal(Object.values(applied.plans)[0][0].estimate,2);
  console.log('PASS visual weekly planning, over-budget warning, dirty navigation guard, apply today');
  await click('#task-board [data-action=focus]');await wait('location.hash==="#focus"');
  const running=await saved();
  await click('#open-data');assert.match(await read('dialog'),/请先结束/);await click(close);
  await click('[data-action=scene]');await chooseScene('lake');await click(submit);await closed();
  assert.deepEqual(await saved(),running);
  await shot('lake');
  console.log('PASS scene change during linked focus, no interruption, data operations blocked');
  await click('#immerse');await shot('immersed');
  await click('#timer-primary');
  assert.equal((await saved()).timer.running,false);
  assert.match(await evaluate('document.title'),/已暂停/);
  await escapeKey();
  assert.equal(await evaluate('document.body.classList.contains("immersed")'),false);
  await click('[data-view=review]');await wait('!document.querySelector("#return-focus").hidden');
  await shot('review');
  await click('[data-action=range][data-range="90"]');await shot('quarter');
  assert.equal(await evaluate('document.querySelectorAll(".day-grid button").length'),90);
  await screen(320,700);await fits('90-day review');
  await click('.day-grid button:last-child');
  await wait('document.activeElement.id==="review-day"');
  await delay(550);await fits('selected date');
  await screen(390,844);await click('[data-action=range][data-range="30"]');
  assert.equal(await evaluate('document.querySelectorAll(".day-grid button").length'),30);
  await shot('month');await fits('30-day review');await click('#return-focus');
  await screen(1366,860);
  await click('#timer-primary');assert.equal((await saved()).timer.running,true);
  await click('#immerse');await click('#immerse');
  await click('#timer-primary');await click('#timer-abandon');
  await click(submit);await closed();
  assert.equal((await saved()).timer.phase,'IDLE');
  console.log('PASS linked focus, pause, Escape, cross-view clock, resume, end');
  await screen(390,844);await click('[data-view=tasks]');
  await fits('applied');await shot('applied');
  await click('#task-board [data-action=edit]');
  await fill('dialog [name=title]', '待保存的旧表单');
  const newer = await saved();
  Object.values(newer.topThree.history)[0].taskGroups[0][0].title='并发保存的新标题';
  await evaluate('localStorage.setItem('+JSON.stringify(storageKey)+','+JSON.stringify(JSON.stringify(newer))+')');
  await click(submit);await wait('!document.querySelector(".form-error").hidden');
  assert.match(await read('.form-error'),/更改或移除/);
  assert.equal(await evaluate(get('dialog [name=title]')+'.value'),'待保存的旧表单');
  assert.deepEqual(await saved(),newer);
  await click(close);
  console.log('PASS stale task form cannot overwrite a newer local snapshot');
  await click('#task-actions [data-action=add]');await fill('dialog [name=title]','模拟空间不足');
  const before=await saved();
  await evaluate('Storage.prototype.setItem=()=>{throw new DOMException("Quota", "QuotaExceededError")}');
  await click(submit);
  await wait('!document.querySelector(".form-error").hidden');
  assert.equal(await evaluate(get('dialog [name=title]')+'.value'),'模拟空间不足');
  assert.match(await read('.form-error'),/未能保存/);
  assert.deepEqual(await saved(),before);
  assert.doesNotMatch(await read('#task-board'),/模拟空间不足/);
  await shot('quota');await click(close);
  await enter();assert.deepEqual(await saved(),before);
  console.log('PASS storage failure keeps the input, rolls back and survives reload');
  // Exercise all intensity bands and verify focus minutes against a known 90-day series.
  const sample=structuredClone(applied);
  const today=dayKey(Date.now());
  const series=Array.from({length:90},(_,i)=>[15,80,45,0,125,20,55,0,35,100,0,150,70][i%13]);
  for(const [i,minutes] of series.entries()){
    const key=addDays(today,-i);
    if(minutes)sample.histogram[key]={pomodoros:Math.ceil(minutes/25),minutes,weekday:weekdayName(new Date(key+'T12:00:00'))};
  }
  await evaluate('localStorage.setItem('+JSON.stringify(storageKey)+','+JSON.stringify(JSON.stringify(sample))+')');
  await screen(1366,860);await enter();await shot('sample');
  await click('[data-view=review]');await click('[data-range="90"][data-action=range]');
  assert.equal(await evaluate('new Set([...document.querySelectorAll(".day-grid button")].map(b=>b.dataset.level)).size'),5);
  assert.equal(await evaluate('[...document.querySelectorAll(".day-grid button")].filter(b=>b.dataset.level==="4").length'),series.filter(n=>n>=120).length);
  await shot('quarter-sample');
  await screen(390,844);await click('[data-range="30"][data-action=range]');await fits('sample month');
  await evaluate('window.scrollTo(0,0)');await shot('month-sample');
  await click('.day-grid button:last-child');await wait('document.activeElement.id==="review-day"');
  assert.match(await read('#review-day'),/15 分钟/);
  console.log('PASS 90 synthetic days, five heatmap bands and selected date details');
  // Create an old week with a review and a note in the synthetic workspace.
  const previous=addDays(today,-24);
  const synthetic=structuredClone(sample);
  const rows=parseWeeklyRows(synthetic,previous,'1\t1\t1\t1\t核对图表\t1');
  saveWeekGoals(synthetic,previous,['交付报告'],rows);
  recordWeekReview(synthetic,previous,today,previewWeekReview(synthetic,previous,today),
    {[rows[0].id]:{reason:'schedule-change',note:'调整时段'}});
  const planned=Object.values(synthetic.plans)[0][0];
  synthetic.histogram[today].taskSessions=[{id:'s1',taskId:planned.taskId,planId:planned.id,title:planned.title,
    startedAt:Date.now(),minutes:15,outcome:'完成演示',nextStep:'补说明'}];
  const writeData=data=>evaluate('localStorage.setItem('+JSON.stringify(storageKey)+','+JSON.stringify(JSON.stringify(data))+')');
  const attachFile=async name=>{
    const {root}=await call('DOM.getDocument');
    const {nodeId}=await call('DOM.querySelector',{nodeId:root.nodeId,selector:'#transfer-file'});
    await call('DOM.setFileInputFiles',{nodeId,files:[join(work,name)]});
    await delay(180);
  };
  const downloaded=prefix=>until(async()=>(await readdir(work)).find(n=>n.startsWith(prefix)&&n.endsWith('.json')));
  const confirmData=async()=>{
    await wait('document.querySelector("#transfer-confirm")?.disabled');
    await click('#transfer-agree');await click('#transfer-confirm');
    await wait('document.querySelector("#transfer-status")?.textContent.includes("已完成")');
  };
  const checkTab='[data-transfer-tab=weeks]';
  validateState(synthetic);
  await writeData(synthetic);await enter();await screen(1366,860);
  await click('#open-data');await fits('data manager');await shot('data');
  await click('#download-workspace');const backup=await downloaded('番时工作区-');
  const raw=await readFile(join(work,backup),'utf8');
  assert.match(raw,/完成演示/);
  assert.equal(JSON.parse(raw).kind,'workspace');
  await click(close);await click('[data-view=tasks]');await click('#task-actions [data-action=weekly-workspace]');
  await click('#manage-weeks');await wait('document.querySelector(".archive-list input")');
  assert.equal(await evaluate('document.querySelectorAll(".archive-list input").length'),1);
  await click('.archive-list input');await shot('archive');
  await click('#download-weeks');const weeks=await downloaded('番时周归档-');
  assert.deepEqual(await saved(),synthetic);
  await attachFile(backup);assert.match(await read('#transfer-status'),/只能核对周归档/);
  assert.deepEqual(await saved(),synthetic);
  await attachFile(weeks);await wait('document.querySelector("#transfer-confirm")');
  await shot('archive-check');await confirmData();
  const archived=await saved();
  assert.equal(Object.hasOwn(archived.weeklyDrafts,previous),false);
  assert.deepEqual(archived.plans,synthetic.plans);assert.deepEqual(archived.histogram,synthetic.histogram);
  await click('#transfer-undo');await confirmData();assert.deepEqual(await saved(),synthetic);
  await click(checkTab);await attachFile(weeks);await confirmData();
  await attachFile(weeks);await confirmData();assert.deepEqual(await saved(),synthetic);
  await attachFile(weeks);assert.match(await read('#transfer-status'),/无法重复导入/);
  await click(close);
  console.log('PASS file-verified archive, current week preserved, undo, selective restore and duplicate guard');
  const local=structuredClone(applied);
  Object.values(local.topThree.history)[0].taskGroups[0][0].title='本机保留的版本';
  await writeData(local);await enter();await screen(390,844);await click('#open-data');await fits('mobile data');
  await writeFile(join(work,'broken.json'),raw.replace('完成演示','损坏样本'));
  await attachFile('broken.json');assert.match(await read('#transfer-status'),/校验失败/);
  assert.equal(await evaluate('Boolean(document.querySelector("#transfer-confirm"))'),false);
  await attachFile(backup);await fits('restore');await shot('restore');
  assert.match(await read('.transfer-impact'),/1 天的记录/);
  await click('#transfer-details summary');
  assert.match(await read('#transfer-details'), /变更任务/);
  assert.doesNotMatch(await read('#transfer-details'), /本机保留的版本/);
  await click('#backup-before-restore');
  const extra=await until(async()=>(await readdir(work)).find(n=>n.startsWith('番时工作区-')&&n.endsWith('.json')&&n!==backup));
  assert.match(await readFile(join(work,extra),'utf8'),/本机保留的版本/);
  await click('#transfer-cancel');assert.deepEqual(await saved(),local);
  await attachFile(backup);await click('#transfer-agree');
  const stale=structuredClone(local);stale.settings.sound=!stale.settings.sound;
  await writeData(stale);await click('#transfer-confirm');
  assert.match(await read('#transfer-status'),/已变化/);
  assert.deepEqual(await saved(),stale);
  await click(close);await enter();await click('#open-data');await attachFile(backup);
  await confirmData();assert.deepEqual(await saved(),synthetic);await click(close);
  await enter();assert.deepEqual(await saved(),synthetic);assert.equal(await scene(),'lake');
  await click('[data-view=review]');await click('#review-day [data-action=sessions]');
  assert.match(await read('#review-day'),/完成演示/);
  assert.match(await read('#review-day'),/下一步 · 补说明/);await shot('restored-note');
  await screen(320,690);await click('#open-data');await fits('compact data');await click(close);
  console.log('PASS actual JSON download, invalid file, quick backup, cancellation, stale snapshot, restore over existing, note after reload');
  await evaluate('localStorage.clear()');await enter();await click('#open-data');
  await attachFile(backup);await fits('empty restore');
  await confirmData();await click(close);await enter();
  assert.deepEqual(await saved(),synthetic);assert.equal(await scene(),'forest');
  console.log('PASS empty workspace restore and device-local scene isolation');
  const inspect='[data-transfer-tab=inspect]';
  await click('#open-data');await click(inspect);await attachFile(backup);
  await wait('document.querySelector("#preview-weeks")?.disabled');
  assert.match(await read('#week-options'), /本机已有/);
  assert.deepEqual(await saved(),synthetic);
  await attachFile('broken.json');assert.match(await read('#transfer-status'),/校验失败/);
  assert.equal(await evaluate('Boolean(document.querySelector("#preview-weeks"))'),false);
  await click(close);await evaluate('localStorage.clear()');await enter();
  await click('#open-data');await click(inspect);await attachFile(backup);await fits('inspect backup');
  await click('#week-options input:not(:disabled)');await click('#preview-weeks');
  assert.equal(await saved(),null);await confirmData();
  const extracted=await saved();
  assert.deepEqual(Object.keys(extracted.weeklyDrafts),[previous]);
  assert.deepEqual(extracted.weeklyImprovement[previous],synthetic.weeklyImprovement[previous]);
  assert.deepEqual(extracted.topThree.history,{});assert.deepEqual(extracted.histogram,{});
  await click('#transfer-undo');await confirmData();assert.deepEqual((await saved()).weeklyDrafts,{});
  await click(close);
  console.log('PASS changed dates, read-only file validation, selective historical week restore and undo');
  // Exercise a real old save, a first edit, a downloaded backup, then an attempted
  // downgrade write. Only this run's disposable Chrome profile shares the origin.
  for (const previous of historical) {
    const openPrevious = async () => {
      await call('Page.navigate', {url: url + previous.path});
      await wait(`location.pathname === "${previous.path}" && document.querySelector("[data-version]")?.textContent === "v${previous.version}"`);
    };
    const raw = () => evaluate('localStorage.getItem(' + JSON.stringify(storageKey) + ')');
    await evaluate('localStorage.clear()');
    await openPrevious();
    const old = await evaluate('(' + createHistory.toString() + ')()');
    assert.equal(old.version, previous.schema);
    const session = Object.values(old.histogram)[0].taskSessions[0];
    if (previous.schema >= 3) assert.equal(session.planId, Object.values(old.plans)[0][0].id);
    assert.equal(session.minutes, 1);
    if (previous.schema === 4) assert.equal(session.nextStep, '核对引文');
    const original = await raw();
    assert.deepEqual(JSON.parse(original), old);
    await enter();
    assert.equal(await raw(), original, 'opening must not rewrite the old record');
    await click('[data-action=settings]');await fill('[name=pomoDurationMins]', 2);
    await click(submit);await closed();
    // The only permitted differences are the single user edit and the new fields.
    const expected = {homeView: null, plans: {}, ...old, version: schemaVersion, weeklyDrafts: {}, weeklyImprovement: {},
      settings: {...old.settings, pomoDurationMins: 2}};
    assert.deepEqual(await saved(), expected, 'first write after upgrade');
    const priorFiles = new Set(await readdir(work));
    await click('#open-data');await click('#download-workspace');
    const file = await until(async() => (await readdir(work)).find(name =>
      name.startsWith('番时工作区-') && name.endsWith('.json') && !priorFiles.has(name)));
    await click(close);
    await evaluate('localStorage.clear()');await enter();await click('#open-data');
    await attachFile(file);await confirmData();await click(close);await enter();
    assert.deepEqual(await saved(), expected, 'restore from downloaded file after reload');
    const restored = await raw();
    await openPrevious();
    await wait('document.querySelector("#storage-error")?.textContent.includes("更新版本")');
    assert.equal(await evaluate('import("./storage.mjs").then(m => m.loadState(localStorage).writable)'), false);
    await click('[data-view=tasks]');await click('#task-actions [data-action=add]');
    await fill('dialog [name=title]', '旧页面尝试写入');await click(submit);await closed();
    assert.equal(await raw(), restored, 'old page must leave the newer record byte-identical');
    await enter();assert.deepEqual(await saved(), expected);
    console.log(`PASS ${previous.version} (format ${old.version}) → ${schemaVersion}, original bytes, edit, download, restore and read-only old page`);
  }
  await call('Page.navigate',{url:url+base+'credits.html'});
  await wait('document.querySelector("#track-light-rain")');
  await fits('credits');
  assert.match(await evaluate(get('#track-light-rain')+'.textContent'),/Mijesty/);
  await click('a[href="./"]');await wait('document.querySelector("#timer-primary")?.innerText');
  await evaluate('localStorage.clear()');
  accountFixture=applied;
  await screen(1366,860);
  await enter();
  assert.ok(await evaluate('document.querySelector("#open-data").hidden'));
  await click('#identity-release');await wait('!document.querySelector("#identity-acquire").hidden');
  await click('[data-view=tasks]');await click('[data-action=calendar-export]');await click(submit);await closed();
  const ics=await until(async()=>(await readdir(work)).find(n=>n.endsWith('.ics')));
  assert.match(await readFile(join(work,ics),'utf8'),/本机交付检查/);
  await click('#identity-acquire');await wait('!document.querySelector("#identity-release").hidden');
  await click('#task-actions [data-action=add]');await fill('dialog [name=title]','未确认备份演练');
  await click(submit);await wait('!document.querySelector(".form-error").hidden');
  await click(close);await click('#identity-export');
  const file=await until(async()=>(await readdir(work)).find(n=>n.startsWith('pomo-account-backup-')&&n.endsWith('.json')));
  assert.match(await readFile(join(work,file),'utf8'),/未确认备份演练/);
  assert.equal(await evaluate(get('#identity-acquire')+'.disabled'),true);
  await click('#identity-export');
  await click('#identity-export + button');assert.equal(await evaluate(get('#identity-acquire')+'.disabled'),false);
  assert.equal(await saved(),null);
  console.log('PASS audio credits and return, synthetic account read-only .ics, failed save, backup and explicit confirmation');
  if(localAudio)assert.deepEqual(audioRequests,[]);
  assert.deepEqual(exceptions,[]);
} finally {
  ws?.close();
  await stop(chrome);
  server?.close();
  await rm(work,{recursive:true,force:true,maxRetries:3});
}
