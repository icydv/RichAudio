import test from 'node:test';
import assert from 'node:assert/strict';
import {ArrivalHistory} from '../src/acoustics/streaming/arrival-history.mjs';
import {splitBands} from '../src/acoustics/engine/renderer.mjs';

const empty=()=>new Float32Array(512);
function path(delay,order=0,pan=0,bands=[1,1,1]){
 return {order,pan,bands,delay:delay/48000,id:String(order),arrivalDirection:[0,1,0]};
}
test('time of flight, direction and independent signed stems survive wraparound',()=>{
 const s=new ArrivalHistory([1,.5]);
 const direct=path(96,0,-1),echo=path(1536,1,1),second=path(1760,2,1);
 const output=[];
 for(let i=0;i<55;i++){
  const a=empty(),b=empty();
  if(i===2||i===41){a[180]=.5;b[180]=-.25;}
  const r=s.next([a,b],[[direct,echo,second],[direct,echo,second]]);
  if(!i)assert.equal(r,null);
  else output.push(r);
 }
 const impulses=(order,side)=>output.flatMap((r,i)=>Array.from(r[order]).flatMap((v,k)=>
  k%2===side&&Math.abs(v)>1e-6?[[i*512+(k>>1),v]]:[]));
 for(const [order,d,side] of [[0,96,0],[1,1536,1],[2,1760,1]]){
  const got=impulses(order,side);
  assert.deepEqual(got.map(([k])=>k),[1204+d,21172+d]);
  for(const [,v] of got)assert.ok(Math.abs(v-.375)<1e-6);
  assert.equal(impulses(order,1-side).length,0);
 }
});
test('withdrawal empties all flights and a geometry loss leaves only already emitted arrivals',()=>{
 const s=new ArrivalHistory([1]),out=[];
 for(let i=0;i<16;i++){
  const x=empty();if(i===2||i===9)x[50]=1;
  if(i===10)s.clear();
  const r=s.next([x],[i<4||i>=6?[path(1600,1,1)]:[]]);
  if(r)out.push(...r[1]);
 }
 assert.equal(out.filter(x=>Math.abs(x)>1e-6).length,1);
 assert.ok(Math.abs(out[(1074+1600)*2+1]-1)<1e-6);
});
test('streaming bands match the existing renderer and changes taper continuously',()=>{
 const x=empty();x[250]=.7;const [low]=splitBands(x);
 const s=new ArrivalHistory([1]);
 const paths=[[path(40,0,1,[1,0,0])]];
 s.next([empty()],paths);s.next([x],paths);
 const result=s.next([empty()],paths)[0];
 for(let i=0;i<470;i++)assert.ok(Math.abs(result[2*(i+40)+1]-low[i])<1e-6);
 const dc=empty().fill(.4),line=new ArrivalHistory([1]),samples=[];
 for(let i=0;i<12;i++){
  const r=line.next([dc],[i>=3&&i<8?[path(100,1,1)]:[]]);
  if(r)for(let j=1;j<1024;j+=2)samples.push(r[1][j]);
 }
 assert.ok(Math.max(...samples)>.39);
 assert.ok(Math.max(...samples.slice(1).map((x,i)=>Math.abs(x-samples[i])))<.005);
});

test('a late arrival does not lend its deadline to unrelated samples in a packet',()=>{
 const s=new ArrivalHistory([1]);
 const impulse=empty();impulse[511]=1;
 const paths=[[path(65,0,1)]];
 s.next([impulse],paths,250);
 s.next([empty()],paths,260);
 const r=s.next([empty()],paths,270);
 assert.equal(r.deadline,250);
 assert.equal(r.sliceStarts.length,16);
 assert.equal(r.sliceStarts[0],Infinity);
 // Sample 511 + 65 arrives at frame 64 of the next block. The last
 // nonzero sample of each group must still be inside its original lease.
 assert.ok(r.sliceStarts[2]<=250-1/48);
 assert.ok(r.sliceStarts[2]>=250-32/48);
 assert.equal(r.sliceStarts[15],Infinity);
});
