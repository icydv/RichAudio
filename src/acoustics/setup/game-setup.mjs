import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {atomicWriteJson01} from '../world/atomic-publication01.mjs';
import {hash,jsonBytes,readJson,mkdir,plainBytes,plainPath,cleanTemporary,hasPreparedRecipe,prepareArtifact,requireSetup,safeTarget,setupReads} from './setup-artifacts.mjs';
import {installedWaveGroups} from './installed-recipe.mjs';
import {scanSetup} from './setup-plan.mjs';
import {latest,begin,active,cancel,transition,publishPointer,processAlive,reapInterruptedStaging,
  preparationRequest,openSetupScratch,cleanSetupScratch} from './setup-journal.mjs';
import {bindArtifact,writeGeneration,openGeneration,openPublished} from './setup-generation.mjs';
import {snapshotFreshness,watchedFileIdentities,matchesFreshness,publishFreshness,verifyFreshness} from './setup-freshness.mjs';

const writeActions=new Set(['setup','build','refresh','switch','rebuild','resume']);
const inside=(root,file)=>{const relative=path.relative(root,file);return !path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);};
const artifactBytes=artifact=>artifact.files.reduce((sum,file)=>sum+file.bytes,0);

function sourceView(rows,policy,artifacts=[],capabilities=[],bankQueue) {
  const prepared=new Map();
  const bankParts=new Set(artifacts.filter(a=>a.installedBank).map(a=>a.installedBank.role+':'+a.installedBank.sourceModelHash));
  const preparedBankRoles=new Set();
  for(const group of bankQueue?.selected??[]){
    if(bankParts.has(group.role+':'+group.representative.modelHash))
      for(const alias of group.aliases)preparedBankRoles.add(group.role+':'+alias.modelHash);
  }
  const availability=new Map(capabilities.map(item=>[item.modelHash+':'+item.role,item]));
  for(const artifact of artifacts) {
    const s=artifact.selected;
    if(!s)continue;
    const id=s.modelHash+':'+s.role,group=prepared.get(id)??new Set();
    group.add(s.slot??s.control??artifact.operation);prepared.set(id,group);
  }
  return rows.map(row=>{
    const controls=row.audio?.controls??[],slots=(row.audio?.slots??[]).filter(s=>!s.unused);
    const parts=[...controls,...slots];
    const ready=prepared.get(row.modelHash+':'+row.role);
    const capability=availability.get(row.modelHash+':'+row.role);
    const bound=Boolean(preparedBankRoles.has(row.role+':'+row.modelHash)||capability?.available || parts.length && parts.every(part=>ready?.has(part.id)));
    const withheld=row.classification==='custom'&&policy==='stock-only';
    const eligible=Boolean(!withheld&&capability?.available);
    return {model:row.model,modelHash:row.modelHash,role:row.role,classification:row.classification,
      basis:row.basis,selectedLayer:row.selectedLayer,eligible,prepared:bound,
      eligibilityReason:eligible?'Supported prepared bank':withheld?'Custom sounds held by policy':
        capability?.reason??'No matching playable bank index',
      components:parts.map(({id,path})=>({id,path})),liveMountObserved:false};
  });
}

function newMetrics(){
  const charges=()=>({rebuilt:0,reused:0,rebuiltBytes:0,reusedBytes:0});
  return {...charges(),removed:0,scanMs:0,inputBytesHashed:0,preparationMs:0,verifyMs:0,
    sound:charges(),map:charges(),installedBanks:{waves:0,decoded:0,reused:0,rawPcmBytes:0,decodeWaveMs:0}};
}
function charge(metrics,domain,reused,bytes){
  const group=reused?'reused':'rebuilt';
  for(const counter of [metrics,metrics[domain]]){counter[group]++;counter[group+'Bytes']+=bytes;}
}
function checkedLocation(store,pin,indexOnly=false) {
  if(!pin)return null;
  const file=path.join(store,'current.json');
  // A crash between the atomic journal commit and its discovery index leaves
  // a complete immutable generation. Recover an interrupted index update.
  if(!fs.existsSync(file))publishPointer(store);
  let actual;
  try {actual=readJson(file);}
  catch(error){error.setupState='Corrupt';throw error;}
  if(actual.generationId!==pin.generationId || actual.receiptSha256!==pin.receiptSha256 || actual.directory!==pin.directory || actual.freshness!==pin.freshness){
    // The previous published index may still be visible after its worker dies.
    const known=fs.readdirSync(path.join(store,'transactions')).filter(name=>/^[0-9]{12}\.json$/.test(name))
      .some(name=>{const event=readJson(path.join(store,'transactions',name));return event.state==='Ready' &&
        actual.generationId===event.current?.generationId && actual.directory===event.current?.directory &&
        actual.receiptSha256===event.current?.receiptSha256 && actual.freshness===event.current?.freshness;});
    if(!known){const error=Error('Current setup index differs from its journal');error.setupState='Corrupt';throw error;}
    publishPointer(store);
  }
  return openPublished(store,pin,{indexOnly});
}

async function execute(options) {
  const {action='check',profile='Automatic',policy='follow-game',onProgress,gameRoot}=options;
  const runId=options.runId??randomUUID(),metrics=newMetrics(),started=performance.now();
  let store,configFile,stage,intent,scratchParent,hadGeneration=false,plan=null;
  let knownRemaining=0,unknownRemaining=null,bankExpansion=0;
  const selectionContext={captures:new Map(),readerRuns:0,checkActive(){if(intent)active(intent,store);},readEvidence(id,target){
    if(action==='rebuild')return null;
    const pin=latest(store).current;
    if(!pin)return null;
    const publication=openPublished(store,pin,{indexOnly:true});
    const evidence=publication.receipt.artifacts.find(artifact=>artifact.id===id&&artifact.target===target);
    if(!evidence)return null;
    const bytes=plainBytes(path.join(publication.payloadRoot,safeTarget(target)));
    requireSetup(bytes.length===evidence.bytes&&hash(bytes)===evidence.sha256,'Published selected archive evidence changed');
    return JSON.parse(bytes);
  },readPublication(){
    const data=this.readEvidence('selected-audio-archive','sources/selection/archive.json');
    if(!data)return null;
    requireSetup(data.schema===1&&data.kind==='RichAudioSelectedInstalledArchive','Invalid selected archive evidence');
    return data.capture;
  }};
  function result(state,reason,extra={}){
    const artifacts=extra.receipt?.artifacts,io=setupReads.getStore();
    const bankQueue=extra.receipt?.installation?.bankQueue;
    return {state,phase:state,reason,runId,policy,profile,hadGeneration,
      preparedSoundObjects:artifacts?.filter(a=>a.domain==='sound').length??null,
      preparedMapObjects:artifacts?.filter(a=>a.domain==='map').length??null,
      preparedPayloadBytes:artifacts?.reduce((sum,a)=>sum+artifactBytes(a),0)??null,
      reusedPayloadBytes:artifacts&&intent?metrics.reusedBytes:null,
      fileSelectionObserved:Boolean(plan),
      liveMountObserved:false,nativeTakeoverAuthorized:false,
      ...(bankQueue?{remainingBankGroups:bankQueue.remaining.length}:{}),
      sourceRows:sourceView(extra.receipt?.rows??plan?.rows??[],policy,artifacts,extra.receipt?.capabilities,bankQueue),...extra,
      metrics:{...metrics,...(plan?.identity.installed?.selectedArchiveAudio?{selectedArchiveReaderRuns:selectionContext.readerRuns}:{}),
        ...((plan?.identity.installed?.sharedRoleRel||plan?.identity.installed?.sharedUpdateRel)?{sharedRoleRelReaderRuns:selectionContext.sharedRoleRelReaderRuns??0}:{}),
        setupFilesRead:io.files,setupFileBytesRead:io.bytes,
        elapsedMs:performance.now()-started,processPeakRssBytes:process.resourceUsage().maxRSS*1024}};
  }
  async function progress(phase,completed=0,total=0) {
    if(intent)active(intent,store);
    const confirmedPayloadBytes=metrics.rebuiltBytes+metrics.reusedBytes;
    const pulse={runId,phase,completed,total,confirmedPayloadBytes,reusedPayloadBytes:metrics.reusedBytes,
      requiredPayloadBytes:knownRemaining||confirmedPayloadBytes||unknownRemaining===0?knownRemaining+confirmedPayloadBytes:null,
      payloadSizeExact:unknownRemaining===0};
    if(intent)atomicWriteJson01(path.join(store,'status.json'),pulse);
    if(onProgress)await onProgress(pulse);
    if(intent)active(intent,store);
  }
  async function scan(){
    try {
      const value=await scanSetup({configFile,gameRoot,profile,store,selectionContext,bankExpansion});
      metrics.scanMs+=value.scanMs;metrics.inputBytesHashed+=value.inputBytes;
      return value;
    } catch(error){error.setupState??='Unsupported';throw error;}
  }
  try {
    requireSetup(typeof options.store==='string' && options.store.length>0,'Setup store required');
    requireSetup(/^[0-9A-Za-z-]{1,96}$/.test(runId),'Invalid setup run identity');
    requireSetup(['follow-game','stock-only'].includes(policy),'Unsupported sound policy');
    store=path.resolve(options.store);
    requireSetup(store!==path.parse(store).root,'Dedicated setup store required');
    if(gameRoot)requireSetup(!inside(path.resolve(gameRoot),store)&&!inside(store,path.resolve(gameRoot)),'Setup store must be outside the game installation');
    requireSetup(writeActions.has(action)||['verify','check','cancel','acquire-index'].includes(action),'Unsupported setup action');
    if(action!=='cancel') {
      configFile=plainPath(options.configFile);
      requireSetup(!inside(store,configFile),'Setup configuration must be outside the writable store');
    }
    if(writeActions.has(action)){
      // Discovery may supply the installation even when the CLI has no
      // --game-root. Check the resolved root before the first store write.
      if(!gameRoot) {
        plan=await scan();
        const located=plan.identity.gameRoot;
        if(located)requireSetup(!inside(located,store)&&!inside(store,located),'Setup store must be outside the selected installation');
      }
      mkdir(store);
    }
    if(action==='cancel') {
      const item=cancel(store,options.runId);
      hadGeneration=Boolean(item.event.current);
      return result(item.cancelled || item.event.state==='Cancelled'?'Cancelled':item.event.state,
        item.cancelled?'Cancelled before publication.':'No matching active request.');
    }
    const before=latest(store);
    hadGeneration=Boolean(before.current);
    if(!writeActions.has(action)){
      if(before.state==='Building')return result(processAlive(before.pid)?'Building':'Paused','A preparation request is active or was interrupted.');
      if(before.state==='Cancelled' && action==='check')return result('Cancelled','Resume the interrupted preparation.');
      const indexOnly=action!=='verify',current=checkedLocation(store,before.current,indexOnly);
      if(indexOnly) {
        if(!current)return result('NeedsBuild','Prepare the selected sounds and acoustic map.');
        const record=current.receipt;
        if(record.schema<2)return result('NeedsBuild','Refresh to bind this setup to its physical installation.');
        if(record.profile!==profile || gameRoot && (!record.gameRoot || path.relative(path.resolve(gameRoot),record.gameRoot)!==''))
          return result('NeedsBuild','The requested installation or profile differs from the prepared setup.');
        if(action==='acquire-index' && !verifyFreshness(store,before.current.freshness,configFile).matches)
          return result('NeedsBuild','A selected installation input changed. Refresh game setup.');
        if(latest(store).seq!==before.seq)return result('NeedsBuild','Preparation changed during acquisition.');
        return result('Ready','Last prepared generation. Refresh to check for changes.',{...current,
          verification:action==='check'?'last-publication':'bound-index-and-input-metadata'});
      }
      bankExpansion=current?.receipt.installation?.bankQueue?.expansion??0;
      plan=await scan();
      if(latest(store).seq!==before.seq)return result('NeedsBuild','Preparation changed during verification.');
      if(!current)return result('NeedsBuild','Prepare the selected sounds and acoustic map.');
      if(current.receipt.fingerprint!==plan.fingerprint)return result('NeedsBuild','The selected installation, profile, or inputs have changed.');
      return result('Ready','Selected files and prepared payload verified.',current);
    }

    const scope=hash(jsonBytes([profile,gameRoot?path.resolve(gameRoot):null,configFile,hash(plainBytes(configFile))]));
    intent=begin(store,runId,profile,before=>{
      let queue;
      if(before.current)try{queue=openPublished(store,before.current,{indexOnly:true}).receipt.installation?.bankQueue;}
      catch(error){if(action!=='rebuild'&&!before.preparation?.rebuild)throw error;}
      return preparationRequest(before,{action,scope,queue});
    });
    hadGeneration=Boolean(intent.current);
    await progress('Scanning');
    reapInterruptedStaging(store);
    const rebuild=intent.preparation.rebuild,previous=rebuild?null:checkedLocation(store,intent.current);
    bankExpansion=intent.preparation.expansion;
    if(bankExpansion)plan=null;
    plan??=await scan();
    const initialStamps=snapshotFreshness(plan.watchFiles);
    const mapResources=plan.identity.worldPlacements?metrics.map.resources=[]:null;
    function chargeArtifact(artifact,reused,bytes){
      charge(metrics,artifact.domain,reused,bytes);
      if(mapResources&&artifact.domain==='map')mapResources.push({id:artifact.id,status:reused?'reused':'rebuilt'});
      if(!artifact.installedBank)return;
      if(reused)metrics.installedBanks.reused++;
      for(const file of artifact.files)if(file.target.endsWith('.f32'))metrics.installedBanks.rawPcmBytes+=file.bytes;
    }
    if(previous){
      const remaining=new Set(plan.jobs.map(j=>j.id));
      metrics.removed=previous.receipt.artifacts.filter(a=>!remaining.has(a.id)).length;
    }
    let pin,opened;
    if(previous?.receipt.fingerprint===plan.fingerprint) {
      for(const a of previous.receipt.artifacts)chargeArtifact(a,true,artifactBytes(a));
      unknownRemaining=0;
      pin=intent.current;opened=previous;
    } else {
      const staging=mkdir(path.join(store,'staging'));
      stage=mkdir(path.join(staging,'work-'+intent.seq+'-'+intent.workspace));
      const generation=mkdir(path.join(stage,'generation')),payload=mkdir(path.join(generation,'payload'));
      const artifacts=new Map(),targets=new Set(),preparedPaths=new Map(),force=action==='rebuild';
      const watchedIdentities=watchedFileIdentities(initialStamps);
      unknownRemaining=0;
      for(const job of plan.jobs){
        if(job.expectedPayloadBytes===null)unknownRemaining++;
        else knownRemaining+=job.expectedPayloadBytes;
      }
      async function publishObject(job,installedOutputs) {
        await progress('Preparing',artifacts.size,plan.jobs.length);
        const time=performance.now();
        const dependencies=new Map(job.dependencies.map(id=>[id,preparedPaths.get(id)]));
        const object=await prepareArtifact(job,store,stage,{force,rebuild,dependencies,installedOutputs});
        active(intent,store);
        const artifact=bindArtifact(job,object,payload,targets,watchedIdentities);
        artifacts.set(job.id,artifact);
        preparedPaths.set(job.id,path.join(object.directory,'main'));
        chargeArtifact(artifact,object.reused,artifactBytes(object));
        if(job.expectedPayloadBytes===null)unknownRemaining--;
        else knownRemaining-=job.expectedPayloadBytes;
        metrics.preparationMs+=performance.now()-time;
      }
      for(let index=0;index<plan.jobs.length;){
        const job=plan.jobs[index++];
        if(!job.installedBank){await publishObject(job);continue;}
        const wave=[job];
        while(wave.length<installedWaveGroups&&plan.jobs[index]?.installedBank)wave.push(plan.jobs[index++]);
        const pending=new Map();
        for(const bank of wave){
          if(!force&&hasPreparedRecipe(store,bank.key,rebuild))await publishObject(bank);
          else pending.set(bank.id,bank);
        }
        if(!pending.size)continue;
        await progress('Preparing',artifacts.size,plan.jobs.length);
        metrics.installedBanks.waves++;
        const time=performance.now();
        try {
          scratchParent??=openSetupScratch(intent);
          await plan.prepareBanks([...pending.keys()],()=>active(intent,store),async (id,outputs,status)=>{
            if(status==='decoded')metrics.installedBanks.decoded++;
            await publishObject(pending.get(id),outputs);
            await progress('Preparing',artifacts.size,plan.jobs.length);
          },scratchParent);
        } finally {metrics.installedBanks.decodeWaveMs+=performance.now()-time;}
      }
      const ordered=plan.jobs.map(job=>artifacts.get(job.id));
      pin={...await writeGeneration(plan,ordered,generation),directory:hash(jsonBytes([runId,randomUUID()]))};
    }
    await progress('Verifying',plan.jobs.length,plan.jobs.length);
    const finalPlan=await scan();
    requireSetup(finalPlan.fingerprint===plan.fingerprint,'Inputs changed while preparing. Refresh to use the new selection.');
    const finalStamps=snapshotFreshness(finalPlan.watchFiles);
    requireSetup(jsonBytes(initialStamps).equals(jsonBytes(finalStamps)),'Inputs changed during preparation. Refresh to use the new selection.');
    pin={...pin,freshness:publishFreshness(store,finalStamps)};
    active(intent,store);
    const time=performance.now();
    if(stage) {
      opened=openGeneration(path.join(stage,'generation'),pin);
      const target=path.join(mkdir(path.join(store,'generations')),pin.directory);
      fs.renameSync(path.join(stage,'generation'),target);
      opened={...opened,receiptPath:path.join(target,'receipt.json'),payloadRoot:path.join(target,'payload')};
    }else opened=openPublished(store,pin);
    metrics.verifyMs+=performance.now()-time;
    active(intent,store);
    const published=transition(store,intent,{id:runId,profile,state:'Ready',current:pin},()=>{
      requireSetup(matchesFreshness(finalStamps),'Inputs changed before publication. Refresh to use the new selection.');
    });
    if(!published)active(intent,store);
    publishPointer(store);
    hadGeneration=true;
    return result('Ready','Selected files and prepared payload verified.',opened);
  } catch(error) {
    let state=error.setupState??'Failed',reason=error.message;
    if(intent){
      const failed=transition(store,intent,{...intent,state:'Failed'});
      if(!failed){
        const event=latest(store);
        if(event.id!==runId || event.state==='Cancelled'){state='Cancelled';reason='A newer request or cancellation superseded this work.';}
      }
    }
    return result(state,reason);
  } finally {
    if(stage&&(!scratchParent||cleanSetupScratch(intent)))cleanTemporary(stage,path.join(store,'staging'));
  }
}

export const runGameSetup=(options={})=>setupReads.run({files:0,bytes:0},()=>execute(options));
export const verifyGameSetup=options=>runGameSetup({...options,action:'verify'});
export const acquireGameSetupIndex=options=>runGameSetup({...options,action:'acquire-index'});
