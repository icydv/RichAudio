import {composeInstalledRoleManifest} from '../../../tools/Compose-InstalledStockBanks.mjs';
import {validateQueue} from '../../../tools/Run-InstalledStockDecodeWaves.mjs';
import {describeInstalledStockGraph} from '../vehicle/installed-stock-registry.mjs';
import {installedRoleControls,installedRoleControlsSha256} from '../vehicle/installed-role-controls.mjs';
import {decodeBankWave,decodeRole,inConversionScratch} from './installed-converters.mjs';
import {jsonBytes,hash,readJson,requireSetup} from './setup-artifacts.mjs';

const slots=['engine_accel','exhaust_accel','engine_decel','exhaust_decel','engine_idle','exhaust_idle'];
const identity=(role,modelHash)=>role+':'+modelHash;

function orderedSlots(group) {
  return slots.map((id,index)=>{
    const stream=group.streams.find(s=>s.index===index);
    if(!stream){requireSetup(group.role==='npc'&&[2,3].includes(index),'Missing installed stream');return {id,unused:true};}
    requireSetup(stream.role.replace('-','_')===id && stream.awcSha256===group.awcSha256,'Unbound queue stream');
    return {id,path:group.member,sha256:group.awcSha256,streamId:stream.stream,rate:stream.sampleRate,frames:stream.frames,codec:stream.codec};
  });
}

export async function planInstalledBanks({groups,catalogue,catalog,inputRoots,build,parser,interpreters,recipe,selectedArchive,outputs,bulk=false}) {
  validateQueue(bulk?groups.map(g=>({...g,aliases:[g.representative]})):groups);
  const models=new Map(catalogue.Vehicles.map(v=>[parseInt(v.ModelHash,16),v]));
  const manifests={player:[],npc:[]},stock=[],artifacts=[],unsupported=[],uncertainties=[],proofs=new Map();
  const bankArtifacts=[],waveItems=new Map();
  for(const group of groups){
    const {role,representative,archive,member,awcSha256}=group,prefix='sources/'+role;
    if(archive.includes('.rpf/')){
      // The direct batch needs a physically staged and verified nested archive.
      // Keep other independently resolved roles in this generation usable.
      unsupported.push(group.key+' nested audio archive not staged');
      for(const alias of group.aliases){
        stock.push({model:alias.name,modelHash:alias.modelHash,role,audio:null});
        uncertainties.push({modelHash:alias.modelHash,role,reason:'nested-archive-input-unverified'});
      }
      continue;
    }
    const current=await selectedArchive(archive),layers=orderedSlots(group),sourceModelHash=representative.modelHash;
    if(bulk)requireSetup(current.verified,'Pinned installed sound archive differs: '+archive);
    const bankProof={catalogSha256:catalog.sha256,role,archive,archiveSha256:current.sha256,entry:member,awcSha256,sourceModelHash};
    for(const alias of group.aliases){
      const modelHash=alias.modelHash,vehicle=models.get(modelHash),graph=describeInstalledStockGraph(vehicle,role);
      requireSetup(vehicle?.Model===alias.name&&graph?.archive===archive&&graph.entry===member&&graph.awcSha256===awcSha256,
        'Pinned bank alias differs from selected catalogue graph');
      const controls=installedRoleControls(vehicle,role);
      const control={id:'installed-role-graph',path:controls.records[3].SourceRel,sha256:installedRoleControlsSha256(vehicle,role)};
      stock.push({modelHash,model:vehicle.Model,role,audio:{recipe:'granular',controls:[control],slots:layers}});
      let reason;
      if(!current.verified)reason='stock-archive-content-differs';
      else if(!current.supported)reason=current.mount.basis==='whole-archive-mirror'?'modified-archive-graph-unverified':current.mount.basis;
      else if(!controls.records.every(r=>r.SourceRel.toLowerCase().startsWith(archive+'/')))reason='additional-role-rel-archive-unverified';
      if(reason){uncertainties.push({modelHash,role,reason});unsupported.push(identity(role,modelHash)+' '+reason);}
      else proofs.set(identity(role,modelHash),{...bankProof,graphHash:controls.records[3].Hash.toLowerCase()});
      if(current.verified)artifacts.push({id:prefix+'/controls/'+modelHash,domain:'sound',operation:'installed',
        target:prefix+'/controls/'+modelHash+'.json',inputSha256:control.sha256,
        selected:reason?undefined:{modelHash,role,control:control.id},materialize:async()=>jsonBytes(controls)});
    }
    if(!current.verified)continue;
    if(bulk){
      const id=prefix+'/banks/'+sourceModelHash+'/bank.json';
      manifests[role].push(id);
      const partNames=['preparation.json',...layers.filter(s=>!s.unused).map(s=>s.id+'.f32')];
      bankArtifacts.push({id,domain:'sound',target:id,operation:'installed',installedBank:{role,sourceModelHash},partNames,
        inputSha256:hash(jsonBytes([bankProof,group.signature,group.streams,parser,interpreters,recipe.sha256]))});
      waveItems.set(id,{id,group,archiveSha256:current.sha256});
      continue;
    }
    const output=outputs('sound',prefix,[bankProof,group,parser,interpreters],recipe,inputRoots,(scratch,workspace)=>
      decodeRole(scratch,workspace,{gameRoot:inputRoots[0],codeWalkerRoot:inputRoots[1],catalogFile:catalog.file,
        catalogSha256:catalog.sha256,buildSha256:build.sha256,group,archiveSha256:current.sha256}));
    const manifest=output('manifest.json',undefined,'banks/'+sourceModelHash+'.json');
    manifests[role].push(manifest.id);
    artifacts.push(manifest,output('preparation.json',undefined,'proofs/'+sourceModelHash+'.json'));
    for(const slot of layers.filter(s=>!s.unused)){
      artifacts.push(output(representative.name+'/'+slot.id+'.f32',proofs.has(identity(role,sourceModelHash))?
        {modelHash:sourceModelHash,role,slot:slot.id}:undefined));
    }
  }
  artifacts.push(...bankArtifacts);
  for(const [role,parts] of Object.entries(manifests)){
    if(!parts.length)continue;
    requireSetup(parts.length<=2048,'Indexed role bank count exceeds manifest capacity');
    const dependencies=parts.sort(),target='sources/'+role+'/manifest.json';
    artifacts.push({id:target,domain:'sound',target,operation:'installed',dependencies,
      inputSha256:hash(jsonBytes(['verified-role-manifest',role,recipe.sha256])),
      materialize:async ({dependencies:files})=>jsonBytes(composeInstalledRoleManifest(dependencies.map(id=>readJson(files.get(id))),role))});
  }
  const prepareBanks=bulk?(ids,beforeJob,accept,scratchParent)=>inConversionScratch(recipe,inputRoots,(scratch,workspace)=>
    decodeBankWave(scratch,workspace,{gameRoot:inputRoots[0],codeWalkerRoot:inputRoots[1],catalogFile:catalog.file,
      catalogSha256:catalog.sha256,buildSha256:build.sha256,items:ids.map(id=>waveItems.get(id)),beforeJob,accept}),scratchParent):null;
  return {stock,artifacts,unsupported,uncertainties,proofs,prepareBanks,haveRoleManifests:Boolean(manifests.player.length&&manifests.npc.length)};
}
