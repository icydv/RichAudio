// Check the complete composed index against both the baseline and exact source
// proofs. Index-only opening does not make the fleet's PCM startup resident.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {loadStockNpcAssetIndex,loadStockPlayerAssetIndex} from '../src/acoustics/vehicle/stock-source.mjs';
import {loadInstalledStockRegistry} from '../src/acoustics/vehicle/installed-stock-registry.mjs';

const read=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const sha=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
function registry(root,config){
 const resolve=name=>path.resolve(root,name);
 const assets=loadStockPlayerAssetIndex(resolve(config.playerManifest),{sustainAtlasFile:resolve(config.atlas)});
 const npcAssets=loadStockNpcAssetIndex(resolve(config.npcManifest));
 return loadInstalledStockRegistry({catalogFile:resolve(config.catalog),catalogSha256:config.catalogSha256,assets,npcAssets});
}
export function checkInstalledStockStage({baseRoot,base,output,result,proofs}){
 const old=registry(baseRoot,base),next=registry(output,result);
 const catalog=read(path.resolve(baseRoot,base.catalog));
 assert.equal(catalog.Vehicles.length,next.modelCount);
 const claims=new Map();
 for(const proof of proofs)for(const alias of proof.aliases){
  const key=proof.context+':'+alias.modelHash;assert.ok(!claims.has(key),'conflicting exact source claim');
  claims.set(key,proof);
 }
 const counts={player:{prior:0,added:0,total:0},npc:{prior:0,added:0,total:0}};
 for(const v of catalog.Vehicles){
  const model=parseInt(v.ModelHash,16);
  for(const role of ['player','npc']){
   const previous=old.resolve(model,role),current=next.resolve(model,role),claim=claims.get(role+':'+model);
   if(previous.status==='available'){
    assert.ok(!claim,'known role re-claimed');assert.equal(current.status,'available');
    assert.equal(previous.bank.model,current.bank.model);assert.deepEqual(previous.bank.provenance,current.bank.provenance);
    counts[role].prior++;
   }else if(claim){
    assert.equal(current.status,'available');assert.equal(current.bank.model,claim.model);
    assert.equal(current.bank.provenance.awcSha256.toLowerCase(),claim.awcSha256.toLowerCase());
    counts[role].added++;
   }else assert.equal(current.status,'unavailable','unexpected unproven role coverage');
   if(current.status==='available')counts[role].total++;
  }
 }
 assert.equal(counts.player.added+counts.npc.added,claims.size);
 return {models:catalog.Vehicles.length,groups:proofs.length,counts,playerManifestSha256:sha(path.resolve(output,result.playerManifest)),
  npcManifestSha256:sha(path.resolve(output,result.npcManifest)),catalogueSha256:base.catalogSha256,runtimeSelectionObserved:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const file=path.resolve(process.argv[2]),stage=read(file);
 assert.equal(sha(stage.baseline.file),stage.baseline.sha256);assert.equal(sha(stage.playable.file),stage.playable.sha256);
 const proofs=stage.sourceProofs.map(pin=>{assert.equal(sha(pin.file),pin.sha256);return read(pin.file);});
 console.log(JSON.stringify(checkInstalledStockStage({baseRoot:path.dirname(stage.baseline.file),base:read(stage.baseline.file),
  output:path.dirname(stage.playable.file),result:read(stage.playable.file),proofs}),null,2));
}
