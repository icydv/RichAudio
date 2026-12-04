import path from 'node:path';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {digest,hash,jsonBytes,plainBytes,plainPath,requireSetup} from './setup-artifacts.mjs';
import {describeInstalledStockGraph} from '../vehicle/installed-stock-registry.mjs';
import {installedRoleControls} from '../vehicle/installed-role-controls.mjs';

export const repo=path.resolve(import.meta.dirname,'../../..');
const shared=['src/acoustics/setup/installed-preparation.mjs','src/acoustics/setup/installed-converters.mjs',
  'src/acoustics/setup/installed-recipe.mjs','src/acoustics/startup/CodeWalkerInitialization01.psm1'];
const roots={
  sound:['tools/Run-InstalledStockDecodeWaves.mjs','tools/Decode-StockVehicleAudio.ps1',
    'tools/StockNpcGraphDecode.psm1','tools/StockPcmDecode.cs'],
  map:['tools/Export-InstalledCollision.ps1','src/acoustics/world/convert-collision.mjs',
    'src/acoustics/world/CodeWalkerCollisionAdapter.cs','src/acoustics/startup/CatalogLifecycle.psm1']
};

const roles=['player','npc'];
const channels=['engine-accel','exhaust-accel','engine-decel','exhaust-decel','engine-idle','exhaust-idle'];
export const installedPreparationCap=64*1024*1024;
export const installedWaveGroups=8;

export function deriveInstalledBankQueue(catalogue,stockArchives={},options={}) {
  const {preferredModels=[],excludeRoles=[]}=options;
  requireSetup(Array.isArray(catalogue.Vehicles)&&catalogue.Vehicles.length<=20000&&
    Array.isArray(preferredModels)&&preferredModels.length<=64&&preferredModels.every(name=>typeof name==='string')&&
    Array.isArray(excludeRoles)&&excludeRoles.length<=40000&&excludeRoles.every(r=>
      roles.includes(r?.role)&&Number.isInteger(r.modelHash)&&r.modelHash>0&&r.modelHash<=0xffffffff),
    'Invalid installed catalogue queue scope');
  const priorities=new Map(preferredModels.map((name,i)=>[name.toLowerCase(),i]));
  const exclusions=new Set(excludeRoles.map(r=>r.role+':'+r.modelHash));
  const candidates=new Map(),seen=new Set(),held=[];
  let references=0;
  for(const vehicle of catalogue.Vehicles){
    requireSetup(/^(?:0x)?[a-f0-9]{8}$/i.test(vehicle.ModelHash)&&/^[a-z0-9_]+$/i.test(vehicle.Model),
      'Invalid pinned catalogue model');
    const modelHash=parseInt(vehicle.ModelHash,16),name=vehicle.Model;
    requireSetup(modelHash>0&&!seen.has(modelHash),'Duplicate or invalid pinned catalogue model');
    seen.add(modelHash);
    for(const role of roles){
      if(!vehicle.Sounds?.[role==='player'?'EngineAccel':'EngineAccelNPC'])continue;
      references++;
      const alias={name,modelHash},selected=!exclusions.has(role+':'+modelHash);
      const graph=describeInstalledStockGraph(vehicle,role);
      if(!selected)held.push({...alias,role,reason:'configured-role-exclusion'});
      if(!graph){
        if(selected)held.push({...alias,role,reason:'unsupported-or-unverified-granular-graph'});
        continue;
      }
      const signature=hash(Buffer.from(graph.signature)),key=role+':'+signature;
      let group=candidates.get(key);
      if(!group){
        const {archive,entry:member,awcSha256}=graph;
        const unusedChannels=role==='npc'?[2,3]:[];
        const indices=channels.map((_,index)=>index).filter(index=>!unusedChannels.includes(index));
        const streams=JSON.parse(graph.signature).map(([stream,sha,source,entry,frames,sampleRate,codec],i)=>({
          index:indices[i],role:channels[indices[i]],stream,awcSha256:sha,archive:source,entry,frames,sampleRate,codec
        }));
        group={key,role,signature,standard:true,representative:alias,aliases:[],additionalControlArchiveRoles:[],archive,member,awcSha256,streams,
          unusedChannels,recipe:role==='npc'?'four-channel-npc':'six-channel-player',
          pcmBytes:streams.reduce((n,stream)=>n+4*stream.frames,0)};
        candidates.set(key,group);
      }
      if(!selected)continue;
      let reason,controls;
      if(graph.archive.includes('.rpf/'))reason='nested-archive-input-unverified';
      else if(!digest(stockArchives[graph.archive]))reason='stock-archive-pin-unavailable';
      else if(group.pcmBytes*3>installedPreparationCap)reason='minimum-preparation-exceeds-cap';
      else{
        try{controls=installedRoleControls(vehicle,role);}catch{reason='incomplete-installed-role-controls';}
      }
      if(reason)held.push({...alias,role,group:key,reason});
      else{
        group.aliases.push(alias);
        if(controls.records.some(r=>!r.SourceRel.toLowerCase().startsWith(graph.archive+'/')))
          group.additionalControlArchiveRoles.push(modelHash);
      }
    }
  }
  const priority=group=>Math.min(...group.aliases.map(a=>priorities.get(a.name.toLowerCase())??Infinity));
  const sort=(a,b)=>(priority(a)-priority(b)||b.aliases.length-a.aliases.length||a.pcmBytes-b.pcmBytes||a.key.localeCompare(b.key,'en'));
  const roleQueues=roles.map(role=>[...candidates.values()].filter(g=>g.role===role&&g.aliases.length).sort(sort));
  const groups=[];
  for(let index=0;index<Math.max(...roleQueues.map(q=>q.length));index++){
    for(const queue of roleQueues)if(queue[index])groups.push(queue[index]);
  }
  return {references,groups,held};
}

export function selectInstalledBankWindow(groups,limit) {
  requireSetup(Number.isInteger(limit)&&limit>=2&&limit<=4096,'Invalid installed bank limit');
  return {selected:groups.slice(0,limit),remaining:groups.slice(limit)};
}

export async function streamPin(file) {
  const resolved=plainPath(file),stat=fs.statSync(resolved);
  requireSetup(stat.isFile(),'Expected a regular installed file');
  const digest=createHash('sha256');
  let bytes=0;
  for await (const part of fs.createReadStream(resolved)) {digest.update(part);bytes+=part.length;}
  requireSetup(bytes===stat.size,'Installed input changed while hashing');
  return {bytes,sha256:digest.digest('hex')};
}

export function converterRecipe(domain) {
  const files=new Map();
  function visit(name) {
    const rel=path.posix.normalize(name);
    requireSetup(!rel.startsWith('../') && !path.isAbsolute(rel),'Converter import escapes package');
    if(files.has(rel))return;
    const bytes=plainBytes(path.join(repo,rel));
    files.set(rel,hash(bytes));
    if(!rel.endsWith('.mjs'))return;
    for(const m of bytes.toString('utf8').matchAll(/(?:from\s*|import\s*\(|new URL\s*\()(['"])(\.{1,2}\/[^'"]+\.mjs)\1/g)) {
      visit(path.posix.join(path.posix.dirname(rel),m[2]));
    }
  }
  // Bind orchestration without making a sound recipe depend on the map
  // converter or vice versa. Only the actual converter roots need replication.
  for (const name of roots[domain])visit(name);
  if(domain==='sound'){
    visit('tools/Compose-InstalledStockBanks.mjs');
    const planner='src/acoustics/setup/installed-banks.mjs';
    files.set(planner,hash(plainBytes(path.join(repo,planner))));
  }
  for(const name of shared)files.set(name,hash(plainBytes(path.join(repo,name))));
  const entries=[...files.entries()].sort(([a],[b])=>a.localeCompare(b,'en'));
  return {files:entries,sha256:hash(jsonBytes(entries))};
}
