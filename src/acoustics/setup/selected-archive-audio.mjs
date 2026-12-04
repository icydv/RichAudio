import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {composeInstalledRoleManifest,contained} from '../../../tools/Compose-InstalledStockBanks.mjs';
import {installedRoleControls,installedRoleControlsSha256} from '../vehicle/installed-role-controls.mjs';
import {inConversionScratch,powershell} from './installed-converters.mjs';
import {repo} from './installed-recipe.mjs';
import {digest,hash,jsonBytes,plainBytes,readJson,requireSetup} from './setup-artifacts.mjs';

const run=promisify(execFile), slotNames=['engine_accel','exhaust_accel','engine_decel','exhaust_decel','engine_idle','exhaust_idle'];
const reader='tools/Read-SelectedDlcAudioGraph.ps1';
const identity=(role,modelHash)=>role+':'+modelHash;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const hex=value=>typeof value==='number'?value:parseInt(value,16);
const recordIdentity=r=>r&&[hex(r.hash),r.type,r.sha256,r.length,r.offset,r.member?.path];
const slotIdentity=slot=>slot?.unused?null:[hex(slot?.containerHash),hex(slot?.fullRelStreamHash),hex(slot?.maskedAwcStreamId),
  slot?.frames,slot?.rate,slot?.codec,slot?.pcm16Sha256,slot?.f32Sha256];
const clockIdentity=slot=>[slot.frames,slot.rate,slot.codec];
function captureFollowsLink(slot,link,index) {
  return slot?.index===index&&slot.id===slotNames[index]&&(slot.unused?link.State==='unused-channel':
    hex(slot.containerHash)===hex(link.ContainerHash)&&hex(slot.fullRelStreamHash)===hex(link.FullRelStreamHash)&&
    hex(slot.maskedAwcStreamId)===hex(link.MaskedAwcStreamId)&&slot.frames===link.Stream.Frames&&slot.rate===link.Stream.SampleRate&&
    slot.codec===link.Stream.Codec&&slot.channelVolumeRaw===link.RawChannelVolume&&digest(slot.pcm16Sha256)&&digest(slot.f32Sha256));
}

// The supported DAT54 change is a permutation of two existing streams. The
// slot retains its own channel volume and every other control in the record.
export function proveSelectedRole({group,stock,selected,source,allowSwap}) {
  requireSetup(stock?.role===selected?.role&&Array.isArray(stock?.slots)&&stock.slots.length===6&&
    Array.isArray(selected.slots)&&selected.slots.length===6&&source?.ChannelLinks?.length===6,'Selected role graph incomplete');
  requireSetup(stock.awc?.sha256===group.awcSha256&&stock.awc?.path===group.member.slice(group.archive.length+1)&&
    same(stock.awc,selected.awc),'the selected AWC is not the verified stock PCM source');
  requireSetup(same(recordIdentity(stock.exhaust),recordIdentity(selected.exhaust)), 'unsupported exhaust record change');
  requireSetup(stock.slots.every((slot,index)=>captureFollowsLink(slot,source.ChannelLinks[index],index)),
    'stock catalogue does not match ordered stream extraction');
  const changed=stock.engine.sha256!==selected.engine.sha256;
  const order=changed?[1,0,2,3,4,5]:[0,1,2,3,4,5];
  const [hashId,type,,length,offset,member]=recordIdentity(stock.engine);
  requireSetup(same([hashId,type,length,offset,member],recordIdentity(selected.engine).filter((_,i)=>i!==2))&&hashId===hex(source.Hash),
    'selected engine record identity differs');
  if(changed)requireSetup(allowSwap&&stock.role==='player'&&digest(stock.engine.routingRestSha256)&&
    stock.engine.routingRestSha256===selected.engine.routingRestSha256&&stock.slots[0].containerHash===stock.slots[1].containerHash&&
    same(clockIdentity(stock.slots[0]),clockIdentity(stock.slots[1]))&&
    source.ChannelLinks[0].RawChannelVolume===source.ChannelLinks[1].RawChannelVolume&&
    !same(slotIdentity(stock.slots[0]),slotIdentity(stock.slots[1]))&&
    same(stock.engine.streamHashOffsets,selected.engine.streamHashOffsets),'unsupported DAT54 routing bytes changed');
  requireSetup(selected.slots.every((slot,index)=>slot?.index===index&&slot.id===slotNames[index]&&
    slot.channelVolumeRaw===stock.slots[index].channelVolumeRaw&&
    same(slotIdentity(slot),slotIdentity(stock.slots[order[index]]))),'selected ordered stream evidence differs');
  const channels=source.ChannelLinks.map((link,index)=>{
    if(order[index]===index)return link;
    const {FullRelStreamHash,MaskedAwcStreamId,Stream}=source.ChannelLinks[order[index]];
    return {...link,FullRelStreamHash,MaskedAwcStreamId,Stream};
  });
  return {changed,order,stock,selected,sound:{...source,ChannelLinks:channels}};
}

function verifyArchiveInventory(stock,selected,sounds) {
  const stockRows=stock.inventory,selectedRows=selected.inventory;
  requireSetup(Array.isArray(stockRows)&&Array.isArray(selectedRows)&&stockRows.length>0&&stockRows.length<=2048&&
    stockRows.length===selectedRows.length,'selected archive member population differs');
  const members=new Map(stockRows.map(row=>[row.path,row]));
  requireSetup(members.size===stockRows.length&&members.has(sounds),'incomplete stock archive member inventory');
  for(const row of selectedRows){
    const base=members.get(row.path);
    requireSetup(base&&Number.isSafeInteger(base.bytes)&&base.bytes===row.bytes&&digest(base.sha256)&&digest(row.sha256)&&
      (row.path===sounds||base.sha256===row.sha256),'unsupported selected archive member change: '+row.path);
    members.delete(row.path);
  }
  requireSetup(members.size===0,'selected archive omits stock members');
}

function driftPinnedStock(stock,selected,vehicle,config) {
  requireSetup(digest(stock.game?.sha256)&&selected.game?.sha256===stock.game.sha256&&same(stock.parser,selected.parser),
    'selected graph executable or parser differs');
  const metadata=stock.vehicleMeta;
  requireSetup(same(metadata,selected.vehicleMeta)&&metadata?.model===vehicle.Model&&metadata.audioNameHash===vehicle.AudioNameHash&&
    hex(metadata.audioIdentifierHash)===hex(vehicle.AudioIdentifierHash)&&metadata.selectionBasis===vehicle.AudioSelectionBasis,
    'selected vehicle declaration differs from pinned catalogue');
  for(const [key,field] of [['vehicle','VehicleAudioRecord'],['engine','EngineRecord'],['granular','GranularRecord']]){
    const baseline=stock.records?.[key],winner=selected.records?.[key];
    requireSetup(digest(baseline?.sha256)&&same(recordIdentity(baseline),recordIdentity(winner))&&
      hex(baseline.hash)===hex(vehicle[field].Hash)&&baseline.member?.path===config.gameMember&&
      vehicle[field].SourceRel===config.archive+'/'+config.gameMember&&baseline.member.sha256===winner.member.sha256,
      'unsupported DAT151 member or role record change');
  }
}

async function captureGraphs({gameRoot,codeWalkerRoot,parser,build,watch,archive,stockArchive,config,vehicle,groups,selectionContext}) {
  const files=[reader,'tools/StockPcmDecode.cs','src/acoustics/startup/CodeWalkerInitialization01.psm1']
    .map(file=>[file,hash(plainBytes(contained(repo,file)))]);
  for(const [file] of files)watch.add(contained(repo,file));
  const parserPins=Object.fromEntries(Object.entries(parser).map(([file,pin])=>[file,pin.sha256]));
  const request={gameSha256:build.sha256,parser:parserPins,gameMember:config.gameMember,soundsMember:config.soundsMember,inventory:true,
    model:vehicle.Model,modelHash:config.modelHash,roles:Object.fromEntries(groups.map(group=>{
      const suffix=group.role==='npc'?'NPC':'',candidate=vehicle.Sounds['EngineAccel'+suffix].ChannelLinks[0].Candidates[0];
      return [group.role,{awcMember:group.member.slice(config.archive.length+1),containerName:candidate.ContainerHashInput}];
    }))};
  const binding=hash(jsonBytes([1,request,files,stockArchive.sha256,archive.selectedPath,archive.archiveSha256]));
  const pending=selectionContext?.captures.get(binding);
  if(pending)return pending;
  const saved=selectionContext?.readPublication();
  if(saved?.binding===binding){
    selectionContext.captures.set(binding,saved);
    return saved;
  }
  async function inspect(file,sha256) {
    selectionContext?.checkActive();
    if(selectionContext)selectionContext.readerRuns++;
    return inConversionScratch({files},[gameRoot,codeWalkerRoot],async(scratch,workspace)=>{
      const requestFile=path.join(scratch,'request.json');
      fs.writeFileSync(requestFile,jsonBytes({...request,archive:contained(gameRoot,file),archiveSha256:sha256}),{flag:'wx'});
      try {
        await run(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(workspace,reader),
          '-GameRoot',gameRoot,'-CodeWalkerRoot',codeWalkerRoot,'-Request',requestFile,'-OutputRoot',path.join(scratch,'graph')],
        {windowsHide:true,maxBuffer:1024*1024,timeout:180000});
      } catch(cause) {
        throw Error('Selected archive graph reader could not verify the configured records',{cause});
      }
      selectionContext?.checkActive();
      const graph=readJson(path.join(scratch,'graph','graph.json'));
      requireSetup(graph.schema===1&&graph.model===vehicle.Model&&graph.modelHash===config.modelHash&&graph.archive?.sha256===sha256&&
        graph.game?.sha256===build.sha256&&Object.entries(parserPins).every(([name,pin])=>graph.parser?.[name]===pin),
        'selected extraction does not bind its installed inputs');
      const {path:physical,...archive}=graph.archive;
      return {...graph,archive:{...archive,path:file}};
    });
  }
  const capture=(async()=>({binding,files,stock:await inspect(config.archive,stockArchive.sha256),
    selected:await inspect(archive.selectedPath,archive.archiveSha256)}))();
  selectionContext?.captures.set(binding,capture);
  return capture;
}

export function projectSelectedBankManifest(base,group,projection,proof,readPcm) {
  const [bank]=base.vehicles;
  const [old]=base.archiveBindings;
  requireSetup(bank.provenance.archive===group.archive&&bank.provenance.entry===group.member&&
    bank.provenance.awcSha256.toLowerCase()===group.awcSha256&&
    (!projection||bank.provenance.awcRawEntrySha256?.toLowerCase()===projection.stock.awc.rawSha256),
    'stock manifest is not the exact verified physical AWC');
  const origin=new Map(bank.streams.map(stream=>[stream.graphChannelIndex,stream]));
  const streams=projection?projection.selected.slots.flatMap((slot,index)=>{
    if(slot.unused)return [];
    const sourceIndex=projection.order[index],stream=origin.get(sourceIndex),asset=stream?.asset;
    const bytes=readPcm(sourceIndex);
    requireSetup(asset?.sha256?.toLowerCase()===slot.f32Sha256&&asset.sourcePcmSha256?.toLowerCase()===slot.pcm16Sha256&&
      bytes.length===slot.frames*4&&hash(bytes)===slot.f32Sha256,'stock PCM differs from selected physical stream');
    return [{...stream,name:slotNames[index],graphChannelIndex:index}];
  }):bank.streams;
  const layers={engine:{},exhaust:{}};
  for(const stream of streams){
    const [component,mode]=stream.name.split('_');
    layers[component][mode]=stream.asset;
  }
  const provenance={...bank.provenance,catalogueSha256:proof.catalogSha256,archiveSha256:proof.archiveSha256};
  return {...base,vehicles:[{...bank,provenance,layers,streams}],archiveBindings:[{...old,beforeSha256:proof.archiveSha256,afterSha256:proof.archiveSha256,unchanged:true}]};
}

export async function planSelectedArchiveAudio({config,gameRoot,codeWalkerRoot,parser,build,watch,archives,catalogue,groups,banks,runtime,profile,selectionContext}) {
  requireSetup(config&&Object.keys(config).sort().join(',')==='archive,gameMember,modelHash,soundsMember'&&
    typeof config.archive==='string'&&typeof config.gameMember==='string'&&typeof config.soundsMember==='string'&&
    Number.isInteger(config.modelHash)&&config.modelHash>=0&&config.modelHash<=0xffffffff,'Invalid selected installed audio scope');
  const stockArchive=archives.get(config.archive),mount=stockArchive?.mount;
  requireSetup(stockArchive,'Selected installed audio archive has no pinned queue input');
  if(!stockArchive.verified||mount.state!=='predicted'||mount.selectedLayer!=='openrpf-mirror'||mount.archiveSha256===stockArchive.sha256)return null;
  if(profile==='Vanilla')return null;
  const planner=contained(repo,'src/acoustics/setup/selected-archive-audio.mjs');
  const plannerSha256=hash(plainBytes(planner));
  watch.add(planner);
  const claimed=groups.filter(group=>group.archive===config.archive&&group.representative.modelHash===config.modelHash);
  const vehicle=catalogue.Vehicles.find(v=>hex(v.ModelHash)===config.modelHash);
  let capture,roles;
  try {
    requireSetup(vehicle&&claimed.length===2&&new Set(claimed.map(r=>r.role)).size===2&&claimed.every(group=>group.aliases.length===1&&
      installedRoleControls(vehicle,group.role).records[3].SourceRel===config.archive+'/'+config.soundsMember),
      'Selected archive requires exact player and NPC role roots');
    capture=await captureGraphs({gameRoot,codeWalkerRoot,parser,build,watch,archive:mount,stockArchive,config,vehicle,groups:claimed,selectionContext});
    driftPinnedStock(capture.stock,capture.selected,vehicle,config);
    verifyArchiveInventory(capture.stock,capture.selected,config.soundsMember);
    const [baseline,winner]=[capture.stock,capture.selected].map(receipt=>receipt.roles?.find(r=>r.role==='player')?.engine?.member);
    requireSetup(digest(baseline?.routingRestSha256)&&baseline.routingRestSha256===winner?.routingRestSha256,
      'unsupported DAT54 member bytes changed');
    roles=new Map(claimed.map(group=>[group.role,proveSelectedRole({group,stock:capture.stock.roles.find(r=>r.role===group.role),
      selected:capture.selected.roles.find(r=>r.role===group.role),source:vehicle.Sounds[group.role==='npc'?'EngineAccelNPC':'EngineAccel'],allowSwap:true})]));
  }catch(error){
    if(error.setupState==='Cancelled')throw error;
    banks.unsupported.push('selected installed audio held: '+error.message.split('\n')[0].slice(0,240));
    return null;
  }
  const selectedVehicle={...vehicle,Sounds:{...vehicle.Sounds,EngineAccel:roles.get('player').sound,EngineAccelNPC:roles.get('npc').sound}};
  const effectiveCatalogue={...catalogue,Vehicles:catalogue.Vehicles.map(v=>v===vehicle?selectedVehicle:v)};
  const catalogueBytes=roles.get('player').changed?jsonBytes(effectiveCatalogue):null;
  if(catalogueBytes)runtime.catalogSha256=hash(catalogueBytes);
  const stockRows=banks.stock, rowsById=new Map(stockRows.map(row=>[identity(row.role,row.modelHash),row]));
  const artifactsById=new Map(banks.artifacts.map(artifact=>[artifact.id,artifact]));
  const unchangedArchives=new Set(mount.observations.filter(row=>row.path!==config.archive&&
    row.path.endsWith('.rpf')&&digest(row.sha256)).map(row=>row.path));
  const winnerRows=[];
  for(const group of claimed){
    const {role}=group,modelHash=config.modelHash,id=identity(role,modelHash),row=rowsById.get(id),projection=roles.get(role);
    const controls=installedRoleControls(selectedVehicle,role),control={...row.audio.controls[0],sha256:installedRoleControlsSha256(selectedVehicle,role)};
    const audio={...row.audio,controls:[control],slots:projection.order.map((source,index)=>({...row.audio.slots[source],id:slotNames[index]}))};
    winnerRows.push({...row,audio});
    const proof={catalogSha256:runtime.catalogSha256,role,archive:group.archive,archiveSha256:mount.archiveSha256,
      entry:group.member,awcSha256:group.awcSha256,sourceModelHash:modelHash,graphHash:controls.records[3].Hash.toLowerCase(),
      ...(projection.changed?{delta:{kind:'installed-slot-swap-v1',stockAudio:row.audio}}:{})};
    banks.proofs.set(id,proof);
    const prefix='sources/'+role,controlJob=banks.artifacts.find(job=>job.id===prefix+'/controls/'+modelHash);
    Object.assign(controlJob,{inputSha256:control.sha256,selected:{modelHash,role,control:control.id},materialize:async()=>jsonBytes(controls)});
    for(const [index,source] of projection.order.entries()){
      if(audio.slots[index].unused)continue;
      const job=artifactsById.get(prefix+'/'+vehicle.Model+'/'+slotNames[source]+'.f32');
      if(job)job.selected={modelHash,role,slot:slotNames[index]};
    }
  }
  const restored=new Set(winnerRows.map(row=>identity(row.role,row.modelHash)));
  for(const group of groups){
    const {role,representative}=group,current=archives.get(group.archive),prefix='sources/'+role;
    if(!current?.verified||!unchangedArchives.has(group.archive))continue;
    for(const alias of group.aliases){
      const modelHash=alias.modelHash,id=identity(role,modelHash),row=rowsById.get(id);
      const origin=effectiveCatalogue.Vehicles.find(v=>hex(v.ModelHash)===modelHash),data=installedRoleControls(origin,role);
      if(!data.records.every(record=>record.SourceRel.toLowerCase().startsWith(group.archive+'/')))continue;
      const control=banks.artifacts.find(job=>job.id===prefix+'/controls/'+modelHash);
      control.selected={modelHash,role,control:row.audio.controls[0].id};
      banks.proofs.set(id,{catalogSha256:runtime.catalogSha256,role,archive:group.archive,archiveSha256:current.sha256,
        entry:group.member,awcSha256:group.awcSha256,sourceModelHash:representative.modelHash,graphHash:data.records[3].Hash.toLowerCase()});
      restored.add(id);
    }
    if(!restored.has(identity(role,representative.modelHash)))continue;
    for(const stream of group.streams){
      const slot=slotNames[stream.index],job=artifactsById.get(prefix+'/'+representative.name+'/'+slot+'.f32');
      if(job)job.selected={modelHash:representative.modelHash,role,slot};
    }
  }
  banks.uncertainties=banks.uncertainties.filter(row=>!restored.has(identity(row.role,row.modelHash)));
  banks.unsupported=banks.unsupported.filter(reason=>!Array.from(restored).some(id=>reason.startsWith(id+' ')));
  const witnesses={schema:1,kind:'RichAudioSelectedInstalledArchive',mount,capture};
  const witnessesBytes=jsonBytes(witnesses),witnessSha256=hash(witnessesBytes);
  banks.artifacts.push({id:'selected-audio-archive',domain:'sound',target:'sources/selection/archive.json',operation:'installed',
    inputSha256:witnessSha256,materialize:async()=>witnessesBytes});
  for(const role of ['player','npc']){
    const prefix='sources/'+role,aggregate=banks.artifacts.find(job=>job.id===prefix+'/manifest.json');
    if(!aggregate)continue;
    const roleGroups=new Map(groups.filter(group=>group.role===role).flatMap(group=>{
      const bank=prefix+'/banks/'+group.representative.modelHash;
      return [[bank+'.json',group],[bank+'/bank.json',group]];
    }));
    const dependencies=aggregate.dependencies.flatMap(id=>{
      const group=roleGroups.get(id);
      const projection=group&&group.archive===config.archive&&group.representative.modelHash===config.modelHash?roles.get(role):null;
      if(group?.archive===config.archive&&!projection)return [];
      if(!group||!catalogueBytes&&!projection)return id;
      const modelHash=group.representative.modelHash,target=prefix+'/effective-banks/'+modelHash+'.json';
      const proof=projection?banks.proofs.get(identity(role,modelHash)):{catalogSha256:runtime.catalogSha256,archiveSha256:archives.get(group.archive).sha256};
      const bundled=Boolean(artifactsById.get(id)?.installedBank);
      const pcmIds=new Map(group.streams.map(stream=>[stream.index,prefix+'/'+group.representative.name+'/'+slotNames[stream.index]+'.f32']));
      banks.artifacts.push({id:target,domain:'sound',target,operation:'installed',inputSha256:hash(jsonBytes([plannerSha256,proof,projection?.selected??null])),
        dependencies:[id,...(projection&&!bundled?[...pcmIds.values()]:[])],materialize:async({dependencies:files})=>{
          const bank=files.get(id);
          const readPcm=index=>plainBytes(bundled?path.join(path.dirname(bank),slotNames[index]+'.f32'):files.get(pcmIds.get(index)));
          return jsonBytes(projectSelectedBankManifest(readJson(bank),group,projection,proof,readPcm));
        }});
      return target;
    });
    Object.assign(aggregate,{dependencies,materialize:async({dependencies:files})=>jsonBytes(composeInstalledRoleManifest(dependencies.map(id=>readJson(files.get(id))),role))});
  }
  return {layers:[{id:'openrpf-mirror',order:1,rows:winnerRows}],catalogueBytes,unchangedArchives,
    identity:{mount,witnessSha256,plannerSha256,scopes:winnerRows.map(row=>({modelHash:row.modelHash,role:row.role}))}};
}
