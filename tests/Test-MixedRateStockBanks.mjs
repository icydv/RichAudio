import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {writeOriginalGameplayPackageStreet01} from './fixtures/StreetGameplayPackage01.mjs';
import {describeInstalledStockGraph} from '../src/acoustics/vehicle/installed-stock-registry.mjs';
import {StockVehicleSource,StockGrainVoice,prepareStockSource10,loadStockCatalogAssets,loadStockPlayerAssetIndex} from '../src/acoustics/vehicle/stock-source.mjs';

test('mixed-rate codec-0 streams retain independent native rates in graph, eager and indexed descriptors',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mixed-stock-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {config}=writeOriginalGameplayPackageStreet01(root,{fleet:true});
 const file=path.join(root,config.playerManifest);
 const manifest=JSON.parse(fs.readFileSync(file)),catalogue=JSON.parse(fs.readFileSync(path.join(root,config.catalog)));
 const bank=manifest.vehicles[1],vehicle=catalogue.Vehicles[1];
 const rates=[44100,48000,22000,22000,24001,24000];
 const slots=['engine_accel','exhaust_accel','engine_decel','exhaust_decel','engine_idle','exhaust_idle'];
 bank.graphSourceContract='installed-granular-graph-v1';manifest.vehicles=[bank];
 for(const [i,name] of slots.entries()){
  const [role,mode]=name.split('_'),asset=bank.layers[role][mode];
  asset.sampleRate=rates[i];asset.sourceFormat.sampleRate=rates[i];
  const stream=bank.streams.find(s=>s.name===name);stream.graphChannelIndex=i;stream.asset={...asset};
  vehicle.Sounds.EngineAccel.ChannelLinks[i].Stream.SampleRate=rates[i];
 }
 fs.writeFileSync(file,JSON.stringify(manifest));
 const graph=describeInstalledStockGraph(vehicle,'player');
 assert.ok(graph,'exact native-rate graph');
 assert.deepEqual(JSON.parse(graph.signature).map(stream=>stream[5]),rates);
 for(const load of [loadStockCatalogAssets,loadStockPlayerAssetIndex]){
  const actual=load(file).vehicles.get(bank.model);
  assert.deepEqual(slots.map(name=>{const [r,m]=name.split('_');return actual.layers[r][m].sampleRate;}),rates);
 }
 const loaded=loadStockCatalogAssets(file).vehicles.get(bank.model);
 const prepared=new StockVehicleSource(loaded,{preparation10:prepareStockSource10(loaded)});
 for(const [i,name] of slots.entries()){
  const [role,mode]=name.split('_'),asset=loaded.layers[role][mode];
  const quality=[22000,24001,44100].includes(rates[i])?'bandlimited':'linear';
  const expected=new StockGrainVoice(asset,{resampling:quality}),actual=prepared.voices[role][mode];
  const frames=Array.from({length:512},()=>expected.next(.48,330));
  assert.deepEqual(Array.from({length:512},()=>actual.next(.48,330)),frames,'normal prepared '+role+' '+mode+' requires '+quality);
 }
 vehicle.Sounds.EngineAccel.ChannelLinks[0].Stream.SampleRate=44101;
 assert.equal(describeInstalledStockGraph(vehicle,'player'),null);
 bank.layers.engine.accel.sourceFormat.sampleRate=48000;
 fs.writeFileSync(file,JSON.stringify(manifest));
 assert.throws(()=>loadStockCatalogAssets(file),/native source format/);
});
