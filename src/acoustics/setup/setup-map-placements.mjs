
import fs from 'node:fs';
import path from 'node:path';
import {plainBytes,plainPath,readJson,safeTarget,jsonBytes,hash,digest,requireSetup} from './setup-artifacts.mjs';
import {digest as identityDigest,bounds as regionBounds,identifier} from '../world/contracts.mjs';
import {cross,inBox} from '../research/local-geometry.mjs';
import {material} from '../engine/contracts.mjs';
import {trianglePanel} from '../world/resource-scene02.mjs';
import {decodeOriginalGen9Resource03,resourceImportLimits03} from '../world/resource-import03.mjs';
import {convertCollision,decodeChunk,encodeChunk} from '../world/collision-mesh.mjs';
import {replayEffectiveYtyp01,verifyPlacementArchetype01} from '../world/effective-world-identity01.mjs';
import {resolvePlacements,transformInstance} from '../world/placements.mjs';

const scope='original-gen9-fixture';
const shapePrefix='world/shapes/';
const placementPrefix='world/placements/';
const memberPattern=/^(?:[a-z0-9_.-]+\/)*[a-z0-9_.-]+\.rpf\/(?:[a-z0-9_.-]+\/)*[a-z0-9_-]+\.(ymap|ytyp|ybn)$/;
const hexHash=value=>'0x'+value.toString(16).padStart(8,'0');
const uint=value=>Number.isSafeInteger(value)&&value>=0&&value<=0xffffffff;
const ordinal=value=>Number.isSafeInteger(value)&&value>=0;
const pinOf=({member,sha256})=>({member,sha256});

function memberHash(member) {
  let value=0;
  for(const character of path.posix.basename(member,'.ybn')){
    value+=character.charCodeAt(0);
    value+=value<<10;
    value^=value>>>6;
  }
  value+=value<<3;
  value^=value>>>11;
  return (value+(value<<15))>>>0;
}

function recipe(files,watchFiles) {
  const entries=files.map(name=>{
    const file=plainPath(path.resolve(import.meta.dirname,name));
    watchFiles.add(file);
    return [name,hash(plainBytes(file))];
  });
  return identityDigest(entries);
}

function selectDefinition(types,archetype) {
  const candidates=types.filter(row=>row.data.archetypes.some(def=>def.nameHash===archetype));
  const definitionDigests=candidates.flatMap(row=>row.data.archetypes
    .filter(def=>def.nameHash===archetype).map(identityDigest));
  if(!candidates.length)return {reason:'archetype-missing',definitionDigests};
  const seen=new Set(),hasOrder=candidates.every(row=>{
    const key=row.archiveOrdinal+'/'+row.entryOrdinal;
    if(!ordinal(row.archiveOrdinal)||!ordinal(row.entryOrdinal)||seen.has(key))return false;
    seen.add(key);
    return true;
  });
  if(!hasOrder)
    return {reason:candidates.length>1?'ambiguous-archetype':'effective-archetype-unverified',
      candidates:candidates.map(pinOf),definitionDigests};
  const {archetypes}=replayEffectiveYtyp01({
    expectedMembers:candidates.map(row=>row.member),completePopulation:true,
    traversal:candidates.map(({member,sha256,archiveOrdinal,entryOrdinal})=>({member,sha256,archiveOrdinal,entryOrdinal})),
    projections:candidates.map(row=>({...pinOf(row),nameHash:'0x00000000',
      definitions:row.data.archetypes.map(def=>({hash:hexHash(def.nameHash),type:def.kind}))})),
  });
  const decision=archetypes.find(row=>row.hash===hexHash(archetype)),winner=decision.winner;
  const record=candidates.find(row=>row.member===winner.member).data.archetypes[winner.ordinal];
  return {decision,definition:{...winner,record,definitionSha256:identityDigest(record)},definitionDigests};
}

function meshJob(resource,recipeKey) {
  const target=shapePrefix+resource.id+'.racmesh';
  return {id:target,target,operation:'installed',domain:'map',
    inputSha256:identityDigest([pinOf(resource),resource.packetSha256,recipeKey]),
    materialize(){
      const mesh=convertCollision(resource.data);
      requireSetup(mesh.unknownRegions.length===0&&mesh.counts.triangles>0&&mesh.counts.triangles<=128,
        'Unsupported geometry in bounded original placement fixture');
      return encodeChunk(mesh.chunks.flatMap(chunk=>chunk.triangles));
    }};
}

const closeVector=(actual,expected)=>Array.isArray(expected)&&expected.length===3&&
  actual?.every((value,i)=>Number.isFinite(expected[i])&&Math.abs(value-expected[i])<=.0005);
const sameLandmarks=(triangles,proof)=>Array.isArray(proof)&&proof.length===triangles.length&&
  triangles.every((triangle,i)=>Array.isArray(proof[i]?.positions)&&proof[i].positions.length===3&&
    triangle.positions.every((vertex,k)=>closeVector(vertex,proof[i].positions[k]))&&closeVector(triangle.normal,proof[i].normal));

function panelFits(triangle,region) {
  const {center,normal,u,half}=trianglePanel(triangle,'placement-support');
  const v=cross(normal,u),extent=u.map((value,i)=>Math.abs(value)*half[0]+Math.abs(v[i])*half[1]);
  return inBox(center.map((value,i)=>value-extent[i]),region)&&inBox(center.map((value,i)=>value+extent[i]),region);
}

function place(placement,base,proof,dependency,region,materials) {
  const bytes=plainBytes(dependency),sha256=hash(bytes),triangles=decodeChunk(bytes,sha256);
  const {key}=readJson(path.join(path.dirname(dependency),'object.json'));
  const shape={artifactId:base.shapeId,key,sha256};
  if(!sameLandmarks(triangles,proof.triangles))
    return {...base,state:'withheld',reason:'coordinate-frame-landmarks-differ'};
  const placed=transformInstance(triangles,placement);
  const vertices=placed.flatMap(triangle=>triangle.positions);
  if(base.unknownBounds&&!vertices.every(vertex=>inBox(vertex,base.unknownBounds)))
    return {...base,state:'withheld',reason:'authored-extent-does-not-contain-shape',unknownBounds:null};
  if(placed.some(triangle=>!triangle.normal||!materials[triangle.materialType]||!panelFits(triangle,region)))
    return {...base,state:'withheld',reason:'finite-support-outside-reviewed-scope'};
  const bounds={min:[0,1,2].map(i=>Math.min(...vertices.map(p=>p[i]))),
    max:[0,1,2].map(i=>Math.max(...vertices.map(p=>p[i])))};
  return {...base,state:'placed',coordinateSpace:'world',shape,matrix:placement.matrix,bounds,triangles:placed};
}

export function planSetupMapPlacements(spec,{base,watchFiles}) {
  const limit=resourceImportLimits03.resources;
  requireSetup(spec?.schema===1&&spec.scope===scope&&digest(spec.parserSha256)&&
    [spec.resources,spec.instances,spec.frameEvidence].every(rows=>Array.isArray(rows)&&rows.length<=limit),
    'Bounded original Gen9 placement fixture required');
  const bounds=regionBounds(spec.bounds),listenerAnchor=spec.listenerAnchor;
  requireSetup(Array.isArray(listenerAnchor)&&listenerAnchor.length===3&&listenerAnchor.every(Number.isFinite)&&
    inBox(listenerAnchor,bounds),'Fixture listener must be within its bounded world scope');
  const materials=spec.materials;
  requireSetup(materials&&Object.keys(materials).length<=128&&Object.values(materials).every(row=>
    row?.basis==='authored-assumption'),'Explicit authored acoustic materials required');
  for(const row of Object.values(materials))material(row);
  let inputBytes=0;
  function read(pin) {
    const file=plainPath(path.join(base,safeTarget(pin.path)));
    requireSetup(fs.statSync(file).size<=4*1024*1024&&digest(pin.sha256),'Bounded fixture input pin required');
    watchFiles.add(file);
    const bytes=plainBytes(file);
    inputBytes+=bytes.length;
    requireSetup(hash(bytes)===pin.sha256,'Placement fixture input changed: '+pin.path);
    return JSON.parse(bytes.toString('utf8'));
  }
  const resources=new Map(),members=new Set();
  for(const row of spec.resources){
    const id=identifier(row.id),kind=memberPattern.exec(row.member)?.[1];
    safeTarget(row.member);
    requireSetup(kind&&!members.has(row.member)&&!resources.has(id),'Unique exact fixture member required');
    members.add(row.member);
    const {member,base64,packet}=read(row),bytes=Buffer.from(base64,'base64');
    requireSetup(member===row.member,'Fixture member differs from the declared selection');
    const sha256=hash(bytes);
    const {data}=decodeOriginalGen9Resource03({kind,sha256,bytes:bytes.length},packet,bytes,spec.parserSha256);
    resources.set(id,{...row,kind,sha256,data,packetSha256:row.sha256});
  }
  const types=[...resources.values()].filter(row=>row.kind==='ytyp');
  requireSetup(types.every(row=>row.data.unsupportedArchetypes===0&&Array.isArray(row.data.archetypes)&&
    row.data.archetypes.every(def=>uint(def.nameHash)&&uint(def.physicsDictionary)&&def.kind==='CBaseArchetypeDef')),
    'Fixture YTYP population includes unread definitions');
  const meshes=[...resources.values()].filter(row=>row.kind==='ybn')
    .map(row=>({...row,physicsDictionary:memberHash(row.member)}));
  const proofs=spec.frameEvidence.map(pin=>({proof:read(pin),sha256:pin.sha256}));
  const shapeRecipe=recipe(['../world/resource-import03.mjs','../world/collision-mesh.mjs','setup-map-placements.mjs'],watchFiles);
  const placementRecipe=recipe(['../world/effective-world-identity01.mjs','../world/placements.mjs',
    '../world/resource-scene02.mjs','../research/local-geometry.mjs','setup-map-placements.mjs'],watchFiles);
  const artifacts=meshes.map(resource=>meshJob(resource,shapeRecipe));
  const instances=new Set(),records=new Set(),outputs=[];
  for(const row of spec.instances){
    const id=identifier(row.id),target=placementPrefix+id+'.json',map=resources.get(row.map);
    const recordKey=row.map+'/'+identifier(row.entity);
    requireSetup(!instances.has(id)&&!records.has(recordKey),'Duplicate fixture placement or YMAP record');
    instances.add(id);records.add(recordKey);outputs.push({id,target});
    const report={schema:1,scope,instanceId:id,worldPlacementVerified:false,runtimeActivationVerified:false,liveMountObserved:false};
    let reason=null,selected=null,proof=null,placement=null;
    const record=map?.kind==='ymap'&&map.data.entities.find(entity=>entity.id===row.entity);
    if(!record)reason='ymap-record-missing';
    else{
      report.map={...pinOf(map),record};
      if(map.data.scripted!==false||map.data.parentHash!==0||map.data.unsupportedEntities!==0)
        reason='ordinary-static-ymap-required';
      else if(!uint(record.archetypeName)||record.archetypeName===0)reason='archetype-missing';
      else{
        selected=selectDefinition(types,record.archetypeName);
        reason=selected.reason;
        const extent=row.reviewedExtent;
        const collision=extent?.collision,shapeCandidates=meshes.filter(m=>m.physicsDictionary===collision?.physicsDictionary);
        if(extent?.ymapSha256===map.sha256&&extent.recordId===record.id&&digest(extent.definitionSha256)&&
          selected.definitionDigests.every(value=>value===extent.definitionSha256)&&
          memberPattern.exec(collision?.member)?.[1]==='ybn'&&digest(collision.sha256)&&
          collision.physicsDictionary===memberHash(collision.member)&&shapeCandidates.length<=1&&
          shapeCandidates.every(m=>m.member===collision.member&&m.sha256===collision.sha256)){
          const unknownBounds=regionBounds(extent.bounds);
          requireSetup(inBox(unknownBounds.min,bounds)&&inBox(unknownBounds.max,bounds),'Reviewed fixture extent outside world bounds');
          report.unknownBounds=unknownBounds;
        }
      }
    }
    if(selected?.candidates)report.candidates=selected.candidates;
    if(selected?.definition){
      const {decision,definition}=selected;
      report.definition=definition;
      report.precedence=decision.overwriteHistory;
      const exact=proofs.filter(({proof:p})=>p?.schema===1&&p.basis==='original-gen9-archetype-frame'&&
        p.coordinateSpace==='archetype-local'&&p.definition?.definitionSha256===definition.definitionSha256&&
        verifyPlacementArchetype01(decision,p.definition)==='same-effective-definition');
      if(exact.length!==1)
        reason=exact.length>1?'ambiguous-coordinate-frame-proof':'archetype-local-coordinate-proof-required';
      else{
        proof=exact[0];
        const collision=proof.proof.collision;
        const candidates=meshes.filter(m=>m.physicsDictionary===definition.record.physicsDictionary);
        const [mesh]=candidates;
        if(candidates.length>1)reason='ambiguous-collision-member';
        else if(!mesh||collision?.physicsDictionary!==mesh.physicsDictionary||
          mesh.member!==collision.member||mesh.sha256!==collision.sha256)reason='unverified-physics-dictionary-collision-member';
        else{
          report.collision={...pinOf(mesh),physicsDictionary:collision.physicsDictionary,frame:'archetype-local'};
          report.frameEvidenceSha256=proof.sha256;
          const resolved=resolvePlacements({entities:[{...record,id}],archetypes:[definition.record],
            bindings:[{archetypeHash:record.archetypeName,resourceId:mesh.id,basis:'verified-ytyp-collision-binding',
              physicsDictionary:collision.physicsDictionary,sourceSHA256:proof.sha256}],
            resources:[{id:mesh.id,coordinateSpace:'archetype-local',placementEvidence:'metadata-verified-local'}]});
          [placement]=resolved.placements;
          reason=resolved.unresolved[0]?.reason;
          if(placement)report.shapeId=shapePrefix+mesh.id+'.racmesh';
        }
      }
    }
    const dependencies=placement?[report.shapeId]:[];
    artifacts.push({id:target,target,domain:'map',operation:'installed',dependencies,
      inputSha256:identityDigest([placementRecipe,report,reason??null,bounds,Object.keys(materials).sort()]),
      materialize({dependencies:prepared}){
        if(!placement)return jsonBytes({...report,state:'withheld',reason});
        const result=place(placement,report,proof.proof,prepared.get(report.shapeId),bounds,materials);
        return jsonBytes({...result,worldPlacementVerified:result.state==='placed'});
      }});
  }
  return {artifacts,inputBytes,publication:{schema:1,scope,parserSha256:spec.parserSha256,bounds,listenerAnchor,materials,outputs}};
}

