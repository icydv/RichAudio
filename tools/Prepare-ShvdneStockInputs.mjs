// Private data assembly after local decode and analysis. No runtime package
// configuration, loader dependency, or launch control is emitted.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {loadStockCatalogAssets,loadStockNpcAssets,stockRoles,stockModes} from '../src/acoustics/vehicle/stock-source.mjs';
import {loadInstalledStockRegistry} from '../src/acoustics/vehicle/installed-stock-registry.mjs';

const privateRoot=path.resolve(import.meta.dirname,'../.local');
const reviewedPlayers=new Map([
 ['bati',0xf9300cc5],['lectro',0x26321e67],['prototipo',0x7e8f677f],['schafter3',0xa774b5a6],
]);
const outputFiles={
 player:'sources/player/manifest.json',npc:'sources/npc/manifest.json',
 intervals:'sources/player/analysis-intervals.json',atlas:'sources/atlas.json',catalog:'sources/catalog.json',
};
const mib=1024*1024;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const check=(condition,message)=>{if(!condition)throw Error(message);};
const parse=bytes=>JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
const encode=value=>Buffer.from(JSON.stringify(value,null,2)+'\n');

function plain(file){
 const absolute=path.resolve(file);
 check(fs.realpathSync.native(absolute).toLowerCase()===absolute.toLowerCase(),'Linked stock source path refused');
 return absolute;
}

function readBound(pin,maximumBytes){
 check(typeof pin?.path==='string'&&/^[a-f0-9]{64}$/i.test(pin.sha256),'Explicit stock source path and digest required');
 const file=plain(pin.path),input=fs.openSync(file,'r');
 try{
  const stat=fs.fstatSync(input);
  check(stat.isFile()&&stat.size>0&&stat.size<=maximumBytes,'Stock source file exceeds its bound');
  const bytes=Buffer.alloc(stat.size);
  let at=0;
  while(at<bytes.length){
   const count=fs.readSync(input,bytes,at,bytes.length-at,null);
   check(count>0,'Stock source input was truncated');
   at+=count;
  }
  check(fs.fstatSync(input).size===stat.size&&hash(bytes)===pin.sha256.toLowerCase(),
   'Stock source input digest differs: '+path.basename(file));
  return {file,bytes};
 }finally{fs.closeSync(input);}
}

function verifyContexts(inputs,catalogSha256){
 const assets=loadStockCatalogAssets(inputs.player,{sustainAtlasFile:inputs.atlas});
 const npcAssets=loadStockNpcAssets(inputs.npc);
 const registry=loadInstalledStockRegistry({catalogFile:inputs.catalog,catalogSha256,assets,npcAssets});
 const contexts=[];
 for(const [model,modelHash] of reviewedPlayers){
  const selected=registry.resolve(modelHash,'player');
  check(selected.status==='available'&&selected.bank===assets.vehicles.get(model),'Exact reviewed player graph unavailable: '+model);
  contexts.push({model,modelHash,context:'player',basis:selected.basis});
 }
 const modelHash=reviewedPlayers.get('bati'),selected=registry.resolve(modelHash,'npc');
 check(selected.status==='available'&&selected.bank===npcAssets.vehicles.get('bati'),'Exact Bati NPC graph unavailable');
 contexts.push({model:'bati',modelHash,context:'npc',basis:selected.basis});
 return contexts;
}

export function prepareShvdneStockInputs(options){
 check(options?.schema===1&&typeof options.output==='string','Explicit source-only preparation schema and private output required');
 const output=path.resolve(options.output);
 check(output.toLowerCase().startsWith(privateRoot.toLowerCase()+path.sep)&&!fs.existsSync(output),'Fresh private output directory required');
 for(let ancestor=path.dirname(output);;ancestor=path.dirname(ancestor)){
  if(fs.existsSync(ancestor)){plain(ancestor);break;}
 }
 const {file:gameFile}=readBound(options.game,128*mib);
 check(path.basename(gameFile).toLowerCase()==='gta5_enhanced.exe','Exact Enhanced executable file required');
 const gameSha256=options.game.sha256.toLowerCase();
 const inputs=Object.fromEntries(Object.keys(outputFiles).map(key=>[key,readBound(options[key],key==='catalog'?128*mib:64*mib)]));
 check(inputs.intervals.file===path.join(path.dirname(inputs.player.file),'analysis-intervals.json'),'Pinned sibling player interval analysis required');
 const catalogSha256=options.catalog.sha256.toLowerCase(),catalog=parse(inputs.catalog.bytes);
 check(catalog.InputBinding?.GameExecutableSHA256?.toLowerCase()===gameSha256,'Catalogue executable binding differs');
 const player=parse(inputs.player.bytes),npc=parse(inputs.npc.bytes);
 check(Array.isArray(player.vehicles)&&player.vehicles.length===reviewedPlayers.size&&
  player.vehicles.every(bank=>reviewedPlayers.has(bank.model)&&bank.status==='decoded-six-source-layers'),'Complete reviewed player decode required');
 check(Array.isArray(npc.vehicles)&&npc.vehicles.length===1&&npc.vehicles[0].model==='bati'&&
  npc.vehicles[0].status==='decoded-four-source-layers'&&npc.gameExecutableSha256?.toLowerCase()===gameSha256,'Complete installed Bati NPC decode required');

 const payload=new Map();
 for(const [context,manifest,modes] of [['player',player,stockModes],['npc',npc,['idle','accel']]]){
  const base=path.dirname(inputs[context].file);
  delete manifest.privateRoot;
  for(const bank of manifest.vehicles){
   check(Array.isArray(bank.streams)&&bank.streams.length===stockRoles.length*modes.length,'Exact decoded stream set required');
   for(const role of stockRoles)for(const mode of modes){
    const layer=bank.layers?.[role]?.[mode];
    check(typeof layer?.file==='string'&&/^(?:[\w-]+\/)*[\w-]+\.f32$/.test(layer.file),'Bounded relative PCM asset required');
    const target='sources/'+context+'/'+layer.file;
    const expected=layer.sha256?.toLowerCase();
    if(payload.has(target))check(hash(payload.get(target))===expected,'Conflicting PCM asset bindings');
    else payload.set(target,readBound({path:path.join(base,layer.file),sha256:layer.sha256},12*mib).bytes);
    delete layer.wavFile;
   }
   for(const stream of bank.streams)if(stream.asset)delete stream.asset.wavFile;
  }
 }
 verifyContexts(Object.fromEntries(Object.entries(inputs).map(([key,value])=>[key,value.file])),catalogSha256);
 payload.set(outputFiles.player,encode(player));
 payload.set(outputFiles.npc,encode(npc));
 for(const key of ['intervals','atlas','catalog'])payload.set(outputFiles[key],inputs[key].bytes);

 fs.mkdirSync(path.dirname(output),{recursive:true});
 plain(path.dirname(output));
 fs.mkdirSync(output);
 const bindings=[];
 for(const [file,bytes] of payload){
  const target=path.join(output,file),targetHash=hash(bytes);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  plain(path.dirname(target));
  fs.writeFileSync(target,bytes,{flag:'wx'});
  check(hash(fs.readFileSync(target))===targetHash,'Staged stock input digest differs');
  bindings.push({file,sha256:targetHash,bytes:bytes.length});
 }
 // Publish the receipt only after the existing readers accept the copied data.
 const staged=Object.fromEntries(Object.entries(outputFiles).map(([key,file])=>[key,path.join(output,file)]));
 const contexts=verifyContexts(staged,catalogSha256);
 const receipt=path.join(output,'source-inputs.json');
 const summary={
  schema:1,kind:'RichAudioShvdneStockInputs01',gameExecutableSha256:gameSha256,catalogSha256,
  playerManifest:outputFiles.player,npcManifest:outputFiles.npc,analysisIntervals:outputFiles.intervals,
  atlas:outputFiles.atlas,catalog:outputFiles.catalog,contexts,runtimeSelectionObserved:false,
  inputSha256:Object.fromEntries(Object.keys(outputFiles).map(key=>[key,options[key].sha256.toLowerCase()])),
  bindings,
 };
 const bytes=encode(summary);
 fs.writeFileSync(receipt,bytes,{flag:'wx'});
 return {receipt,sha256:hash(bytes),contexts};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const args=process.argv.slice(2);
 if(args.length!==2||args[0]!=='--inputs')throw Error('Supply --inputs <private source preparation JSON>');
 console.log(JSON.stringify(prepareShvdneStockInputs(parse(fs.readFileSync(args[1])))));
}
