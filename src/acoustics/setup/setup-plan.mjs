import fs from 'node:fs';
import path from 'node:path';
import {hash,digest,jsonBytes,readJson,plainBytes,plainPath,safeTarget,recipeDigest,requireSetup} from './setup-artifacts.mjs';

function chooseArtifact(artifact,profile) {
  const matching=(artifact.variants??[]).filter(v=>v.profile===profile);
  if(!matching.length)return artifact;
  requireSetup(matching.every(v=>matching.length===1 || Number.isSafeInteger(v.order)),'Ambiguous map or sound artifact order');
  matching.sort((a,b)=>a.order-b.order);
  requireSetup(matching.length===1 || matching.at(-1).order!==matching.at(-2).order,'Ambiguous map or sound artifact winner');
  return {...artifact,...matching.at(-1)};
}
function selectedSource(artifact,rows) {
  const selected=artifact.source?.selected??artifact.selected;
  if(!selected)return null;
  requireSetup(Number.isInteger(selected.modelHash)&&['player','npc'].includes(selected.role),'Invalid scoped audio request');
  const row=rows.find(r=>r.modelHash===selected.modelHash && r.role===selected.role);
  if(!row || row.classification==='unknown')return {held:true};
  if(artifact.operation==='role-binding')return {row,selected};
  requireSetup(Boolean(selected.slot)!==Boolean(selected.control),'Select one audio slot or control');
  const item=(selected.slot?row.audio?.slots:row.audio?.controls)?.find(s=>s.id===(selected.slot??selected.control));
  if(!item || item.unused || !item.path)return {held:true};
  return {row,selected,item};
}

export async function scanSetup({configFile,gameRoot,profile,store,selectionContext,bankExpansion}) {
  const started=performance.now();
  const base=path.dirname(plainPath(configFile)),raw=readJson(configFile);
  requireSetup(raw.schema===1,'Unsupported game setup configuration');
  const overrides=raw.profiles?.[profile]??{};
  requireSetup(profile==='Automatic' || ['Mods','Vanilla','Explicit'].includes(profile) || Object.hasOwn(raw.profiles??{},profile),'Unrecognized setup profile');
  const config={...raw,...overrides};
  requireSetup(!(config.installed&&config.effectiveAudio),'Two independent selections cannot bind one installed bank.');
  let installation=null,installed=null,effective=null,effectiveRoot=base,profileDocument=null;
  const watchFiles=new Set([plainPath(configFile)]);
  if(config.installed || config.installation) {
    const {locateSetupInstallation}=await import('./locate-installation.mjs');
    const locator=config.installation??{};
    installation=await locateSetupInstallation({...locator,gameRoot:gameRoot??config.gameRoot??config.installed?.gameRoot??locator.gameRoot});
    requireSetup(installation.state==='selected',installation.reason??'Supported game installation unavailable');
    gameRoot=plainPath(installation.gameRoot);
    watchFiles.add(path.join(gameRoot,'GTA5_Enhanced.exe'));
    const insideGame=path.relative(gameRoot,store);
    requireSetup(insideGame.startsWith('..'+path.sep) || path.isAbsolute(insideGame),'Setup storage must be outside the installation');
  } else if(config.gameRoot) {
    const configured=plainPath(path.resolve(base,config.gameRoot));
    requireSetup(!gameRoot || path.relative(plainPath(gameRoot),configured)==='','Effective installation profile mismatch');
    gameRoot=configured;
  }
  if(config.installed) {
    const {planInstalledPreparation}=await import('./installed-preparation.mjs');
    installed=await planInstalledPreparation({config,gameRoot,profile,base,store,selectionContext,bankExpansion});
    for(const file of [...installed.watchFiles??[],...installed.watchDirectories??[]])watchFiles.add(path.resolve(file));
  }
  if(config.effectiveAudio) {
    const {loadEffectiveAudioProfile}=await import('../vehicle/effective-audio-selection.mjs');
    const descriptor=config.effectiveAudio;
    effectiveRoot=plainPath(path.resolve(base,descriptor.root??'.'));
    profileDocument=typeof descriptor.profile==='string'?readJson(path.resolve(base,descriptor.profile)):descriptor.profile;
    if(typeof descriptor.profile==='string')watchFiles.add(path.resolve(base,descriptor.profile));
    if(profileDocument?.archiveMount){
      const physical=plainPath(path.join(effectiveRoot,profileDocument.archiveMount.gameRoot));
      requireSetup(!gameRoot || path.relative(plainPath(gameRoot),physical)==='',
        'Archive selection belongs to a different physical game installation.');
      gameRoot=physical;
    }
    effective=await loadEffectiveAudioProfile({root:effectiveRoot,profile:profileDocument});
    for(const file of effective.watchFiles??[])watchFiles.add(path.resolve(file));
  }
  const rows=effective?.rows??installed?.rows??[],runtime=config.runtime??installed?.runtime??null;
  const placements=config.worldPlacements===undefined?null:
    (await import('./setup-map-placements.mjs')).planSetupMapPlacements(config.worldPlacements,{base,watchFiles});
  const artifacts=[...(installed?.artifacts??[]),...(placements?.artifacts??[]),...(config.artifacts??[])];
  requireSetup(artifacts.length>0 && artifacts.length<=100000,'No supported setup artifacts configured');
  const jobs=new Map(),targets=new Set(),held=[],recipes=new Map(),content=new Map();
  let inputBytes=(installed?.inputBytes??0)+(placements?.inputBytes??0);
  const artifactIds=new Set();
  for(const entry of artifacts) {
    const artifact=chooseArtifact(entry,profile);
    requireSetup(typeof artifact.id==='string' && artifact.id.length>0 && artifact.id.length<=1024 && !artifactIds.has(artifact.id),'Duplicate or invalid setup artifact ID');
    artifactIds.add(artifact.id);
    const target=safeTarget(artifact.target),domain=artifact.domain,operation=artifact.operation??'copy';
    requireSetup(['map','sound'].includes(domain) && !targets.has(target.toLowerCase()),'Invalid domain or duplicate setup payload target');
    targets.add(target.toLowerCase());
    const choice=selectedSource(artifact,rows);
    if(choice?.held){held.push(artifact.id);continue;}
    if(!recipes.has(operation))recipes.set(operation,recipeDigest(operation));
    let source=null,inputSha256,stream,expectedPayloadBytes=null;
    if(operation==='installed') {
      requireSetup((typeof artifact.materialize==='function'||artifact.installedBank&&installed?.prepareBanks) &&
        digest(artifact.inputSha256),'Expected verified installed converter input');
      inputSha256=artifact.inputSha256;
      if(artifact.source)source=artifact.source;
    } else if(operation==='role-binding') {
      requireSetup(choice?.row,'Missing selected role binding');
      const bytes=jsonBytes(choice.row);
      inputSha256=hash(bytes);
      expectedPayloadBytes=bytes.length;
    } else {
      const pin=choice?.item??artifact.source;
      requireSetup(typeof pin?.path==='string','Setup artifact requires a selected input');
      const file=plainPath(path.resolve(choice?effectiveRoot:base,pin.path));
      watchFiles.add(file);
      if(!content.has(file)) {
        const bytes=plainBytes(file);
        inputBytes+=bytes.length;content.set(file,{sha256:hash(bytes),bytes:bytes.length});
      }
      const measured=content.get(file);
      inputSha256=measured.sha256;
      if(operation==='copy')expectedPayloadBytes=measured.bytes;
      requireSetup(pin.sha256===undefined || String(pin.sha256).toLowerCase()===inputSha256,'Selected input digest differs: '+artifact.id);
      source={path:file,sha256:inputSha256};
      if(choice?.selected.slot && pin.rate && pin.frames)stream={rate:pin.rate,frames:pin.frames};
      if(operation==='pcm-wav'&&Number.isSafeInteger(stream?.frames*4)&&stream.frames>0)
        expectedPayloadBytes=stream.frames*4;
    }
    const job={id:artifact.id,domain,target,operation,inputSha256,recipe:recipes.get(operation),
      dependencies:artifact.dependencies??[],source,selected:choice?.selected??null,
      stream,row:choice?.row,materialize:artifact.materialize,expectedPayloadBytes,
      installedBank:artifact.installedBank,partNames:artifact.partNames};
    requireSetup(Array.isArray(job.dependencies)&&job.dependencies.every(id=>typeof id==='string'),'Invalid setup dependencies');
    jobs.set(job.id,job);
  }
  const ordered=[],active=new Set(),omitted=new Set(held);
  function visit(job) {
    if(job.key || omitted.has(job.id))return;
    requireSetup(!active.has(job.id),'Circular setup artifact dependencies');
    active.add(job.id);
    for(const id of job.dependencies) {
      if(omitted.has(id)){omitted.add(job.id);break;}
      requireSetup(jobs.has(id),'Unknown setup dependency '+id);visit(jobs.get(id));
      if(omitted.has(id)){omitted.add(job.id);break;}
    }
    active.delete(job.id);
    if(omitted.has(job.id))return;
    job.key=hash(jsonBytes([job.domain,job.operation,job.recipe,job.inputSha256,job.stream??null,job.dependencies.map(id=>jobs.get(id).key)]));
    ordered.push(job);
  }
  for(const job of jobs.values())visit(job);
  const identities=ordered.map(j=>({id:j.id,domain:j.domain,operation:j.operation,target:j.target,key:j.key,source:j.source,selected:j.selected,dependencies:j.dependencies}));
  const identity={schema:2,profile,gameRoot:gameRoot?path.resolve(gameRoot):null,installed:installed?.identity??null,
    selection:profileDocument,selectionFingerprint:effective?.fingerprint??effective?.profileFingerprint??null,rows,runtime,artifacts:identities,
    held:[...omitted].sort(),unsupported:installed?.unsupported??[],
    ...(placements?{worldPlacements:placements.publication}:{})};
  return {fingerprint:hash(jsonBytes(identity)),jobs:ordered,identities,rows,runtime,identity,
    prepareBanks:installed?.prepareBanks,watchFiles:[...watchFiles].sort(),inputBytes,scanMs:performance.now()-started};
}
