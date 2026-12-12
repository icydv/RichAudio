import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readRetainedCollision} from '../src/acoustics/world/retained-collision.mjs';
import {sha256, encodeChunk} from '../src/acoustics/world/collision-mesh.mjs';

function example(){
 const files=new Map();
 function put(name,object){
  const bytes=Buffer.isBuffer(object)?object:Buffer.from(JSON.stringify(object));
  files.set(name,bytes);
  return sha256(bytes);
 }
 const archive='pack',entry='pack/example.ybn',source=sha256(Buffer.from('source')),physical=sha256(Buffer.from('parent'));
 const data=encodeChunk([{positions:[[1,0,2],[2,0,2],[1,1,2]],node:0,polygon:0,materialSlot:0,materialType:1,data1:1,data2:0}]);
 const chunk={id:0,count:1,file:'chunk-000000.racmesh',bytes:data.length,sha256:put('chunk-000000.racmesh',data)};
 const index={source:{archive,entry,sha256:source},chunks:[chunk],counts:{triangles:1},unknownRegions:[]};
 const indexHash=put('index.json',index);
 const parser=sha256(Buffer.from('parser'));
 const receipt={ArchiveVerification:'sha256-before-after',Entry:entry,Archive:archive,ArchiveUnchanged:true,SourceSHA256:source,BeforeSHA256:physical,AfterSHA256:physical,
  ParserSHA256:parser,Result:{indexSHA256:indexHash}};
 const result={IndexPath:'index.json',IndexSHA256:indexHash,ReceiptPath:'receipt.json',ReceiptSHA256:put('receipt.json',receipt),ArchiveSHA256:physical};
 const row={Id:'fixture',EntryPath:entry,PhysicalArchive:archive,Result:result};
 const reads=[];
 const run=()=>readRetainedCollision(row,{parser,read:name=>{reads.push(name);return files.get(name);}});
 return {row,result,receipt,index,chunk,run,put,files,reads};
}
test('verifies each physical member without opening archive provenance',()=>{
 const x=example(),a=x.run();
 assert.equal(a.index.counts.triangles,1);
 assert.deepEqual(x.reads,['index.json','receipt.json','chunk-000000.racmesh']);
 assert.equal(a.activation,'unobserved');
 x.row.PotentialResult=x.row.Result;x.row.Result=null;
 assert.equal(x.run().activation,'unobserved');
});
test('rejects changed content, source substitution, and path escapes',()=>{
 for(const file of ['index.json','receipt.json','chunk-000000.racmesh']){
  const x=example();x.files.get(file)[0]^=1;assert.throws(x.run,/digest/);
 }
 const x=example();x.receipt.Entry='other';x.result.ReceiptSHA256=x.put('receipt.json',x.receipt);
 assert.throws(x.run,/binding/);
 const y=example();y.chunk.file='../chunk-000000.racmesh';
 y.receipt.Result.indexSHA256=y.result.IndexSHA256=y.put('index.json',y.index);
 y.result.ReceiptSHA256=y.put('receipt.json',y.receipt);
 assert.throws(y.run,/chunk/);assert.equal(y.reads.length,2);
});

test('requires the original conversion chain for an upgraded index',()=>{
 const x=example();
 const base=x.result.IndexSHA256;
 x.receipt.Result.index='index.json';
 x.result.ReceiptSHA256=x.put('receipt.json',x.receipt);
 x.result.IndexPath='revised.json';
 x.result.IndexSHA256=x.put('revised.json',{...x.index,revision:2});
 assert.throws(x.run,/derivation/);
 x.index.analyticDerivation01={revision:'native-indexed-affine-compact-v1',archiveDecoded:false,
  baseIndexPath:'index.json',baseIndexSHA256:base,nativeSourceSHA256:x.index.source.sha256};
 x.result.IndexSHA256=x.put('revised.json',x.index);
 assert.equal(x.run().conversionIndexMatches,false);
 x.files.get('index.json')[0]^=1;
 assert.throws(x.run,/digest/);
});

test('requires matching native supports when the revised file moved',()=>{
 const x=example();
 const original=x.result.IndexSHA256;
 x.receipt.Result.index='index.json';
 x.result.ReceiptSHA256=x.put('receipt.json',x.receipt);
 x.result.IndexPath='new/index.json';
 x.index.analyticDerivation01={revision:'native-indexed-affine-compact-v1',archiveDecoded:false,
  baseIndexPath:'index.json',baseIndexSHA256:original,nativeSourceSHA256:x.index.source.sha256};
 x.result.IndexSHA256=x.put('new/index.json',x.index);
 assert.throws(x.run,/native supports/);
 x.index.nativeSupportBounds01={revision:'native-indexed-surface-points-v1',
  nativeSourceSHA256:x.index.source.sha256,chunkSHA256:[x.chunk.sha256]};
 x.result.IndexSHA256=x.put('new/index.json',x.index);
 x.files.set(path.join('new',x.chunk.file),x.files.get(x.chunk.file));
 assert.equal(x.run().conversionIndexMatches,false);
});
