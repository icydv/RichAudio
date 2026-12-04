import fs from 'node:fs';
import path from 'node:path';
import {digest,hash,jsonBytes,mkdir,plainBytes,requireSetup} from './setup-artifacts.mjs';
import {atomicWriteJson01} from '../world/atomic-publication01.mjs';

export const fileIdentity=info=>`${info.dev}/${info.ino}`;
// Metadata can invalidate a published result cheaply. Only the content scan
// can establish fresh byte identity during preparation or explicit verification.
function stamp(file) {
  try {
    const info=fs.lstatSync(file,{bigint:true});
    requireSetup(!info.isSymbolicLink(),'Linked setup input changed');
    return `${fileIdentity(info)}/${info.size}/${info.mtimeNs}/${info.ctimeNs}`;
  } catch(error) {if(error.code==='ENOENT'||error.code==='ENOTDIR')return null;throw error;}
}
export function snapshotFreshness(files) {
  return files.map(file=>[file,stamp(file)]);
}
export function watchedFileIdentities(snapshot) {
  return new Set(snapshot.flatMap(([,value])=>value===null?[]:[value.split('/',2).join('/')]));
}
export function matchesFreshness(snapshot) {
  return snapshot.every(([file,value])=>stamp(file)===value);
}
export function publishFreshness(store,snapshot) {
  const bytes=jsonBytes(snapshot),key=hash(bytes),directory=mkdir(path.join(store,'freshness')),file=path.join(directory,key+'.json');
  atomicWriteJson01(file,snapshot);
  return key;
}
export function verifyFreshness(store,key,configFile) {
  requireSetup(digest(key),'Published input inventory required');
  const bytes=plainBytes(path.join(store,'freshness',key+'.json'));
  requireSetup(hash(bytes)===key,'Published input inventory changed');
  const entries=JSON.parse(bytes);
  return {bytes:bytes.length,matches:entries.some(([file])=>path.relative(file,configFile)==='') && matchesFreshness(entries)};
}
