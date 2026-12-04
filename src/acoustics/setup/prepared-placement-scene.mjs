
import path from 'node:path';
import {plainBytes,hash,safeTarget,requireSetup} from './setup-artifacts.mjs';
import {trianglePanel} from '../world/resource-scene02.mjs';
import {createSceneTileContext03,composeSceneUnion03} from '../world/scene-union03.mjs';
import {digest} from '../world/contracts.mjs';
import {createTile,coordinateSpace} from '../research/local-geometry.mjs';
import {acousticScene} from '../engine/contracts.mjs';

export function openPreparedPlacementScene(setup,{session,engine={}}={}) {
  const world=setup.receipt?.worldPlacements;
  requireSetup(setup.state==='Ready'&&world?.scope==='original-gen9-fixture'&&world.schema===1&&
    setup.receipt.liveMountObserved===false&&setup.receipt.nativeTakeoverAuthorized===false,
    'Ready offline fixture placement generation required');
  const artifacts=new Map(setup.receipt.artifacts.map(a=>[a.id,a]));
  requireSetup(Array.isArray(world.outputs)&&world.outputs.length<=32,'Bounded fixture placement output list required');
  const surfaces=[],materials={},bindings=[],placed=[],withheld=[];
  function read(artifact){
    requireSetup(artifact.target===artifact.id&&artifact.files.length===1,'Invalid prepared fixture artifact');
    const bytes=plainBytes(path.join(setup.payloadRoot,safeTarget(artifact.target)));
    requireSetup(bytes.length===artifact.bytes&&hash(bytes)===artifact.sha256,'Prepared fixture artifact changed');
    return bytes;
  }
  for(const {id,target} of world.outputs){
    try{
      const artifact=artifacts.get(target);
      requireSetup(artifact?.domain==='map'&&artifact.operation==='installed','Missing prepared fixture placement');
      const placement=JSON.parse(read(artifact));
      requireSetup(placement.schema===1&&placement.scope===world.scope&&placement.runtimeActivationVerified===false&&
        placement.liveMountObserved===false&&placement.instanceId===id,
        'Different prepared fixture placement identity');
      if(placement.state==='withheld'&&placement.worldPlacementVerified===false){
        withheld.push({id,reason:placement.reason,bounds:placement.unknownBounds??null});
        continue;
      }
      const shape=artifacts.get(placement.shape?.artifactId);
      requireSetup(placement.state==='placed'&&placement.worldPlacementVerified===true&&
        placement.coordinateSpace==='world'&&shape?.domain==='map'&&shape.sha256===placement.shape.sha256&&
        shape.key===placement.shape.key&&artifact.dependencies.length===1&&artifact.dependencies[0]===shape.id&&
        Array.isArray(placement.triangles)&&placement.triangles.length>0&&surfaces.length+placement.triangles.length<=128,
        'Unbound prepared fixture shape or surface budget');
      read(shape);
      const panels=placement.triangles.map((triangle,index)=>{
        const id='placement:'+digest([placement.instanceId,index]).slice(0,32),coefficients=world.materials[triangle.materialType];
        requireSetup(coefficients?.basis==='authored-assumption','Unbound fixture acoustic material');
        return {panel:trianglePanel(triangle,id),coefficients};
      });
      for(const {panel,coefficients} of panels){
        surfaces.push(panel);
        materials[panel.id]=coefficients;
      }
      placed.push({id:placement.instanceId,dependencyKey:artifact.key,sha256:artifact.sha256,bounds:placement.bounds});
      bindings.push({id:placement.instanceId,sha256:artifact.sha256});
    }catch(error){
      withheld.push({id,reason:'prepared-placement-integrity',detail:error.message});
    }
  }
  if(!surfaces.length||withheld.some(row=>!row.bounds))return {scene:null,metadata:null,placed,withheld};
  const missingRegions=withheld.map(row=>({id:'withheld:'+digest(row.id).slice(0,32),bounds:row.bounds,reason:'unverified-placement'}));
  const worldDigest=digest({generation:setup.generationId,placed,withheld});
  const tile=createTile({schemaVersion:1,id:'setup-placement:'+worldDigest.slice(0,36),coordinateSpace,timeUnit:'monotonic-ms',
    bounds:world.bounds,listenerAnchor:world.listenerAnchor,coverage:'complete-synthetic',surfaces,
    missingRegions,version:1,createdAt:0,validUntil:60000,build:'setup-original-gen9-placement',session,
    interior:'offline-original-gen9-fixture',dynamicEpoch:1});
  const context=createSceneTileContext03({tileId:'setup-placement',worldDigest,
    scene:acousticScene(tile,materials,{order:2,...engine}),sourceBindings:bindings,layout:'gen9-rsc7'});
  return {...composeSceneUnion03({contexts:[context],session,worldDigest,generation:1,listenerAnchor:world.listenerAnchor}),
    placed,withheld};
}

