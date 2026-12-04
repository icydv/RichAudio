// Bind a verified setup receipt to the actual bank opened by the normal producer.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const roles=['engine','exhaust'];
const slotIds=['engine_accel','exhaust_accel','engine_decel','exhaust_decel','engine_idle','exhaust_idle'];
const unavailable=reason=>Object.freeze({status:'unavailable',reason,runtimeSelectionObserved:false});
const key=(model,role)=>model+':'+role;

function recipeControls(row,artifacts,payloadRoot){
 const controls=row.audio?.controls;
 if(!Array.isArray(controls)||controls.length!==1||controls[0].id!=='engine-exhaust-gains')return null;
 const [control]=controls;
 const matches=artifacts.filter(a=>a.operation==='copy'&&a.selected?.modelHash===row.modelHash&&
  a.selected?.role===row.role&&a.selected?.control===control.id&&a.source?.sha256===control.sha256&&a.sha256===control.sha256);
 if(matches.length!==1)return null;
 const target=path.resolve(payloadRoot,matches[0].target);
 if(!target.startsWith(payloadRoot+path.sep)||fs.realpathSync.native(target).toLowerCase()!==target.toLowerCase()||
    fs.statSync(target).size>4096)throw Error('Invalid prepared sound control path');
 const bytes=fs.readFileSync(target);
 if(sha(bytes)!==control.sha256)throw Error('Prepared sound control changed');
 const data=JSON.parse(bytes);
 if(data?.schema!==1||data.kind!=='RichAudioAuthoredGranularControls'||
    Object.keys(data).sort().join(',')!=='engineGain,exhaustGain,kind,schema'||
    !roles.every(role=>Number.isFinite(data[role+'Gain'])&&data[role+'Gain']>=0&&data[role+'Gain']<=1))return null;
 return {engineGain:data.engineGain,exhaustGain:data.exhaustGain};
}

function matchesBank(row,bank,converted){
 const audio=row.audio;
 if(audio?.recipe!=='granular'||!Array.isArray(audio.slots)||audio.slots.length!==6||!Array.isArray(audio.controls))return false;
 const slots=[];
 for(const [i,id] of slotIds.entries()){
  const slot=audio.slots[i];
  if(slot?.id!==id)return false;
  if(row.role==='npc'&&(i===2||i===3)){
   if(!slot.unused)return false;
   slots.push([id,null]);
   continue;
  }
  const [role,mode]=id.split('_'),layer=bank.layers[role][mode],stream=bank.streams.find(s=>s.name===id);
  if(!layer||!stream||slot.unused||slot.streamId!==(parseInt(stream.hash,16)&0x1fffffff)||slot.frames!==layer.frames||
     slot.rate!==layer.sampleRate||slot.codec!==layer.sourceFormat.codec||!digest(slot.sha256))return false;
  const conversion=converted.get(id);
  const selectedBytes=slot.sha256===layer.sha256.toLowerCase()||
   (bank.graphSourceContract==='installed-granular-graph-v1'&&slot.sha256===bank.provenance.awcSha256.toLowerCase())||
   (conversion?.source?.sha256===slot.sha256&&conversion.sha256===layer.sha256.toLowerCase());
  if(!selectedBytes)return false;
  slots.push([id,slot.sha256,slot.streamId,slot.rate,slot.frames,slot.codec]);
 }
 return row.signature===sha(JSON.stringify([row.role,audio.recipe,audio.controls.map(c=>[c.id,c.sha256]),slots]));
}

export function preparedAudioSelection({policy,payloadRoot,receipt},verifyInstalledRole=()=>false){
 if(!['follow-game','stock-only'].includes(policy)||!Array.isArray(receipt.rows)||!Array.isArray(receipt.artifacts))throw Error('Verified game setup policy and selected rows required');
 const rows=new Map(),selectedModels=new Set(),conversions=new Map(),controlArtifacts=new Map(),bundledBanks=new Set();
 for(const a of receipt.artifacts){
  if(a.operation==='installed'&&a.installedBank){
   const id=key(a.installedBank.sourceModelHash,a.installedBank.role);
   if(conversions.has(id))throw Error('Duplicate selected installed bank');
   bundledBanks.add(id);
   const targets=new Map(a.files.map(file=>[file.target,file]));
   const base=path.posix.dirname(a.target);
   conversions.set(id,new Map(slotIds.map(slot=>[slot,targets.get(base+'/'+slot+'.f32')])));
  }
  if(!a.selected)continue;
  const id=key(a.selected.modelHash,a.selected.role);
  if((a.operation==='pcm-wav'||a.operation==='installed')&&a.selected.slot){
   const items=conversions.get(id)??new Map();
   if(items.has(a.selected.slot))throw Error('Duplicate selected PCM conversion');
   items.set(a.selected.slot,a);conversions.set(id,items);
  }else if(a.selected.control){
   const items=controlArtifacts.get(id)??[];items.push(a);controlArtifacts.set(id,items);
  }
 }
 for(const row of receipt.rows){
  if(!Number.isInteger(row.modelHash)||row.modelHash<0||row.modelHash>0xffffffff||!['npc','player'].includes(row.role))throw Error('Invalid setup role');
  const id=key(row.modelHash,row.role);
  if(rows.has(id))throw Error('Duplicate selected setup role');
  selectedModels.add(row.modelHash);
  const eligible=row.classification==='stock'&&digest(row.signature)&&row.signature===row.stockSignature||
   policy==='follow-game'&&row.classification==='custom'&&digest(row.signature)&&row.signature!==row.stockSignature;
  const controls=eligible?recipeControls(row,controlArtifacts.get(id)??[],payloadRoot):null;
  const installed=controlArtifacts.get(id)?.find(a=>a.operation==='installed'&&a.selected.control==='installed-role-graph'&&
   a.sha256===row.audio?.controls?.[0]?.sha256);
  const sourceId=installed&&row.installedGraphProof?.sourceModelHash!==undefined?
   key(row.installedGraphProof.sourceModelHash,row.role):id;
  let converted=conversions.get(sourceId)??new Map();
  if(bundledBanks.has(sourceId)&&row.installedGraphProof?.delta?.kind==='installed-slot-swap-v1'){
   const [engine,exhaust]=slotIds;
   converted=new Map(converted);
   converted.set(engine,converted.get(exhaust));
   converted.set(exhaust,conversions.get(sourceId).get(engine));
  }
  rows.set(id,{row,eligible,controls,installed,converted});
 }
 const resolutions=new Map();
 return {selectedModels,
  resolve(model,role,resolveBank){
   const id=key(model,role);
   if(resolutions.has(id))return resolutions.get(id);
   const item=rows.get(id);
   if(!item)return unavailable('effective-role-unknown');
   const {row,eligible,controls,installed,converted}=item;
   let result;
   if(!eligible)result=unavailable(row.classification==='custom'&&policy==='stock-only'?'custom-sound-withheld':'unverified-effective-role');
   else if(!controls&&!installed)result=unavailable('unsupported-selected-controls');
   else{
    let entry=resolveBank(model,role);
    if(entry.status!=='available'&&row.classification==='stock'&&Number.isInteger(row.stockDonorModelHash))entry=resolveBank(row.stockDonorModelHash,role);
    const gains=controls??(entry.status==='available'&&installed&&verifyInstalledRole(row,entry.bank)&&
     row.audio.slots.every(s=>s.unused||converted.get(s.id)?.sha256===entry.bank.streams.find(m=>m.name===s.id)?.asset?.sha256.toLowerCase())
      ?{engineGain:1,exhaustGain:1}:null);
    result=gains&&entry.status==='available'&&matchesBank(row,entry.bank,converted)?
     Object.freeze({...entry,model:row.model,modelHash:model,selection:Object.freeze({policy,classification:row.classification,
      signature:row.signature,stockSignature:row.stockSignature,origin:row.selectedLayer,
      ...(installed&&row.installedGraphProof?.delta?{routeChange:row.installedGraphProof.delta.kind,
       orderedStreamIds:row.audio.slots.map(slot=>slot.unused?null:slot.streamId)}:{}),...gains,liveMountObserved:false})}):
     unavailable('selected-bank-or-ordered-streams-unverified');
   }
   resolutions.set(id,result);return result;
  }
 };
}

export function applyPreparedSourceGains(registry,slots,inputs){
 for(const slot of slots){
  if(!slot.source||!slot.vehicle)continue;
  const {selection}=registry.resolve(slot.vehicle.model,slot.vehicle.context);
  if(!selection)throw Error('Active source lost its prepared sound selection');
  for(const role of roles){
   const gain=selection[role+'Gain'];
   if(gain===1)continue;
   const samples=inputs['stock:slot'+slot.index+':'+role];
   for(let i=0;i<samples.length;i++)samples[i]*=gain;
  }
 }
}
