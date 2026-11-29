// Authored, decoder-shaped inputs for the production stock readers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {prepareShvdneStockInputs} from '../tools/Prepare-ShvdneStockInputs.mjs';
import {writeOriginalGameplayPackageStreet01} from './fixtures/StreetGameplayPackage01.mjs';

const local=path.resolve(import.meta.dirname,'../.local');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const json=file=>JSON.parse(fs.readFileSync(file));
const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value));

function fixture(t){
 fs.mkdirSync(local,{recursive:true});
 const root=fs.mkdtempSync(path.join(local,'shvdne-stock-inputs-'));
 t.after(()=>{
  assert.equal(path.dirname(fs.realpathSync(root)).toLowerCase(),fs.realpathSync(local).toLowerCase());
  fs.rmSync(root,{recursive:true});
 });
 const input=path.join(root,'input');
 const gamePath=path.join(root,'GTA5_Enhanced.exe');
 fs.writeFileSync(gamePath,'authored executable identity, never executed');
 const gameHash=digest(fs.readFileSync(gamePath));
 const {config}=writeOriginalGameplayPackageStreet01(input,{fleet:true,gameHash});
 const playerFile=path.join(input,config.playerManifest);
 const npcFile=path.join(input,config.npcManifest);
 const atlasFile=path.join(input,config.atlas);
 const intervalsFile=path.join(input,'analysis-intervals.json');
 const catalogFile=path.join(input,config.catalog);
 const player=json(playerFile),npc=json(npcFile),atlas=json(atlasFile),intervals=json(intervalsFile),catalog=json(catalogFile);
 const [bati,extra]=player.vehicles;
 const [batiGraph,extraGraph]=catalog.Vehicles;
 player.vehicles=[bati];
 catalog.Vehicles=[batiGraph];
 // Author three further exact bank/graph pairs using the same known fixture
 // asset bytes. Distinct vehicle banks may reference equal PCM content.
 for(const [model,hash] of [['lectro','26321e67'],['prototipo','7e8f677f'],['schafter3','a774b5a6']]){
  const bank=structuredClone(extra),vehicle=structuredClone(extraGraph);
  bank.model=model;
  bank.provenance={...bank.provenance,entry:model+'.awc',awcSha256:digest(model)};
  vehicle.Model=model;
  vehicle.ModelHash=hash;
  for(const channel of vehicle.Sounds.EngineAccel.ChannelLinks){
   channel.AwcSHA256=bank.provenance.awcSha256;
   channel.Candidates[0].Path=bank.provenance.entry;
  }
  player.vehicles.push(bank);
  catalog.Vehicles.push(vehicle);
  for(const document of [atlas,intervals]){
   document.streams.push(...document.streams.filter(row=>row.model==='original_second').map(row=>({...row,model})));
  }
 }
 for(const document of [atlas,intervals])document.streams=document.streams.filter(row=>row.model!=='original_second');
 for(const bank of [...player.vehicles,...npc.vehicles]){
  bank.status=bank.audioContext==='npc'?'decoded-four-source-layers':'decoded-six-source-layers';
  for(const layer of Object.values(bank.layers).flatMap(Object.values))layer.wavFile='not-retained.wav';
  for(const stream of bank.streams)stream.asset.wavFile='not-retained.wav';
 }
 write(playerFile,player);write(npcFile,npc);write(atlasFile,atlas);write(intervalsFile,intervals);write(catalogFile,catalog);
 const bind=file=>({path:file,sha256:digest(fs.readFileSync(file))});
 return {root,input,bind,options:{
  schema:1,output:path.join(root,'prepared'),game:bind(gamePath),catalog:bind(catalogFile),
  player:bind(playerFile),npc:bind(npcFile),intervals:bind(intervalsFile),atlas:bind(atlasFile),
 }};
}

test('a source-only input set verifies all reviewed contexts and rewalks the staged closure',t=>{
 const {options}=fixture(t);
 const summary=prepareShvdneStockInputs(options);
 const receipt=json(summary.receipt);
 assert.equal(receipt.kind,'RichAudioShvdneStockInputs01');
 assert.equal(receipt.runtimeSelectionObserved,false);
 assert.deepEqual(receipt.contexts.map(row=>[row.model,row.context]),[
  ['bati','player'],['lectro','player'],['prototipo','player'],['schafter3','player'],['bati','npc'],
 ]);
 assert.deepEqual(fs.readdirSync(options.output).sort(),['source-inputs.json','sources']);
 for(const row of receipt.bindings)
  assert.equal(digest(fs.readFileSync(path.join(options.output,row.file))),row.sha256);
 const player=json(path.join(options.output,receipt.playerManifest));
 assert.equal(player.privateRoot,undefined);
 assert.ok(player.vehicles.every(bank=>bank.streams.every(stream=>stream.asset.wavFile===undefined)));
 assert.equal(fs.existsSync(path.join(options.output,'sources/player/not-retained.wav')),false);
 assert.throws(()=>prepareShvdneStockInputs(options),/fresh private output/i);
});

test('independent input pins and exact NPC graph are required before materializing any output',t=>{
 const {options,bind}=fixture(t);
 assert.throws(()=>prepareShvdneStockInputs({...options,intervals:{...options.intervals,sha256:'0'.repeat(64)}}),/digest/);
 assert.equal(fs.existsSync(options.output),false);
 const catalogue=json(options.catalog.path);
 catalogue.Vehicles[0].Sounds.EngineAccelNPC.ChannelLinks[0].Candidates[0].SourceArchive='other.rpf';
 write(options.catalog.path,catalogue);
 assert.throws(()=>prepareShvdneStockInputs({...options,catalog:bind(options.catalog.path)}),/Bati NPC/);
 assert.equal(fs.existsSync(options.output),false);
});

test('incomplete decoder output is not a preparation receipt',t=>{
 const {options,bind}=fixture(t);
 const player=json(options.player.path);
 player.vehicles[0].status='partial';
 write(options.player.path,player);
 assert.throws(()=>prepareShvdneStockInputs({...options,player:bind(options.player.path)}),/complete reviewed player/i);
 assert.equal(fs.existsSync(options.output),false);
});
