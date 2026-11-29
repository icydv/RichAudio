import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {identity} from '../src/acoustics/world/collision-mesh.mjs';

const converter=fileURLToPath(new URL('../src/acoustics/world/convert-collision.mjs',import.meta.url));
const exporter=fileURLToPath(new URL('../tools/Export-InstalledCollision.ps1',import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const quote=value=>"'"+value.replaceAll("'","''")+"'";

function raw(label,offset){
 return {schema:1,kind:'CodeWalkerYbnMesh',
  source:{archive:'authored.rpf',entry:'authored.rpf/'+label+'.ybn',sha256:label.repeat(64),
   coordinateSpace:'resource-root',placement:'unresolved-static-vs-archetype-local'},
  nodes:[{id:'n0',parent:null,type:'BoundGeometry',transform:identity,center:[offset,0,0],
   vertices:[[0,0,0],[1,0,0],[0,1,0],[2,0,0]],
   materials:[{type:7,data1:7,data2:0}],
   polygons:[{family:'Triangle',indices:[0,1,2],materialSlot:0},{family:'Sphere',indices:[3],radius:.25,materialSlot:0}]}]};
}
function run(file,args,stderrPattern){
 const task=spawnSync(file,args,{encoding:'utf8',windowsHide:true,timeout:12000});
 assert.ifError(task.error);
 assert.equal(task.status,0,task.stdout+'\n'+task.stderr);
 if(stderrPattern)assert.match(task.stderr,stderrPattern);
 return JSON.parse(task.stdout);
}
function sameArtifact(before,after){
 assert.equal(after.resourceId,before.resourceId);
 assert.equal(after.indexSHA256,before.indexSHA256);
 assert.deepEqual({...after,index:path.basename(after.index)},{...before,index:path.basename(before.index)});
 const index=fs.readFileSync(before.index);
 assert.deepEqual(fs.readFileSync(after.index),index);
 assert.equal(sha(index),after.indexSHA256);
 for(const chunk of JSON.parse(index).chunks){
  const first=fs.readFileSync(path.join(path.dirname(before.index),chunk.file));
  const second=fs.readFileSync(path.join(path.dirname(after.index),chunk.file));
  assert.deepEqual(second,first);
  assert.equal(sha(second),chunk.sha256);
 }
}

test('one owned WinPS converter preserves individual bytes and isolates a malformed middle resource',
 {skip:process.platform!=='win32'||!process.env.WINDIR},t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'RichAudio-batch-export-'));
 t.after(()=>{
  const own=fs.realpathSync(root);
  assert.equal(path.dirname(own),fs.realpathSync(os.tmpdir()));
  assert(path.basename(own).startsWith('RichAudio-batch-export-'));
  fs.rmSync(own,{recursive:true,force:true});
 });
 const legacy=path.join(root,'.local','legacy'),batch=path.join(root,'.local','batch');
 fs.mkdirSync(legacy,{recursive:true});
 fs.mkdirSync(batch);
 const names=['a','b','c'].map(label=>label.repeat(24)+'.normalized.json');
 fs.writeFileSync(path.join(batch,names[0]),JSON.stringify(raw('a',0)));
 fs.writeFileSync(path.join(batch,names[1]),'{"schema":1,');
 fs.writeFileSync(path.join(batch,names[2]),JSON.stringify(raw('c',64)));
 const before=[0,2].map(index=>run(process.execPath,[converter,path.join(batch,names[index]),legacy]));

 // Exercise only these private transport functions from the actual exporter.
 // The test does not load a parser, open an archive, or enter a game folder.
 const define=[
  "$ErrorActionPreference='Stop'",
  "$tokens=$null; $errors=$null",
  "$tree=[Management.Automation.Language.Parser]::ParseFile("+quote(exporter)+",[ref]$tokens,[ref]$errors)",
  "if($errors){throw 'Exporter AST invalid'}",
  "foreach($name in 'Start-CollisionConverterBatch','Invoke-CollisionConverterBatch','Read-CollisionConverterReply','Close-CollisionConverterBatch'){",
  " $fn=$tree.Find({param($node)$node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name},$true)",
  " if(!$fn){throw ('Batch transport helper missing: '+$name)}",
  " . ([ScriptBlock]::Create($fn.Extent.Text))",
  "}",
  "$worker=Start-CollisionConverterBatch "+quote(process.execPath)+" "+quote(converter)+" "+quote(batch),
  "$names=@("+names.map(quote).join(',')+")",
  "$completed=$false",
  "try{",
  " $results=@(for($seq=0;$seq -lt $names.Count;$seq++){ Invoke-CollisionConverterBatch $worker $seq $names[$seq] })",
  " $id=$worker.Id",
  " $completed=$true",
  "}finally{Close-CollisionConverterBatch $worker $completed}",
  "[ordered]@{pid=$id;results=$results}|ConvertTo-Json -Depth 20 -Compress",
 ].join('\n');
 const powershell=path.join(process.env.WINDIR,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const actual=run(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(define,'utf16le').toString('base64')]);
 assert(Number.isInteger(actual.pid)&&actual.pid>0);
 assert.deepEqual(actual.results.map(row=>[row.id,row.ok]),[[0,true],[1,false],[2,true]]);
 assert.equal(actual.results[1].result,undefined);
 sameArtifact(before[0],actual.results[0].result);
 sameArtifact(before[1],actual.results[2].result);
 assert.equal(fs.readdirSync(batch,{withFileTypes:true}).filter(item=>item.isDirectory()).length,2);
});

test('the opt-in collision pool merges oversized serial entries in input order with exact output and isolated failures',
 {skip:process.platform!=='win32'||!process.env.WINDIR},t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'RichAudio-pool-export-'));
 t.after(()=>{
  const own=fs.realpathSync(root);
  assert.equal(path.dirname(own),fs.realpathSync(os.tmpdir()));
  assert(path.basename(own).startsWith('RichAudio-pool-export-'));
  fs.rmSync(own,{recursive:true,force:true});
 });
 const legacy=path.join(root,'.local','legacy'),pool=path.join(root,'.local','pool');
 fs.mkdirSync(legacy,{recursive:true});
 fs.mkdirSync(pool);
 const labels=['a','b','c','d','e','f','0'];
 const names=labels.map(label=>label.repeat(24)+'.normalized.json');
 const malformed=new Set([2,4]);
 const oversized=new Set([1,4]);
 const before=labels.map((label,index)=>{
  const input=path.join(pool,names[index]);
  const body=malformed.has(index)?'a malformed normalizer':JSON.stringify(raw(label,index*16));
  fs.writeFileSync(input,body+(oversized.has(index)?' '.repeat(4*2**20):''));
  return malformed.has(index)?null:run(process.execPath,[converter,input,legacy]);
 });
 const lengths=names.map(name=>fs.statSync(path.join(pool,name)).size);
 const failedClose=path.join(root,'converter-failed-close.mjs');
 fs.writeFileSync(failedClose,[
  "import {createInterface} from 'node:readline';",
  "const lines=createInterface({input:process.stdin,crlfDelay:Infinity});",
  "const reply=id=>console.log(JSON.stringify({id,ok:true,result:{resourceId:'a'.repeat(24),indexSHA256:'b'.repeat(64)}}));",
  "if(process.argv[2]==='--batch-pool'){for await(const line of lines)JSON.parse(line).forEach((_,id)=>reply(id));}",
  "else{for await(const line of lines)reply(JSON.parse(line).id);process.exitCode=41;}",
 ].join('\n'));
 const define=[
  "$ErrorActionPreference='Stop'",
  "$tokens=$null; $errors=$null",
  "$tree=[Management.Automation.Language.Parser]::ParseFile("+quote(exporter)+",[ref]$tokens,[ref]$errors)",
  "if($errors){throw 'Exporter AST invalid'}",
  "foreach($name in 'Start-CollisionConverterBatch','Read-CollisionConverterReply','Close-CollisionConverterBatch','Invoke-CollisionConverterBatch','Get-CollisionConverterPoolOrdinals','Invoke-CollisionConverterPool','Invoke-StagedCollisionConversion'){",
  " $fn=$tree.Find({param($node)$node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name},$true)",
  " if(!$fn){throw ('Collision pool helper missing: '+$name)}",
  " . ([ScriptBlock]::Create($fn.Extent.Text))",
  "}",
  "$plans=@((@(Get-CollisionConverterPoolOrdinals @(1,1)) -join ','),(@(Get-CollisionConverterPoolOrdinals @(1)) -join ','),(@(Get-CollisionConverterPoolOrdinals @(1,4194305)) -join ','),(@(Get-CollisionConverterPoolOrdinals @(1,4194305,4194304)) -join ','),(@(Get-CollisionConverterPoolOrdinals @(1,1,402653183)) -join ','))",
  "$names=@("+names.map(quote).join(',')+")",
  "$lengths=@("+lengths.join(',')+")",
  "$results=@(Invoke-StagedCollisionConversion "+quote(process.execPath)+" "+quote(converter)+" "+quote(pool)+" $names $lengths)",
  "$aborted=[Collections.Generic.List[object]]::new()",
  "$closeError=$null",
  "try { Invoke-StagedCollisionConversion "+quote(process.execPath)+" "+quote(failedClose)+" "+quote(pool)+" $names $lengths | ForEach-Object {$aborted.Add($_)} }",
  "catch { $closeError=$_.Exception.Message }",
  "[ordered]@{plans=$plans;results=$results;aborted=$aborted.Count;closeError=$closeError}|ConvertTo-Json -Depth 20 -Compress",
 ].join('\n');
 const powershell=path.join(process.env.WINDIR,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const rejected=spawnSync(process.execPath,[converter,'--batch-pool',pool],{
  input:JSON.stringify([names[0],names[0]]),encoding:'utf8',windowsHide:true,timeout:12000,
 });
 assert.ifError(rejected.error);
 assert.equal(rejected.status,1);
 assert.equal(rejected.stdout,'');
 assert.match(rejected.stderr,/resource list bound or duplicate/);
 assert.equal(fs.readdirSync(pool).length,names.length);
 const actual=run(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(define,'utf16le').toString('base64')],/collisionPool01\|5\|4/);
 assert.deepEqual(actual.plans,['0,1','','','0,2','']);
 assert.deepEqual(actual.results.map(row=>[row.id,row.ok]),[[0,true],[1,true],[2,false],[3,true],[4,false],[5,true],[6,true]]);
 assert.equal(actual.results[2].result,undefined);
 assert.equal(actual.results[4].result,undefined);
 assert.equal(actual.aborted,0);
 assert.match(actual.closeError,/converter exited unsuccessfully/);
 for(const reply of actual.results.filter(row=>row.ok))sameArtifact(before[reply.id],reply.result);
 assert.equal(fs.readdirSync(pool,{withFileTypes:true}).filter(item=>item.isDirectory()).length,5);
});
