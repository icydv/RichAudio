import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {atomicWriteJson01} from '../world/atomic-publication01.mjs';
import {mkdir,plainPath,readJson,requireSetup,jsonBytes,digest,cleanTemporary} from './setup-artifacts.mjs';

const entryName=n=>String(n).padStart(12,'0')+'.json';
export function latest(store) {
  const directory=path.join(store,'transactions');
  if(!fs.existsSync(directory))return {seq:0,id:null,current:null,state:'NeedsBuild'};
  const entries=fs.readdirSync(directory).filter(f=>/^[0-9]{12}\.json$/.test(f)).sort();
  if(!entries.length)return {seq:0,id:null,current:null,state:'NeedsBuild'};
  const event=readJson(path.join(directory,entries.at(-1)));
  requireSetup(Number.isSafeInteger(event.seq) && entryName(event.seq)===entries.at(-1) && event.seq===entries.length &&
    ['Building','Cancelled','Ready','Failed'].includes(event.state) && (!event.current ||
    digest(event.current.generationId) && digest(event.current.receiptSha256)), 'Invalid setup journal');
  return event;
}

// Publish a complete record with an exclusive hard link. A competing process
// wins exactly one sequence number. No worker holds a lock across an await.
export function transition(store,expected,value,beforeCommit) {
  const directory=mkdir(path.join(store,'transactions')),next={...value,seq:expected.seq+1};
  const temporary=path.join(directory,'writing-'+randomUUID());
  fs.writeFileSync(temporary,jsonBytes(next),{flag:'wx'});
  try {
    beforeCommit?.();
    fs.linkSync(temporary,path.join(directory,entryName(next.seq)));
    return next;
  } catch(e){if(e.code==='EEXIST')return null;throw e;}
  finally{fs.unlinkSync(temporary);}
}
export function begin(store,id,profile,prepare=()=>undefined) {
  for(;;) {
    const before=latest(store);
    const intent=transition(store,before,{id,state:'Building',profile,pid:process.pid,workspace:randomUUID(),
      current:before.current,preparation:prepare(before)});
    if(intent)return intent;
  }
}
export function preparationRequest(before,{action,scope,queue}) {
  if(action==='resume'&&before.state!=='Ready'&&before.preparation?.scope===scope)return before.preparation;
  let expansion=queue?.expansion??0;
  if(action==='resume'&&before.state==='Ready'&&queue?.remaining.length)
    expansion+=Math.min(queue.initialGroups,queue.remaining.length);
  return {scope,expansion,rebuild:action==='rebuild'?randomUUID():null};
}

function setupScratch(intent) {
  requireSetup(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(intent.workspace),'Invalid setup scratch ownership');
  return path.join(plainPath(os.tmpdir()),'rich-audio-'+intent.workspace);
}
export function openSetupScratch(intent) {
  const target=setupScratch(intent);
  fs.mkdirSync(target);
  return plainPath(target);
}
export function cleanSetupScratch(intent) {
  const target=setupScratch(intent);
  if(!fs.existsSync(target))return true;
  try{fs.rmSync(plainPath(target),{recursive:true});return true;}
  catch(error){if(['EBUSY','EPERM','EACCES','ENOTEMPTY'].includes(error.code))return false;throw error;}
}
export function cancel(store,id) {
  for(;;) {
    const before=latest(store);
    if(before.state!=='Building'||id&&before.id!==id)return {cancelled:false,event:before};
    const event=transition(store,before,{...before,state:'Cancelled'});
    if(event)return {cancelled:true,event};
  }
}
export function active(intent,store) {
  // The menu can receive Cancel before Node has published its first pulse.
  // The per-request hint remains until the controller joins this worker.
  if(fs.existsSync(path.join(store,'menu-stop-'+intent.id+'.request')))cancel(store,intent.id);
  const current=latest(store);
  if(current.seq!==intent.seq) {
    const error=Error(current.id===intent.id&&current.state==='Cancelled'?'Setup cancelled':'Superseded by a newer setup request');
    error.setupState='Cancelled';throw error;
  }
}
export function processAlive(pid) {
  if(!Number.isInteger(pid) || pid<=0)return false;
  try{process.kill(pid,0);return true;}catch(e){return e.code==='EPERM';}
}
export function reapInterruptedStaging(store) {
  const staging=path.join(store,'staging');
  if(!fs.existsSync(staging))return;
  for(const row of fs.readdirSync(staging,{withFileTypes:true})) {
    const match=/^work-([1-9][0-9]*)-([a-f0-9-]{36})$/.exec(row.name);
    if(!row.isDirectory()||!match)continue;
    const owner=readJson(path.join(store,'transactions',entryName(Number(match[1]))));
    if(owner.state==='Building' && owner.workspace===match[2] && !processAlive(owner.pid) && cleanSetupScratch(owner))
      cleanTemporary(path.join(staging,row.name),staging);
  }
}
export function publishPointer(store) {
  // This small index is for discovery. Acquisition always checks the immutable
  // journal as well as the pointer, so a delayed index writer has no authority.
  for(;;) {
    const event=latest(store);
    if(event.current)atomicWriteJson01(path.join(store,'current.json'),event.current);
    if(latest(store).seq===event.seq)return;
  }
}
