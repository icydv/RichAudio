// Offline selection for an explicitly ordered set of complete role graphs.
// Inputs come from a pinned stock reference and an archive or authored adapter.
// Missing runtime authority is independent of this file-based comparison.
import {openProfileReader, relativeSource, inspectEnhancedArchiveMount, openArchiveMembers} from './effective-archive-profile.mjs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const roleSlots = ['engine_accel','exhaust_accel','engine_decel','exhaust_decel','engine_idle','exhaust_idle'];
const roles = ['player','npc'];
const unsigned = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/i.test(s);
const id = s => typeof s === 'string' && /^[\w.-]{1,128}$/.test(s);
const hash = data => createHash('sha256').update(data).digest('hex');
const key = row => row.modelHash + ':' + row.role;
const limited = (array,max) => Array.isArray(array) && array.length <= max;
const only = (obj,keys) => obj && typeof obj === 'object' && Object.keys(obj).every(k=>keys.includes(k));

function inspectAudio(audio, role) {
 if (!only(audio,['recipe','controls','slots']) || audio.recipe !== 'granular' ||
     !limited(audio.controls,128) || !audio.controls.length || audio.slots?.length !== roleSlots.length)
  return null;
 const controls = [], slots = [], dependencies = new Map();
 for (const control of audio.controls) {
  if (!only(control,['id','sha256','path']) || !id(control.id) || !digest(control.sha256) ||
      controls.some(([name]) => name === control.id)) return null;
  controls.push([control.id, control.sha256.toLowerCase()]);
  dependencies.set(control.path,control.sha256.toLowerCase());
 }
 for (const [index,slot] of audio.slots.entries()) {
  if (slot?.id !== roleSlots[index]) return null;
  if (slot.unused === true) {
   if (!only(slot,['id','unused']) || role !== 'npc' || ![2,3].includes(index)) return null;
   slots.push([slot.id,null]);
   continue;
  }
  if (!only(slot,['id','path','sha256','streamId','rate','frames','codec']) || !digest(slot.sha256) ||
      !unsigned(slot.streamId) || !slot.streamId || !Number.isInteger(slot.rate) || slot.rate <= 0 ||
      !Number.isSafeInteger(slot.frames) || slot.frames <= 0 || !Number.isInteger(slot.codec) || slot.codec < 0) return null;
  slots.push([slot.id,slot.sha256.toLowerCase(),slot.streamId,slot.rate,slot.frames,slot.codec]);
  dependencies.set(slot.path,slot.sha256.toLowerCase());
 }
 return {signature:hash(JSON.stringify([role,audio.recipe,controls,slots])),
  dependencies:[...dependencies].map(([path,sha256])=>({path,sha256}))};
}

function validRow(row) {
 if (!unsigned(row?.modelHash) || !id(row.model) || !roles.includes(row.role))
  throw Error('Exact unsigned model, name and source role required');
}

// Pure entry point accepts content hashes already checked by the calling reader.
// The file-backed entry point below verifies the trusted reference separately.
export function resolveEffectiveAudio({stock,layers=[],uncertainties=[]}) {
 if (!limited(stock,40000) || !limited(layers,256) || !limited(uncertainties,40000))
  throw Error('Bounded stock, layer and uncertainty populations required');
 const population = new Map(), donors = new Map(), partialReference = new Set(), ids = new Set(['stock']);
 function add(layer,row) {
  validRow(row);
  const item = {...row,layer,proof:inspectAudio(row.audio,row.role)};
  const group = population.get(key(row)) ?? [];
  group.push(item); population.set(key(row),group);
  return item;
 }
 for (const row of stock) {
  if (population.has(key(row))) throw Error('Ambiguous trusted stock identity');
  const item = add({id:'stock',order:-Infinity},row);
  if (item.proof) {
   const k = item.proof.signature;
   if (!donors.has(k)) donors.set(k,item.modelHash);
  } else partialReference.add(row.role);
 }
 for (const layer of layers) {
  if (!id(layer.id) || ids.has(layer.id) || !limited(layer.rows,40000) ||
      (layer.order !== null && !Number.isSafeInteger(layer.order))) throw Error('Invalid or duplicate audio layer');
  ids.add(layer.id);
  for (const row of layer.rows) add({id:layer.id,order:layer.order},row);
 }
 const holds = new Map();
 for (const u of uncertainties) {
  if (!(u.modelHash === undefined || unsigned(u.modelHash)) || !(u.role === undefined || roles.includes(u.role)) ||
      typeof u.reason !== 'string' || !u.reason.length || u.reason.length>256) throw Error('Scoped uncertainty required');
  holds.set((u.modelHash ?? '*')+':'+(u.role ?? '*'),u.reason);
 }
 const rows=[];
 for (const candidates of population.values()) {
  const {modelHash,model,role}=candidates[0], base=candidates.find(c=>c.layer.id==='stock');
  const topOrder=candidates.reduce((order,c)=>Math.max(order,c.layer.order??-Infinity),-Infinity);
  const top=candidates.filter(c=>c.layer.order===topOrder);
  const winner=top.length===1?top[0]:null;
  const hold=holds.get(key({modelHash,role})) ?? holds.get(modelHash+':*') ?? holds.get('*:'+role) ?? holds.get('*:*');
  let basis=hold;
  if (!basis && candidates.some(c=>c.model.toLowerCase()!==model.toLowerCase())) basis='model-hash-collision';
  if (!basis && (candidates.some(c=>c.layer.order===null)||!winner)) basis='ambiguous-layer-precedence';
  if (!basis && !winner.proof) basis=winner.unresolvedReason ?? 'unverified-audible-graph';
  if (!basis && base && !base.proof) basis='unverified-stock-reference';
  const sig=!basis ? winner.proof.signature : null;
  const donor=base ? (sig && base.proof?.signature===sig ? base.modelHash : undefined) : donors.get(sig);
  if (!basis && donor===undefined && !base && partialReference.has(role)) basis='incomplete-stock-comparison';
  const classification=basis?'unknown':donor!==undefined?'stock':'custom';
  rows.push({modelHash,model,role,classification,basis:basis ?? (donor!==undefined?'matches-trusted-role-graph':(base?'differs-from-own-trusted-role-graph':'differs-from-trusted-role-graphs')),
   selectedLayer:hold || basis==='ambiguous-layer-precedence' || basis==='model-hash-collision' ? null : winner?.layer.id??null,
   signature:basis?null:sig,stockSignature:base?.proof?.signature??(donor!==undefined?sig:null),stockDonorModelHash:basis?null:donor??null,
   audio:basis?null:winner.audio,dependencies:basis?[]:winner.proof.dependencies,
   ...(winner?.physicalMembers?.length ? {physicalMembers:winner.physicalMembers} : {})});
 }
 rows.sort((a,b)=>a.modelHash-b.modelHash || roles.indexOf(a.role)-roles.indexOf(b.role));
 return {schema:1,kind:'RichAudioEffectiveAudioSelection',rows,liveMountObserved:false,
  nativeTakeoverAuthorized:false};
}

export function loadEffectiveAudioProfile({root,profile}) {
 const watchFiles=new Set(), read=openProfileReader(root,watchFiles), inventories=[];
 function manifest(input,isStock,memberReader=null,archiveScopes=null) {
  const {value,sha256}=read(input.path,true);
  if ((isStock && !digest(input.sha256)) || input.sha256!==undefined && input.sha256.toLowerCase()!==sha256)
   throw Error('Trusted stock or pinned layer manifest digest differs');
  if (value.schema!==1||!limited(value.rows,40000)) throw Error('Versioned audio role manifest required');
  const rows=value.rows.map(row=>{
   validRow(row);
   if (!row.audio || !limited(row.audio.controls,128)||!limited(row.audio.slots,6)) return {...row,audio:null};
   let unresolvedReason;
   const physicalMembers=[];
   function bind(source) {
    if (source?.unused===true) return source;
    if (!source || typeof source.path!=='string') {unresolvedReason='unverified-audible-member';return source;}
    let actual;
    try {actual=read(source.path).sha256;}
    catch(error) {
     if (!['ENOENT','ENOTDIR'].includes(error.code)) throw error;
     unresolvedReason='missing-audible-member';return source;
    }
    if ((isStock && !digest(source.sha256)) || source.sha256!==undefined &&
        (!digest(source.sha256) || source.sha256.toLowerCase()!==actual)) unresolvedReason='audible-member-digest-mismatch';
    const {member,...file}=source;
    if (memberReader && (!archiveScopes || archiveScopes.has(key(row)))) {
     try {
      const receipt=memberReader(member);
      if (receipt.sha256!==actual) unresolvedReason='archive-member-projection-mismatch';
      physicalMembers.push({id:source.id,...receipt});
     } catch {unresolvedReason='unverified-physical-archive-member';}
    } else if (member!==undefined) unresolvedReason='missing-archive-member-binding';
    return {...file,sha256:actual};
   }
   const audio={...row.audio,controls:row.audio.controls.map(bind),slots:row.audio.slots.map(bind)};
   return {...row,audio:unresolvedReason?null:audio,unresolvedReason,physicalMembers};
  });
  inventories.push([input.id??'stock',input.order??null,input.path,sha256,
   rows.map(row=>[row.modelHash,row.role,inspectAudio(row.audio,row.role)?.signature??null,row.unresolvedReason??null])]);
  return rows;
 }
 if (!profile||!limited(profile.layers??[],256)) throw Error('Bounded effective audio profile required');
 if (profile.archiveMount) return archiveProfile();
 const stock=manifest(profile.stock,true);
 const layers=(profile.layers??[]).map(layer=>({...layer,rows:manifest(layer,false)}));
 const uncertainties=profile.uncertainties??[];
 const result=resolveEffectiveAudio({stock,layers,uncertainties});
 result.fingerprint=hash(JSON.stringify([1,path.resolve(root),inventories,uncertainties]));
 result.mountBasis='offline-explicit-ordered-role-projection';
 result.watchFiles=[...watchFiles].sort();
 return result;

 function archiveProfile() {
  // The trusted registry binds complete role scopes to independently extracted
  // projections at exact archive digests. A new archive requires a new
  // projection before its covered roles can be prepared.
  if (profile.layers?.length) throw Error('Archive profile cannot mix independent projection precedence');
  const descriptor=profile.archiveMount;
  const pinned=read(descriptor.registry.path,true);
  if (!digest(descriptor.registry.sha256) || pinned.sha256!==descriptor.registry.sha256.toLowerCase())
   throw Error('Archive projection registry digest differs');
  const registry=pinned.value;
  if (registry.schema!==1 || !digest(registry.stockArchiveSha256) ||
      !limited(registry.scopes,40000) || !registry.scopes.length || !limited(registry.projections,256))
   throw Error('Bounded archive projection registry required');
  const scopes=new Set();
  for (const row of registry.scopes) {
   validRow(row);
   if (scopes.has(key(row))) throw Error('Duplicate archive role scope');
   scopes.add(key(row));
  }
  const gameRoot=path.join(root,relativeSource(descriptor.gameRoot));
  const options={gameRoot,logicalArchive:registry.logicalArchive,rule:registry.rule,expectedBuildSha256:registry.expectedBuildSha256,
   profile:descriptor.profile??'Automatic',closedFiles:registry.closedFiles,watchFiles};
  const baseline=inspectEnhancedArchiveMount({...options,profile:'Vanilla'});
  const explicitVanilla=options.profile==='Vanilla';
  const effective=inspectEnhancedArchiveMount(explicitVanilla?{...options,profile:'Automatic'}:options);
  const reader=openProfileReader(gameRoot,watchFiles);
  let reason, original, selected;
  if (baseline.state!=='predicted' || baseline.archiveSha256!==registry.stockArchiveSha256.toLowerCase())
   reason='unverified-stock-archive';
  else {
   try {original=openArchiveMembers(reader,baseline);}
   catch {reason='unsupported-stock-archive-projection';}
  }
  const stock=manifest(profile.stock,true,original,scopes);
  const uncertainties=[...(profile.uncertainties??[])], layers=[];
  if (effective.state!=='predicted') reason=effective.basis;
  if (!reason && effective.selectedLayer==='openrpf-mirror') {
   const same=effective.archiveSha256===baseline.archiveSha256;
   const matches=registry.projections.filter(p=>p.archiveSha256===effective.archiveSha256);
   let variant=same?profile.stock:null;
   if (!same && matches.length===1 && digest(matches[0].sha256)) variant=matches[0];
   if (!variant) reason='unverified-winning-archive-projection';
   else {
    try { selected=openArchiveMembers(reader,effective); }
    catch { reason='unsupported-winning-archive-projection'; }
    if (selected) {
     const allRows=manifest(variant,true,selected,scopes);
     if (!same && allRows.some(r=>!scopes.has(key(r)))) throw Error('Winning archive projection exceeds trusted role scope');
     const rows=allRows.filter(r=>scopes.has(key(r)));
     const layerRows=new Set(rows.map(key));
     for (const row of registry.scopes) if (!layerRows.has(key(row)))
      rows.push({...row,audio:null,unresolvedReason:'missing-winning-role'});
     layers.push({id:'openrpf-mirror',order:1,rows});
    }
   }
  }
  if (reason) {
   const unbounded=effective.state!=='predicted' || reason==='unverified-winning-archive-projection' || reason==='unsupported-winning-archive-projection';
   const affected=new Map((unbounded?[...stock,...registry.scopes]:registry.scopes).map(row=>[key(row),row]));
   for (const {modelHash,role} of affected.values()) uncertainties.push({modelHash,role,reason});
   layers.push({id:'unverified-mount',order:1,rows:registry.scopes.map(r=>({...r,audio:null}))});
  }

  const result=resolveEffectiveAudio({stock,layers,uncertainties});
  if (explicitVanilla) {
   const reference=resolveEffectiveAudio({stock});
   const references=new Map(reference.rows.map(row=>[key(row),row]));
   for (const row of result.rows) {
    const candidate=references.get(key(row));
    row.referenceClassification=candidate?.classification??'unknown';
    row.referenceSignature=candidate?.signature??null;
    if (row.classification==='unknown') continue;
    if (candidate?.classification==='stock' && candidate.signature===row.signature) continue;
    row.basis='active-audio-differs-from-vanilla-reference';
    row.classification='unknown';
    row.signature=null;
    row.selectedLayer=null;
    row.audio=null;
    row.dependencies=[];
   }
   result.referenceMount=baseline;
  }
  result.archiveMount=effective;
  result.watchFiles=[...watchFiles].sort();
  result.mountBasis='offline-bounded-archive-projection';
  result.fingerprint=hash(JSON.stringify([2,path.resolve(gameRoot),options.profile,pinned.sha256,baseline.fingerprint,effective.fingerprint,inventories,uncertainties]));
  return result;
 }
}

