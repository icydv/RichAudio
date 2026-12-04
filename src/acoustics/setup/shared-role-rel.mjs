import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {contained} from '../../../tools/Compose-InstalledStockBanks.mjs';
import {installedRoleControls} from '../vehicle/installed-role-controls.mjs';
import {matchesSharedRoleRel,sharedRoleRelArtifact,sharedUpdateArchive,sharedUpdateGame,sharedUpdateSounds} from '../vehicle/shared-role-rel-proof.mjs';
import {inConversionScratch,powershell} from './installed-converters.mjs';
import {repo} from './installed-recipe.mjs';
import {digest,hash,jsonBytes,plainBytes,requireSetup} from './setup-artifacts.mjs';

const run=promisify(execFile),reader='tools/Read-SharedInstalledRoleRel.ps1';
const roles=['player','npc'];
const parserInit='src/acoustics/startup/CodeWalkerInitialization01.psm1';
const archivePattern=/^update\/x64\/dlcpacks\/[a-z0-9_]+\/dlc\.rpf$/;
const memberPattern=/^(?:[a-z0-9_-][a-z0-9_.-]*\/)+vehicles\.meta$/;
const separate=/^(update\/x64\/dlcpacks\/[a-z0-9_]+\/dlc\.rpf)\/(x64\/audio\/[a-z0-9_.-]+\.rel)$/;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

function scopedControls(controls){
  const paths=controls.records.map(record=>separate.exec(record.SourceRel.toLowerCase()));
  if(paths.some(match=>!match)||new Set(paths.map(match=>match[1])).size!==1||
    !paths.slice(0,3).every(match=>match[2]===paths[0][2])||!paths.slice(3).every(match=>match[2]===paths[3][2])||
    !paths[0][2].endsWith('.dat151.rel')||!paths[3][2].endsWith('.dat54.rel'))return null;
  return {archive:paths[0][1],gameMember:paths[0][2],soundsMember:paths[3][2]};
}

function verifiedStock(current){
  return current?.verified&&current.supported&&digest(current.sha256)&&current.mount?.state==='predicted'&&
    current.mount.archiveSha256===current.sha256;
}

function sharedReader({gameRoot,codeWalkerRoot,build,parser,watch,selectionContext}){
  const files=[reader,parserInit].map(file=>[file,hash(plainBytes(contained(repo,file)))]);
  for(const [file] of files)watch.add(contained(repo,file));
  const captures=selectionContext?.captures??new Map();
  const parserPins=Object.fromEntries(Object.entries(parser).map(([name,pin])=>[name,pin.sha256]));
  async function capture(request,binding){
    const key='shared-role-rel:'+binding;
    if(!captures.has(key))captures.set(key,inConversionScratch({files},[gameRoot,codeWalkerRoot],async(scratch,workspace)=>{
      selectionContext?.checkActive?.();
      const file=path.join(scratch,'request.json');
      fs.writeFileSync(file,jsonBytes(request),{flag:'wx'});
      if(selectionContext)selectionContext.sharedRoleRelReaderRuns=(selectionContext.sharedRoleRelReaderRuns??0)+1;
      const {stdout}=await run(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(workspace,reader),
        '-GameRoot',gameRoot,'-CodeWalkerRoot',codeWalkerRoot,'-Request',file],
        {windowsHide:true,maxBuffer:request.mode==='shared-update'?2*1024*1024:128*1024,timeout:120000});
      selectionContext?.checkActive?.();
      const raw=JSON.parse(stdout.replace(/^\uFEFF/,''));
      requireSetup(raw.archive===request.archive&&raw.archiveSha256===request.archiveSha256&&raw.gameSha256===request.gameSha256&&
        Object.entries(parserPins).every(([name,pin])=>raw.parser?.[name]===pin),'Shared REL receipt differs from its verified inputs');
      return raw;
    }));
    return captures.get(key);
  }
  return {capture,binding:request=>hash(jsonBytes([request,files])),inputs:{gameSha256:build.sha256,parser:parserPins}};
}

function publishSharedProof(descriptor,evidence){
  const bytes=jsonBytes(evidence),sha256=hash(bytes);
  return {proof:{target:descriptor.target,sha256},artifact:{...descriptor,domain:'sound',operation:'installed',
    inputSha256:sha256,materialize:async()=>bytes}};
}

export function createSharedRoleRelPlanner({scopes,selectedArchive,selectionContext,...options}){
  if(scopes===undefined)return null;
  requireSetup(Array.isArray(scopes)&&scopes.length>0&&scopes.length<=32,'Bounded shared REL role scopes required');
  const models=new Map();
  for(const scope of scopes){
    requireSetup(scope&&Object.keys(scope).sort().join(',')==='modelHash,roles,vehicleArchive,vehicleMember'&&
      Number.isInteger(scope.modelHash)&&scope.modelHash>0&&scope.modelHash<=0xffffffff&&!models.has(scope.modelHash)&&
      Array.isArray(scope.roles)&&scope.roles.length>0&&scope.roles.length<=2&&new Set(scope.roles).size===scope.roles.length&&
      scope.roles.every(role=>roles.includes(role))&&archivePattern.test(scope.vehicleArchive)&&memberPattern.test(scope.vehicleMember),
      'Invalid shared REL role scope');
    models.set(scope.modelHash,scope);
  }
  const read=sharedReader({...options,selectionContext});

  return async function inspectSharedRole({group,vehicle}){
    const modelHash=parseInt(vehicle.ModelHash,16),model=vehicle.Model,role=group.role,scope=models.get(modelHash);
    if(!scope?.roles.includes(role))return null;
    try {
      const controls=installedRoleControls(vehicle,role),typed=scopedControls(controls);
      if(!typed||typed.archive===group.archive)return null;
      const [wave,rel,root]=await Promise.all([selectedArchive(group.archive),selectedArchive(typed.archive),selectedArchive(scope.vehicleArchive)]);
      if(![wave,rel,root].every(verifiedStock))return null;
      const request={...typed,archiveSha256:rel.sha256,vehicleArchive:scope.vehicleArchive,vehicleArchiveSha256:root.sha256,
        vehicleMember:scope.vehicleMember,model,modelHash,roles:roles.filter(r=>scope.roles.includes(r)),
        ...read.inputs};
      const binding=read.binding(request);
      const descriptor=sharedRoleRelArtifact(modelHash,role);
      const context={model,modelHash,role,archive:group.archive,archiveSha256:wave.sha256,entry:group.member,awcSha256:group.awcSha256};
      let evidence=selectionContext?.readEvidence?.(descriptor.id,descriptor.target);
      if(evidence?.binding!==binding||!matchesSharedRoleRel(evidence,context,controls)){
        const raw=await read.capture(request,binding);
        requireSetup(raw.schema===1&&raw.vehicleArchive===request.vehicleArchive&&raw.vehicleArchiveSha256===request.vehicleArchiveSha256&&
          raw.model===request.model&&raw.modelHash===request.modelHash&&raw.declaration?.member?.path===request.vehicleMember&&
          Array.isArray(raw.roles)&&same(raw.roles.map(r=>r.role),request.roles)&&Array.isArray(raw.records)&&raw.records.length===3,
          'Shared REL receipt differs from its scoped role');
        const roleResult=raw.roles.find(r=>r.role===role);
        evidence={schema:1,kind:'RichAudioSharedRoleRel',binding,model,modelHash,role,controlSha256:hash(jsonBytes(controls)),
          archive:{path:raw.archive,sha256:raw.archiveSha256},
          declaration:{...raw.declaration,archive:raw.vehicleArchive,archiveSha256:raw.vehicleArchiveSha256},
          awc:{archive:group.archive,archiveSha256:wave.sha256,entry:group.member,sha256:group.awcSha256},
          records:[...raw.records,roleResult.engine,roleResult.exhaust],links:roleResult.links};
      }
      if(!matchesSharedRoleRel(evidence,context,controls))return null;
      return publishSharedProof(descriptor,evidence);
    }catch(error){
      if(error.setupState==='Cancelled')throw error;
      return null;
    }
  };
}

const updateDeclarations=['common/data/levels/gta5/vehicles.meta','dlc_patch/spupgrade/common/data/levels/gta5/vehicles.meta'];
const updateHolds=new Set(['unverified-rel-member','ambiguous-vehicle-declaration','missing-vehicle-declaration',
  'unverified-vehicle-assignment','unverified-vehicle-declaration','missing-rel-record','ambiguous-rel-record','unverified-rel-record','unverified-rel-layout']);

function updateControls(controls){
  return controls.records.every((record,index)=>
    record.SourceRel.toLowerCase()===sharedUpdateArchive+'/'+(index<3?sharedUpdateGame:sharedUpdateSounds));
}

export function createSharedUpdateRelPlanner({scope,catalogue,selectedArchive,...options}){
  const required=[sharedUpdateGame,sharedUpdateSounds,updateDeclarations[0]];
  const memberNames=[...required,updateDeclarations[1]];
  requireSetup(scope&&Object.keys(scope).sort().join(',')==='members,models'&&
    required.every(name=>Object.hasOwn(scope.members??{},name))&&Object.entries(scope.members).every(([name,pin])=>
      memberNames.includes(name)&&digest(pin?.sha256)&&Number.isSafeInteger(pin.bytes)&&pin.bytes>0&&pin.bytes<=8*1024*1024)&&
    Array.isArray(scope.models)&&scope.models.length>0&&scope.models.length<=256,'Bounded shared Update REL scope required');
  const models=new Map(),vehicles=new Map(catalogue.Vehicles.map(vehicle=>[parseInt(vehicle.ModelHash,16),vehicle]));
  for(const item of scope.models){
    const vehicle=vehicles.get(item?.modelHash);
    requireSetup(item&&Object.keys(item).sort().join(',')==='modelHash,roles'&&vehicle&&!models.has(item.modelHash)&&
      Array.isArray(item.roles)&&item.roles.length>0&&item.roles.length<=2&&new Set(item.roles).size===item.roles.length&&
      item.roles.every(role=>roles.includes(role)&&updateControls(installedRoleControls(vehicle,role))),'Invalid shared Update REL role');
    models.set(item.modelHash,{model:vehicle.Model,modelHash:item.modelHash,roles:roles.filter(role=>item.roles.includes(role))});
  }
  const read=sharedReader(options);
  const hold=reason=>({reason});
  let pending;
  async function readUpdate(){
    const stock=await selectedArchive(sharedUpdateArchive);
    if(!verifiedStock(stock)||stock.mount.selectedLayer!=='stock')return null;
    const request={mode:'shared-update',archive:sharedUpdateArchive,archiveSha256:stock.sha256,
      members:scope.members,models:[...models.values()],...read.inputs};
    const binding=read.binding(request),raw=await read.capture(request,binding);
    requireSetup(raw.schema===2&&Array.isArray(raw.models)&&
      (raw.state==='unverified-rel-member'&&!raw.models.length||raw.state==='read'&&raw.models.length===request.models.length&&
        raw.models.every((result,index)=>result.modelHash===request.models[index].modelHash&&result.model===request.models[index].model&&
          (updateHolds.has(result.status)||result.status==='verified'&&Array.isArray(result.records)&&result.records.length===3&&
            Array.isArray(result.roles)&&same(result.roles.map(role=>role.role),request.models[index].roles)))),
      'Shared Update REL receipt differs from its scoped models');
    return {binding,raw,results:new Map(raw.models.map(model=>[model.modelHash,model]))};
  }
  return {
    models,
    async inspect({group,vehicle,control}){
      const model=vehicle.Model,modelHash=parseInt(vehicle.ModelHash,16),role=group.role;
      if(!models.get(modelHash)?.roles.includes(role))return null;
      try {
        const wave=await selectedArchive(group.archive);
        if(!verifiedStock(wave)||wave.mount.selectedLayer!=='stock')return hold('unverified-rel-wave-archive');
        const captured=await (pending??=readUpdate());
        if(!captured)return hold('unverified-rel-archive');
        const {binding,raw,results}=captured;
        if(raw.state!=='read')return hold(raw.state);
        const result=results.get(modelHash);
        if(result.status!=='verified')return hold(result.status);
        const route=result.roles.find(item=>item.role===role),suffix=role==='npc'?'NPC':'';
        if(route.status!=='verified')return hold(updateHolds.has(route.status)?route.status:'unverified-rel-record');
        const context={model,modelHash,role,archive:group.archive,archiveSha256:wave.sha256,entry:group.member,
          awcSha256:group.awcSha256,memberPins:scope.members};
        const evidence={schema:2,kind:'RichAudioSharedRoleRel',binding,model,modelHash,role,controlSha256:hash(jsonBytes(control)),
          archive:{path:raw.archive,sha256:raw.archiveSha256},
          declaration:{...result.declaration,archive:raw.archive,archiveSha256:raw.archiveSha256},
          awc:{archive:context.archive,archiveSha256:context.archiveSha256,entry:context.entry,sha256:context.awcSha256},
          records:[...result.records,route.engine,route.exhaust],links:route.links,
          selection:{basis:'model-name-fallback-inferred',engine:'Engine',granular:'EngineGranular',
            accel:'EngineAccel'+suffix,exhaust:'ExhaustAccel'+suffix}};
        if(!matchesSharedRoleRel(evidence,context,control))return hold('unverified-rel-catalogue-route');
        return publishSharedProof(sharedRoleRelArtifact(modelHash,role),evidence);
      }catch(error){
        options.selectionContext?.checkActive?.();
        if(error.setupState==='Cancelled')throw error;
        return hold('unverified-rel-archive');
      }
    }
  };
}
