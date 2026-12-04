import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validatePlayerIndexPack10} from '../src/acoustics/vehicle/indexed-player-pcm10.mjs';

// Only assets named by both views of an authenticated role library may leave
// the startup hash list. Their digests remain in that library and the installer.
function canonical(name) {
  if(typeof name!=='string'||!name.split('/').every(s=>/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(s)))
    throw Error('Invalid stock package path: '+name);
  return name;
}

function bindingMap(rows) {
  const result=new Map(),folded=new Set();
  for(const {file,sha256} of rows){
    canonical(file);
    if(folded.has(file.toLowerCase()))throw Error('Duplicate stock package path: '+file);
    if(!/^[a-f0-9]{64}$/i.test(sha256))throw Error('Invalid stock package digest: '+file);
    folded.add(file.toLowerCase());
    result.set(file,sha256.toLowerCase());
  }
  return result;
}

export function rolePcmBindings(root,manifest) {
  if(manifest.stockPcmBindingMode!=='role-manifests-01'||manifest.fleetPlayerResidency!==true||
    manifest.fleetSourceAdmission!=='prepared-only'||manifest.vehicleSourcePolicy!=='catalogue-fleet-01')
    throw Error('Indexed PCM requires exact role manifests and bounded fleet residency');
  const pins=bindingMap(manifest.bindings),files=new Map();
  for(const role of ['player','npc']){
    const file=canonical(manifest[role+'Manifest']),dir=path.posix.dirname(file);
    if(dir!=='sources/'+role)throw Error('Invalid stock role manifest path: '+file);
    const absolute=path.join(root,file);
    if(!fs.realpathSync(absolute).startsWith(fs.realpathSync(path.resolve(root))+path.sep))throw Error('Stock role manifest path escaped');
    const bytes=fs.readFileSync(absolute);
    if(createHash('sha256').update(bytes).digest('hex')!==pins.get(file))throw Error('Role manifest digest mismatch: '+file);
    const library=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
    if(library.playerIndex!==undefined){
      if(role!=='player')throw Error('Player index pack must be bound to the player role');
      const pack=validatePlayerIndexPack10(library),body=dir+'/'+canonical(pack.file);
      files.set(body.toLowerCase(),{file:body,sha256:pack.sha256,bytes:pack.bytes});
    }
    for(const bank of library.vehicles){
      const layers=Object.values(bank.layers).flatMap(Object.values);
      const layerFiles=new Map();
      function identity(asset){
        const relative=canonical(asset.file);
        if(!relative.endsWith('.f32')||!Number.isSafeInteger(asset.frames)||asset.frames<=0||
          !/^[0-9a-f]{64}$/i.test(asset.sha256))throw Error('Invalid stock PCM descriptor: '+relative);
        return {file:dir+'/'+relative,sha256:asset.sha256.toLowerCase(),bytes:asset.frames*4};
      }
      for(const asset of layers){
        const entry=identity(asset),prior=files.get(entry.file.toLowerCase());
        if(prior&&(prior.file!==entry.file||prior.sha256!==entry.sha256||prior.bytes!==entry.bytes))throw Error('Conflicting PCM binding: '+entry.file);
        files.set(entry.file.toLowerCase(),entry);
        layerFiles.set(entry.file,entry);
      }
      const streams=new Set();
      for(const {asset} of bank.streams){
        const entry=identity(asset),layer=layerFiles.get(entry.file);
        if(layer?.sha256!==entry.sha256||layer.bytes!==entry.bytes)throw Error('Stream/layer PCM binding differs: '+entry.file);
        streams.add(entry.file);
      }
      if(streams.size!==layerFiles.size)throw Error('Stream/layer PCM inventory differs');
    }
  }
  const realRoot=fs.realpathSync(root);
  for(const entry of files.values()){
    const expected=path.resolve(realRoot,entry.file);
    if(fs.realpathSync(expected)!==expected)throw Error('Linked PCM package path: '+entry.file);
    const stat=fs.statSync(expected);
    if(!stat.isFile()||stat.size!==entry.bytes)throw Error('PCM frame extent differs: '+entry.file);
  }
  return [...files.values()];
}

export function compactRolePcmBindings(root,manifest) {
  const pins=bindingMap(manifest.bindings);
  const samples=rolePcmBindings(root,manifest);
  for(const pin of samples)if(pins.get(pin.file)!==pin.sha256)throw Error('PCM inventory differs: '+pin.file);
  const deferred=new Set(samples.map(p=>p.file));
  return {...manifest,bindings:manifest.bindings.filter(p=>!deferred.has(p.file))};
}

export function expandRolePcmBindings(root,manifest) {
  const samples=rolePcmBindings(root,manifest);
  const bindings=[...manifest.bindings,...samples.map(({file,sha256})=>({file,sha256}))];
  bindingMap(bindings);
  return {...manifest,bindings};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const manifest=path.resolve(process.argv[2]), data=JSON.parse(fs.readFileSync(manifest,'utf8').replace(/^\uFEFF/,''));
  if(process.argv[3]!==undefined&&process.argv[3]!=='--expand')throw Error('Unknown PCM inventory operation');
  const convert=process.argv[3]==='--expand'?expandRolePcmBindings:compactRolePcmBindings;
  console.log(JSON.stringify(convert(path.dirname(manifest),data).bindings));
}

