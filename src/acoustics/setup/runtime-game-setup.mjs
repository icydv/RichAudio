import path from 'node:path';
import {createHash} from 'node:crypto';
import {plainBytes,safeTarget} from './setup-artifacts.mjs';
import {validatePlayerIndexPack10} from '../vehicle/indexed-player-pcm10.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

export async function openRuntimeGameSetup(root,config){
 if(config.gameSetup===undefined)return null;
 if(config.gameSetup?.launcher!=='setup/launcher.json'||Object.keys(config.gameSetup).length!==1||
    config.vehicleSourcePolicy!=='catalogue-fleet-01'||config.powertrainVoice||config.authoredFiniteSources||
    config.x80ExhaustPopManifest)throw Error('Normal catalogue fleet with a bound setup launcher required');
 const name=config.gameSetup.launcher,pin=config.bindings?.find(b=>b.file===name);
 const bytes=plainBytes(path.join(root,name));
 if(!pin||hash(bytes)!==pin.sha256.toLowerCase())throw Error('Bound setup launcher changed');
 const launcher=JSON.parse(bytes);
 if(launcher.schema!==1||!Array.isArray(launcher.files))throw Error('Unsupported setup launcher');
 const cfg='setup/config.json',file=path.join(root,cfg),binding=launcher.files.find(p=>p.file===cfg);
 if(!binding||hash(plainBytes(file))!==binding.sha256.toLowerCase())throw Error('Bound setup configuration changed');
 const gameRoot=path.dirname(config.gameExecutable);
 const store=launcher.store??path.join(process.env.LOCALAPPDATA,'RichAudio','GameSetup',hash(Buffer.from(path.resolve(gameRoot).toUpperCase(),'utf8')));
 if(!path.isAbsolute(store))throw Error('Absolute installation setup store required');
 let policy='follow-game';
 try{
  const data=JSON.parse(plainBytes(path.join(store,'audio-source-policy.json')));
  if(data?.schema!==1||!['follow-game','stock-only'].includes(data.audioSourcePolicy))throw Error('Unknown requested audio source policy');
  policy=data.audioSourcePolicy;
 }catch(error){if(error.code!=='ENOENT')throw error;}
 const {acquireGameSetupIndex}=await import('./game-setup.mjs');
 const setup=await acquireGameSetupIndex({configFile:file,store,profile:launcher.profile??'Automatic',policy,gameRoot});
 if(setup?.state!=='Ready'||setup.policy!==policy||!setup.receipt?.runtime)throw Error('Ready matching sound setup required');
 const runtime=setup.receipt.runtime,targets=new Map(setup.receipt.artifacts.flatMap(a=>a.files.map(f=>[f.target,f])));
 const opened={},measured=new Set();
 let metadataBytesVerified=0;
 function metadata(relative){
  const member=targets.get(relative);
  if(!member)throw Error('Unbound setup metadata '+relative);
  const data=plainBytes(path.join(setup.payloadRoot,relative));
  if(data.length!==member.bytes||hash(data)!==member.sha256)throw Error('Changed setup metadata '+relative);
  measured.add(relative);metadataBytesVerified+=data.length;
  return data;
 }
 for(const field of ['catalog','atlas','profiles','playerManifest','npcManifest']){
  const relative=safeTarget(runtime[field]);
  const bytes=metadata(relative);
  if(field==='catalog'&&targets.get(relative).sha256!==runtime.catalogSha256)throw Error('Selected catalogue pin differs');
  if(field==='playerManifest'||field==='npcManifest'){
   const manifest=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
   if(!Array.isArray(manifest.vehicles)||!manifest.vehicles.length||manifest.vehicles.length>2048)throw Error('Unsupported prepared role manifest');
   const directory=path.posix.dirname(relative);
   if(field==='playerManifest'){
    opened.playerManifestSha256=targets.get(relative).sha256;
    if(manifest.playerIndex!==undefined){
     const pack=validatePlayerIndexPack10(manifest),pin=targets.get(path.posix.join(directory,pack.file));
     if(pin?.sha256!==pack.sha256||pin.bytes!==pack.bytes)throw Error('Unbound prepared player index body');
    }
   }
   for(const bank of manifest.vehicles){
    for(const role of ['engine','exhaust'])for(const layer of Object.values(bank.layers[role])){
     const pcm=safeTarget(layer.file.replaceAll('\\','/')),member=targets.get(path.posix.join(directory,pcm));
     if(!member||member.bytes!==layer.frames*4||member.sha256!==layer.sha256.toLowerCase())throw Error('Unbound prepared layer '+pcm);
    }
   }
   if(field==='playerManifest'&&manifest.playerIndex===undefined&&manifest.vehicles.some(v=>v.graphSourceContract!=='installed-granular-graph-v1'))metadata(path.posix.join(directory,'analysis-intervals.json'));
  }
  opened[field]=path.join(setup.payloadRoot,relative);
 }
 return {...setup,expectedBuildSha256:config.gameSha256,opened:{...opened,catalogSha256:runtime.catalogSha256},audioIndex:{metadataFiles:measured.size,
  metadataBytesVerified,preparedPcmBytesReadDuringIndexAcquisition:0}};
}
