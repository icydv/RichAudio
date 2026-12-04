import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const relative=value=>typeof value==='string'&&/^(?:[a-z0-9_-][a-z0-9_.-]*\/)*[a-z0-9_-][a-z0-9_.-]*$/.test(value);
const types=['Dat151Vehicle','Dat151VehicleEngine','Dat151VehicleEngineGranular','Dat54GranularSound','Dat54EnvironmentSound'];
const hex=value=>typeof value==='string'&&/^(?:0x)?[0-9a-f]{1,8}$/i.test(value)?parseInt(value,16):null;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const member=pin=>relative(pin?.path)&&digest(pin.sha256)&&Number.isSafeInteger(pin.bytes)&&pin.bytes>0&&pin.bytes<=8*1024*1024;

export const sharedUpdateArchive='update/update.rpf';
export const sharedUpdateGame='x64/audio/config/game.dat151.rel';
export const sharedUpdateSounds='x64/audio/config/sounds.dat54.rel';

function matchesUpdateSelection(evidence,scope,data){
  const {archive,declaration,records,selection}=evidence;
  if(declaration.archive!==archive.path||declaration.archiveSha256!==archive.sha256)return false;
  const pins=[declaration.member,...records.map(record=>record.member)];
  if(!pins.every(pin=>scope.memberPins?.[pin.path]?.bytes===pin.bytes&&scope.memberPins[pin.path].sha256===pin.sha256)||
     !records.every((record,index)=>record.member.path===(index<3?sharedUpdateGame:sharedUpdateSounds)))return false;

  const suffix=data.role==='npc'?'NPC':'';
  const fields={engine:'Engine',granular:'EngineGranular',accel:'EngineAccel'+suffix,exhaust:'ExhaustAccel'+suffix};
  if(selection?.basis!==data.assignment[2]||!Object.entries(fields).every(([edge,name])=>selection[edge]===name))return false;
  return [[0,fields.engine,1],[0,fields.granular,2],[2,fields.accel,3],[2,fields.exhaust,4]].every(([source,field,target])=>{
    const references=data.records[source].HashReferences;
    const matching=Array.isArray(references)?references.filter(link=>link.Field===field):[];
    return matching.length===1&&hex(matching[0].Hash)===records[target].hash;
  });
}

export function sharedRoleRelArtifact(modelHash,role){
  return {id:'shared-role-rel/'+modelHash+'/'+role,target:'sources/shared-rel/'+modelHash+'/'+role+'.json'};
}

export function matchesSharedRoleRel(evidence,scope,data){
  const update=evidence?.archive?.path===sharedUpdateArchive;
  if(evidence?.schema!==(update?2:1)||evidence.kind!=='RichAudioSharedRoleRel'||evidence.model!==scope.model||
    evidence.modelHash!==scope.modelHash||evidence.role!==scope.role||data?.role!==scope.role||
    evidence.controlSha256!==sha(JSON.stringify(data))||!['player','npc'].includes(scope.role))return false;
  const {archive,awc,declaration,records,links}=evidence;
  if(!relative(archive?.path)||archive.path===scope.archive||!digest(archive.sha256)||
    !relative(declaration?.archive)||!digest(declaration.archiveSha256)||declaration.model!==scope.model||
    !member(declaration.member)||!declaration.member.path.endsWith('/vehicles.meta')||declaration.audioNameHash!==''||
    data.assignment?.[0]!==scope.model||hex(data.assignment?.[1])!==scope.modelHash||data.assignment?.[2]!=='model-name-fallback-inferred'||
    awc?.archive!==scope.archive||awc.archiveSha256!==scope.archiveSha256||awc.entry!==scope.entry||awc.sha256!==scope.awcSha256||
    !digest(awc.archiveSha256)||!digest(awc.sha256))return false;
  if(!Array.isArray(data.records)||data.records.length!==types.length||!Array.isArray(records)||records.length!==types.length||
    !records.every((record,index)=>{
      const source=data.records[index],pin=record?.member;
      return record?.type===types[index]&&record.type===source.ParserType&&record.hash===hex(source.Hash)&&
        digest(record.sha256)&&member(pin)&&archive.path+'/'+pin.path===source.SourceRel?.toLowerCase()&&
        Number.isSafeInteger(record.offset)&&record.offset>=8&&Number.isSafeInteger(record.length)&&record.length>0&&
        record.offset+record.length<=pin.bytes;
    }))return false;
  if(update&&!matchesUpdateSelection(evidence,scope,data))return false;
  const channels=data.records[3].ChannelLinks;
  return Array.isArray(links)&&links.length===6&&Array.isArray(channels)&&channels.length===6&&
    links.every((link,i)=>{
      const slot=channels[i];
      return same([link?.index,link?.container,link?.fullStream,link?.stream,link?.volume],
        [i,hex(slot.ContainerHash),hex(slot.FullRelStreamHash),hex(slot.MaskedAwcStreamId),slot.RawChannelVolume]);
    });
}

export function verifySharedRoleRel(row,controls,setup){
  if(row.classification!=='stock'||!setup?.payloadRoot)return false;
  const proof=row.installedGraphProof,claim=proof?.sharedRel;
  const expected=sharedRoleRelArtifact(row.modelHash,row.role);
  if(claim?.target!==expected.target||!digest(claim.sha256))return false;
  const artifact=setup.receipt.artifacts.find(a=>a.id===expected.id&&a.operation==='installed'&&a.target===expected.target);
  if(artifact?.sha256!==claim.sha256||!Number.isSafeInteger(artifact.bytes)||artifact.bytes<=0||artifact.bytes>32768)return false;
  try {
    const filename=path.join(setup.payloadRoot,expected.target);
    if(fs.realpathSync.native(filename).toLowerCase()!==filename.toLowerCase()||fs.statSync(filename).size!==artifact.bytes)return false;
    const bytes=fs.readFileSync(filename);
    if(bytes.length!==artifact.bytes||sha(bytes)!==claim.sha256)return false;
    const evidence=JSON.parse(bytes);
    const installation=setup.receipt.installation,observations=installation?.archives;
    const update=evidence.archive?.path===sharedUpdateArchive;
    const inputs=[[evidence.archive?.path,evidence.archive?.sha256],
      [evidence.declaration?.archive,evidence.declaration?.archiveSha256]];
    if(update)inputs.push([evidence.awc?.archive,evidence.awc?.archiveSha256]);
    if(!Array.isArray(observations)||!inputs.every(([name,pin])=>{
      const observed=observations.filter(archive=>archive.name===name);
      if(observed.length!==1||observed[0].sha256!==pin||observed[0].verified!==true)return false;
      const mount=observed[0].mount;
      return !update||mount?.state==='predicted'&&mount.selectedLayer==='stock'&&mount.archiveSha256===pin;
    }))return false;
    return matchesSharedRoleRel(evidence,{...proof,model:row.model,modelHash:row.modelHash,
      memberPins:installation?.sharedUpdateRel?.members},controls);
  } catch { return false; }
}
