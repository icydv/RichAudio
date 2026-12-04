import path from 'node:path';
import {contained} from '../../../tools/Compose-InstalledStockBanks.mjs';
import {resolveEffectiveAudio} from '../vehicle/effective-audio-selection.mjs';
import {installedRoleControls} from '../vehicle/installed-role-controls.mjs';
import {planInstalledBanks} from './installed-banks.mjs';
import {locateSetupParser} from './locate-installation.mjs';
import {convertMap,inConversionScratch,powershell} from './installed-converters.mjs';
import {converterRecipe,deriveInstalledBankQueue,selectInstalledBankWindow,streamPin,repo} from './installed-recipe.mjs';
import {inspectEnhancedArchiveMount} from '../vehicle/effective-archive-profile.mjs';
import {hash,jsonBytes,plainBytes,plainPath,readJson,digest,requireSetup} from './setup-artifacts.mjs';

const key=values=>hash(jsonBytes(values));
const parse=bytes=>JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));

function pinnedFile(base,spec) {
  requireSetup(digest(spec?.sha256),'Trusted setup metadata pin required');
  const file=plainPath(path.resolve(base,spec.path)),bytes=plainBytes(file);
  requireSetup(hash(bytes)===spec.sha256,'Setup metadata changed: '+path.basename(file));
  return {file,bytes,sha256:spec.sha256};
}

// One conversion can produce several independently addressable files. The
// content store requests only missing objects, so warm scans never decode.
function groupOutputs(cache,domain,prefix,input,recipe,inputRoots,convert) {
  return (name,selected,relative=name)=>({
    id:prefix+'/'+relative,domain,target:prefix+'/'+relative,operation:'installed',selected,
    inputSha256:key([input,name,recipe.sha256]),
    async materialize(){
      if(cache.current!==convert){cache.current=convert;cache.pending=inConversionScratch(recipe,inputRoots,convert);}
      const outputs=await cache.pending;
      requireSetup(outputs.has(name),'Installed converter omitted '+name);
      return outputs.get(name);
    }
  });
}

export async function planInstalledPreparation({config,gameRoot,profile,base,selectionContext,bankExpansion=0}) {
  const spec=config.installed;
  requireSetup(spec.schema===1 && Array.isArray(spec.maps) && spec.maps.length<=128,'Unsupported installed setup recipe');
  requireSetup(Boolean(spec.banks)!==Boolean(spec.queue),'Select one installed bank recipe');
  const catalog=pinnedFile(base,spec.catalog),queue=spec.queue&&pinnedFile(base,spec.queue);
  const catalogue=parse(catalog.bytes);
  let groups,bankQueue=null;
  if(spec.banks){
    const {initialGroups=32}=spec.banks;
    requireSetup(Number.isInteger(initialGroups)&&initialGroups>=2&&initialGroups<=4096&&Number.isInteger(bankExpansion)&&bankExpansion>=0,
      'Invalid installed setup bank count');
    const derived=deriveInstalledBankQueue(catalogue,spec.stockArchives,spec.banks);
    const {selected,remaining}=selectInstalledBankWindow(derived.groups,Math.min(4096,initialGroups+bankExpansion));
    const groupRow=({key,role,representative,aliases,archive,member,pcmBytes,additionalControlArchiveRoles})=>
      ({key,role,representative,aliases,archive,member,pcmBytes,additionalControlArchiveRoles});
    groups=selected;
    bankQueue={schema:1,referenceRoles:derived.references,initialGroups,expansion:bankExpansion,
      selected:selected.map(groupRow),remaining:remaining.map(groupRow),held:derived.held};
  }else groups=parse(queue.bytes).jobs;
  requireSetup(groups.length>0 && groups.length<=4096,'Bounded installed preparation queue required');
  const located=locateSetupParser({configuredRoot:spec.codeWalkerRoot?path.resolve(base,spec.codeWalkerRoot):undefined,
    expectedCoreSha256:spec.parser?.['CodeWalker.Core.dll']});
  requireSetup(located.state==='selected',located.reason);
  const codeWalkerRoot=plainPath(located.codeWalkerRoot),inputRoots=[gameRoot,codeWalkerRoot];
  const build=await streamPin(contained(gameRoot,'GTA5_Enhanced.exe'));
  const parser={};
  for(const name of ['CodeWalker.Core.dll','SharpDX.dll','SharpDX.Mathematics.dll']) {
    parser[name]=await streamPin(contained(codeWalkerRoot,name));
    requireSetup(spec.parser?.[name]===parser[name].sha256,'Installed parser differs: '+name);
  }
  const parserSha256=parser['CodeWalker.Core.dll'].sha256;
  requireSetup(build.sha256===spec.buildSha256 && build.sha256===catalogue.InputBinding.GameExecutableSHA256.toLowerCase() &&
    parserSha256===catalogue.InputBinding.CodeWalkerCoreSHA256.toLowerCase() && catalogue.ModsFolderResolutionEnabled===false &&
    catalogue.ParserErrorCount===0,'Pinned stock catalogue or installed build differs');
  const interpreters={node:await streamPin(process.execPath),powershell:await streamPin(powershell)};
  const recipe={sound:converterRecipe('sound'),map:converterRecipe('map')};
  const archives=new Map(),unsupported=[],artifacts=[],cache={};
  const outputs=(...args)=>groupOutputs(cache,...args);
  const watch=new Set([catalog.file,...(queue?[queue.file]:[]),powershell,process.execPath,contained(gameRoot,'GTA5_Enhanced.exe'),
    ...Object.keys(parser).map(name=>contained(codeWalkerRoot,name)),
    ...Object.values(recipe).flatMap(r=>r.files.map(([name])=>contained(repo,name)))]);
  const selectedScope=spec.selectedArchiveAudio?.archive;
  async function selectedArchive(name) {
    if(archives.has(name))return archives.get(name);
    requireSetup(digest(spec.stockArchives?.[name]),'Missing independent stock archive pin');
    const file=contained(gameRoot,name),physical=await streamPin(file);
    watch.add(file);
    // Vanilla can prepare stock reference files in an open installation.
    // Eligibility still requires evidence of the same effective sound.
    const verified=physical.sha256===spec.stockArchives[name];
    const scope=name===selectedScope?null:archives.get(selectedScope);
    const closed=scope?.verified&&scope.mount.state==='predicted'&&(scope.mount.basis==='closed-vanilla-archive'||scope.mount.selectedLayer==='openrpf-mirror')&&
      scope.mount.archiveSha256===scope.sha256&&scope.mount.observations.some(row=>row.path===name&&row.sha256===physical.sha256);
    let mount;
    if(closed){
      const {fingerprint,...scopeMount}=scope.mount;
      const selected={...scopeMount,logicalArchive:name,selectedPath:name,selectedLayer:'stock',archiveSha256:physical.sha256,
        basis:scopeMount.basis==='closed-vanilla-archive'?scopeMount.basis:'closed-stock-archive-with-identical-mirror'};
      mount={...selected,fingerprint:key(selected)};
    }else mount=inspectEnhancedArchiveMount({gameRoot,logicalArchive:name,expectedBuildSha256:build.sha256,
      profile:profile==='Vanilla'?'Automatic':profile,
      closedFiles:spec.closedFiles?.some(pin=>pin.path.toLowerCase()===name)?spec.closedFiles:undefined,watchFiles:watch});
    const supported=verified && mount.state==='predicted' && mount.archiveSha256===physical.sha256;
    const result={name,...physical,mount,verified,supported};
    archives.set(name,result);return result;
  }
  if(selectedScope)await selectedArchive(selectedScope);

  const runtime={catalog:'sources/catalog.json',catalogSha256:catalog.sha256,atlas:'sources/atlas.json',
    profiles:'sources/profiles.json',playerManifest:'sources/player/manifest.json',npcManifest:'sources/npc/manifest.json'};
  for(const [id,data] of [['catalog',catalog],['atlas',pinnedFile(base,spec.atlas)],['profiles',pinnedFile(base,spec.profiles)]]){
    watch.add(data.file);
    artifacts.push({id:'metadata-'+id,domain:'sound',target:runtime[id],operation:'copy',source:{path:data.file,sha256:data.sha256}});
  }
  const banks=await planInstalledBanks({groups,catalogue,catalog,inputRoots,build,parser,interpreters,recipe:recipe.sound,
    selectedArchive,outputs,bulk:Boolean(bankQueue)});
  let selectedAudio=null;
  if(spec.selectedArchiveAudio){
    const {planSelectedArchiveAudio}=await import('./selected-archive-audio.mjs');
    selectedAudio=await planSelectedArchiveAudio({config:spec.selectedArchiveAudio,gameRoot,codeWalkerRoot,parser,build,
      watch,archives,catalogue,groups,banks,runtime,profile,selectionContext});
    if(selectedAudio?.catalogueBytes){
      const metadata=artifacts.find(job=>job.id==='metadata-catalog');
      delete metadata.source;
      Object.assign(metadata,{operation:'installed',inputSha256:runtime.catalogSha256,materialize:async()=>selectedAudio.catalogueBytes});
    }
  }
  if(spec.sharedRoleRel||spec.sharedUpdateRel){
    const {createSharedRoleRelPlanner,createSharedUpdateRelPlanner}=await import('./shared-role-rel.mjs');
    async function selectedStockArchive(name){
      const current=await selectedArchive(name);
      if(!current.verified||current.supported||!selectedAudio?.unchangedArchives.has(name))return current;
      const {fingerprint,...selectedMount}=selectedAudio.identity.mount;
      if(!selectedMount.observations.some(row=>row.path===name&&row.sha256===current.sha256))return current;
      const mount={...selectedMount,logicalArchive:name,selectedPath:name,selectedLayer:'stock',archiveSha256:current.sha256,
        basis:'closed-stock-archive-with-verified-selected-audio'};
      const unchanged={...current,supported:true,mount:{...mount,fingerprint:key(mount)}};
      archives.set(name,unchanged);
      return unchanged;
    }
    const options={gameRoot,codeWalkerRoot,build,parser,watch,selectedArchive:selectedStockArchive,selectionContext};
    const inspectSharedRole=createSharedRoleRelPlanner({...options,scopes:spec.sharedRoleRel});
    const update=spec.sharedUpdateRel&&createSharedUpdateRelPlanner({...options,scope:spec.sharedUpdateRel,catalogue});
    const vehicles=new Map(catalogue.Vehicles.map(vehicle=>[parseInt(vehicle.ModelHash,16),vehicle]));
    const jobs=new Map(banks.artifacts.map(job=>[job.id,job])),restored=new Set(),held=new Map();
    const legacy=new Set((spec.sharedRoleRel??[]).map(scope=>scope.modelHash));
    const requested=new Set([...legacy,...(update?.models.keys()??[])]);
    for(const group of groups){
      if(!group.aliases.some(alias=>requested.has(alias.modelHash)))continue;
      const current=await selectedStockArchive(group.archive);
      if(!current.verified||!current.supported)continue;
      for(const alias of group.aliases){
        const id=group.role+':'+alias.modelHash,job=jobs.get('sources/'+group.role+'/controls/'+alias.modelHash);
        if(!requested.has(alias.modelHash)||!job||banks.proofs.has(id))continue;
        const vehicle=vehicles.get(alias.modelHash),control=installedRoleControls(vehicle,group.role);
        if(control.records.every(record=>record.SourceRel.toLowerCase().startsWith(group.archive+'/')))continue;
        const scope={group,vehicle,control};
        const evidence=await update?.inspect(scope)??(legacy.has(alias.modelHash)?await inspectSharedRole(scope):null);
        if(!evidence)continue;
        if(evidence.reason){held.set(id,evidence.reason);continue;}
        banks.artifacts.push(evidence.artifact);
        job.selected={modelHash:alias.modelHash,role:group.role,control:'installed-role-graph'};
        banks.proofs.set(id,{catalogSha256:runtime.catalogSha256,role:group.role,archive:group.archive,archiveSha256:current.sha256,
          entry:group.member,awcSha256:group.awcSha256,sourceModelHash:group.representative.modelHash,
          graphHash:control.records[3].Hash.toLowerCase(),sharedRel:evidence.proof});
        if(!bankQueue&&alias.modelHash===group.representative.modelHash){
          for(const stream of group.streams){
            const slot=stream.role.replace('-','_'),pcm=jobs.get('sources/'+group.role+'/'+alias.name+'/'+slot+'.f32');
            if(pcm)pcm.selected={modelHash:alias.modelHash,role:group.role,slot};
          }
        }
        restored.add(id);
      }
    }
    banks.uncertainties=banks.uncertainties.filter(row=>!restored.has(row.role+':'+row.modelHash)).map(row=>{
      const reason=held.get(row.role+':'+row.modelHash);
      return reason?{...row,reason}:row;
    });
    banks.unsupported=banks.unsupported.flatMap(line=>{
      const [id]=line.split(' ',1);
      if(restored.has(id))return [];
      return [held.has(id)?id+' '+held.get(id):line];
    });
  }
  artifacts.push(...banks.artifacts);unsupported.push(...banks.unsupported);
  for(const map of spec.maps) {
    requireSetup(map.member.startsWith(map.archive+'/') && map.member.endsWith('.ybn') && digest(map.memberSha256) &&
      Number.isInteger(map.chunks) && map.chunks>0 && map.chunks<=4096,'Invalid installed map scope');
    const current=await selectedArchive(map.archive);
    if(!current.supported&&!selectedAudio?.unchangedArchives?.has(map.archive))unsupported.push(map.member+' effective installed geometry held');
    if(!current.verified)continue;
    const output=outputs('map','map/'+map.memberSha256,[map,current.sha256,build.sha256,parser,interpreters],recipe.map,inputRoots,
      (scratch,workspace)=>convertMap(scratch,workspace,{gameRoot,codeWalkerRoot,map,archiveSha256:current.sha256,parserSha256}));
    artifacts.push(output('index.json'));
    for(let i=0;i<map.chunks;i++)artifacts.push(output('chunk-'+String(i).padStart(6,'0')+'.racmesh'));
  }
  const rows=resolveEffectiveAudio({stock:banks.stock,layers:selectedAudio?.layers??[],uncertainties:banks.uncertainties}).rows;
  for(const row of rows){
    const proof=banks.proofs.get(row.role+':'+row.modelHash);
    if(proof){
      row.installedGraphProof=proof;
      const archive=archives.get(proof.archive);
      row.selectedLayer=selectedAudio?.unchangedArchives.has(proof.archive)?'stock':archive.mount.selectedLayer;
      row.selectedArchive=selectedAudio?.unchangedArchives.has(proof.archive)?proof.archive:archive.mount.selectedPath;
    }else row.selectedLayer=null;
  }
  const identity={schema:1,build,parser,interpreters,catalogSha256:catalog.sha256,
    converters:{sound:converter.sound.sha256,map:converter.map.sha256},
    ...(spec.sharedRoleRel?{sharedRoleRel:spec.sharedRoleRel}:{}),
    ...(spec.sharedUpdateRel?{sharedUpdateRel:spec.sharedUpdateRel}:{}),
    ...(bankQueue?{bankQueue}:{queueSha256:queue.sha256}),archives:[...archives.values()],maps:spec.maps,
    scope:'bounded-catalogue-role-and-collision-members',liveMountObserved:false,
    nativeTakeoverAuthorized:false,...(spec.selectedArchiveAudio?{selectedArchiveAudio:selectedAudio?.identity??{scope:spec.selectedArchiveAudio}}:{})};
  const watched=[...watch].sort();
  return {identity,rows,artifacts,runtime:banks.haveRoleManifests?runtime:null,unsupported,prepareBanks:banks.prepareBanks,
    watchFiles:watched,
    inputBytes:build.bytes+catalog.bytes.length+(queue?.bytes.length??0)+[...archives.values(),...Object.values(parser),...Object.values(interpreters)].reduce((n,r)=>n+r.bytes,0)};
}
