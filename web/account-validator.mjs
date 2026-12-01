import { readFileSync } from 'node:fs';
import { initialState, validateState, importOriginal } from './identity-state.mjs';
try {
  const action=process.argv[2];
  if(action==='initial'){process.stdout.write(JSON.stringify(initialState()));}
  else if(action==='validate'||action==='import'){
    const raw=readFileSync(0);
    if(raw.length>5*1024*1024)throw new Error('too much data');
    const state=JSON.parse(raw.toString('utf8'));
    process.stdout.write(JSON.stringify(action==='validate'?validateState(state):importOriginal(state)));
  }else throw new Error('unsupported command');
}catch{process.exitCode=1;process.stderr.write('番时数据校验失败。\n');}
