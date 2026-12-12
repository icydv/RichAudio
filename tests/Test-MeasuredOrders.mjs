import test from 'node:test';
import assert from 'node:assert/strict';
import {reconstructMeasuredOrders} from '../src/acoustics/research/measured-orders.mjs';

const sampleRate=48000, tau=2*Math.PI, freq=160, n=14400;
const fixture=fn=>Float32Array.from({length:n},(_,i)=>fn(tau*freq*i/sampleRate));
const opts={sampleRate,referenceFrequencyHz:()=>240,orderRatio:2/3};
function rmsDiff(a,b) {
 let e=0,count=0;
 for(let i=2048;i<a.length-2048;i++) {
  e+=(a[i]-b[i])**2;count++;
 }
 return Math.sqrt(e/count);
}

test('keeps the signed phase of a tracked order and rejects an unrelated tone',()=>{
 const wanted=fixture(p=>-.3*Math.cos(p)+.17*Math.sin(p));
 const signal=fixture(p=>-.3*Math.cos(p)+.17*Math.sin(p)+.21*Math.sin(p*4));
 const result=reconstructMeasuredOrders(signal,opts);
 assert.equal(result.length,signal.length);
 assert.ok(rmsDiff(result,wanted)<.001);
});

test('reconstructs a requested harmonic without normalising the pressure',()=>{
 const wanted=fixture(p=>.063*Math.cos(3*p+.41));
 const result=reconstructMeasuredOrders(fixture(p=>.32*Math.sin(p)+.063*Math.cos(3*p+.41)),
  {...opts,orders:[3]});
 assert.ok(rmsDiff(result,wanted)<.001);
});

test('refuses an aliased order, repeated orders and non-finite PCM',()=>{
 const signal=fixture(p=>Math.sin(p));
 assert.throws(()=>reconstructMeasuredOrders(signal,{...opts,referenceFrequencyHz:()=>24000,orders:[2]}),RangeError);
 assert.throws(()=>reconstructMeasuredOrders(signal,{...opts,orders:[1,1]}),RangeError);
 signal[500]=NaN;
 assert.throws(()=>reconstructMeasuredOrders(signal,opts),RangeError);
});
