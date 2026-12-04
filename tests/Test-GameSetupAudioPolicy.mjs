import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {writeOriginalGameplayPackageStreet01} from './fixtures/StreetGameplayPackage01.mjs';
import {loadStockCatalogAssets,loadStockNpcAssets} from '../src/acoustics/vehicle/stock-source.mjs';
import {loadInstalledStockRegistry} from '../src/acoustics/vehicle/installed-stock-registry.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const slots=['engine_accel','exhaust_accel','engine_decel','exhaust_decel','engine_idle','exhaust_idle'];
const modelHash=0xf9300cc5;
function fixture(t){
 const payloadRoot=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'ra-policy-')));
 t.after(()=>fs.rmSync(payloadRoot,{recursive:true,force:true}));
 const {config}=writeOriginalGameplayPackageStreet01(payloadRoot,{fleet:true});
 const file=name=>path.join(payloadRoot,name);
 const gain=Buffer.from(JSON.stringify({schema:1,kind:'RichAudioAuthoredGranularControls',engineGain:.5,exhaustGain:.25}));
 const controls=[{id:'engine-exhaust-gains',path:'control.json',sha256:sha(gain)}];
 fs.writeFileSync(file('control.json'),gain);
 const assets=loadStockCatalogAssets(file(config.playerManifest)),npcAssets=loadStockNpcAssets(file(config.npcManifest));
 const bank=assets.vehicles.get('bati');
 const audio={recipe:'granular',controls,slots:slots.map(id=>{
  const [role,mode]=id.split('_'),layer=bank.layers[role][mode];
  return {id,path:layer.file,sha256:layer.sha256,streamId:parseInt(bank.streams.find(s=>s.name===id).hash,16),
   rate:layer.sampleRate,frames:layer.frames,codec:layer.sourceFormat.codec};
 })};
 const signature=sha(JSON.stringify(['player','granular',controls.map(c=>[c.id,c.sha256]),audio.slots.map(s=>[s.id,s.sha256,s.streamId,s.rate,s.frames,s.codec])]));
 const row={modelHash,model:'bati',role:'player',classification:'custom',signature,stockSignature:'f'.repeat(64),audio};
 const artifacts=[{operation:'copy',source:{path:'control.json',sha256:sha(gain)},selected:{modelHash,role:'player',control:controls[0].id},target:'control.json',sha256:sha(gain)}];
 const registry=(rows,policy,receipts=artifacts,expectedBuildSha256)=>loadInstalledStockRegistry({catalogFile:file(config.catalog),catalogSha256:config.catalogSha256,assets,npcAssets,
  gameSetup:{policy,payloadRoot,expectedBuildSha256,receipt:{rows,artifacts:receipts}}});
 return {registry,row,config,artifacts};
}

test('a verified catalogue bank cannot bypass a missing selected role',t=>{
 const {registry}=fixture(t),r=registry([],'follow-game');
 assert.equal(r.resolve(modelHash,'player').status,'unavailable');
 assert.throws(()=>r.createSource(modelHash,'player'));
 assert.deepEqual(r.fleetPreparationPairs(),[]);
});

test('reject prepared catalogue and PCM from another game build before admitting any bank',t=>{
 const {registry,row,artifacts,config}=fixture(t);
 assert.equal(registry([row],'follow-game',artifacts,config.gameSha256).resolve(modelHash,'player').status,'available');
 assert.throws(()=>registry([row],'follow-game',artifacts,'0'.repeat(64)),/different game build/);
});

test('an add-on sharing a verified stock bank keeps its own model and fresh playback cursor',t=>{
 const {registry,row,artifacts}=fixture(t),addon=0x1234ab89;
 const donor={...row,classification:'stock',stockSignature:row.signature,stockDonorModelHash:modelHash};
 const alias={...donor,modelHash:addon,model:'authored_addon'};
 const bindings=[...artifacts,...artifacts.map(a=>({...a,selected:{...a.selected,modelHash:addon}}))];
 const r=registry([donor,alias],'stock-only',bindings),first=r.createSource(modelHash,'player'),second=r.createSource(addon,'player');
 assert.equal(r.resolve(addon,'player').modelHash,addon);
 assert.equal(r.resolve(addon,'npc').status,'unavailable');
 assert.equal(first.vehicle,second.vehicle);
 const ctl={operatingPoint:.4,load:.7,running:true,lift:false};
 const start=[new Float32Array(512),new Float32Array(512)],repeat=start.map(a=>new Float32Array(a.length));
 first.renderInto(ctl,...start);first.renderInto(ctl,...repeat);
 assert.equal(second.frame,0);assert.equal(first.frame,1024);
 second.renderInto(ctl,...repeat);
 assert(start[0].some(x=>x!==0));assert.deepEqual(start,repeat);
});

test('both policies require ordered PCM and supported controls; stock-only withholds a genuine custom role',t=>{
 const {registry,row}=fixture(t);
 const r=registry([row],'follow-game');
 assert.equal(r.resolve(modelHash,'player').status,'available');
 assert.equal(r.resolve(modelHash,'npc').status,'unavailable');
 assert.equal(r.resolve(modelHash,'player').selection.engineGain,.5);
 assert.equal(r.resolve(modelHash,'player').selection.exhaustGain,.25);
 assert.deepEqual(r.fleetPreparationPairs(),[{model:modelHash,context:'player'}]);
 assert.equal(registry([row],'stock-only').resolve(modelHash,'player').status,'unavailable');
 const altered=structuredClone(row);altered.audio.slots[2].streamId=altered.audio.slots[0].streamId;
 assert.equal(registry([altered],'follow-game').resolve(modelHash,'player').status,'unavailable');
 const fakeStock={...row,classification:'stock'};
 assert.equal(registry([fakeStock],'stock-only').resolve(modelHash,'player').status,'unavailable');
 assert.throws(()=>registry([row],'automatic'));
});
