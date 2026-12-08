import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openIdentitySession } from './identity-session.mjs';
import { initialState } from './identity-state.mjs';

const context='context-one';
const response = (value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const envelope=(revision=0,state=initialState())=>({context,revision,state});

test('a lost acknowledgement retries only the same mutation, before reporting a successful write',async()=>{
  let attempts=[];let committed=null;
  const fetcher=async(path,options)=>{
    if(path==='/api/account')return response({email:'one@example.test',issuer:'https://auth.example.test',subject:'one'});
    if(path==='/api/edit-lease')return response(envelope());
    if(path==='/api/state'&&options.method==='PUT'){
      const body=JSON.parse(options.body);attempts.push(body);
      if(!committed){committed={...envelope(1,body.state),mutation:body.mutation};throw Error('lost response');}
      return response(committed);
    }
    throw Error('unexpected request');
  };
  const session=await openIdentitySession({context,fetcher});
  await session.acquire();const result=await session.save(0,initialState());
  assert.equal(result.revision,1);assert.equal(attempts.length,2);assert.deepEqual(attempts[0],attempts[1]);
});

test('remote Habitica requests are blocked after another tab takes ownership',async()=>{
  let denied=false,external=0;
  const fetcher=async(path,options)=>{
    if(path==='/api/account')return response({email:'one@example.test',issuer:'https://auth.example.test',subject:'one'});
    if(path==='/api/edit-lease')return denied?response({error:'editing elsewhere'},423):response(envelope());
    if(String(path).startsWith('https://habitica.com/')){external++;return response({success:true});}
    throw Error('unexpected request');
  };
  const session=await openIdentitySession({context,fetcher});await session.acquire();
  await session.guardedFetch(new URL('https://habitica.com/api/v3/user'),{method:'GET'});assert.equal(external,1);
  denied=true;await assert.rejects(()=>session.guardedFetch(new URL('https://habitica.com/api/v3/user'),{method:'GET'}));
  assert.equal(external,1);assert.equal(session.writable,false);
});
