import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';

const sha = data => createHash('sha256').update(data).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
function need(value,message) { if (!value) throw Error(message); }

export function relativeSource(name) {
  need(typeof name === 'string' && name.length <= 1024 && /^[a-zA-Z0-9_. /-]+$/.test(name) &&
    name.split('/').every(part => part && part !== '.' && part !== '..' && !/[ .]$/.test(part) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part)), 'Contained relative source path required');
  return name;
}

export function openProfileReader(root,watchFiles=new Set()) {
  const absolute = path.resolve(root);
  watchFiles.add(absolute);
  for (let p=absolute;;p=path.dirname(p)) {
    need(!fs.lstatSync(p).isSymbolicLink(),'Linked source root refused');
    if (p===path.dirname(p)) break;
  }
  need(fs.statSync(absolute).isDirectory(),'Source root must be a directory');
  const cache = new Map();
  return function read(relative,mode=false) {
    const name=relativeSource(relative);
    watchFiles.add(path.join(absolute,name));
    const cacheKey=JSON.stringify([name,mode]);
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    let file=absolute;
    for (const part of name.split('/')) {
      file=path.join(file,part);
      watchFiles.add(file);
      need(!fs.lstatSync(file).isSymbolicLink(),'Linked source path refused');
    }
    const fd=fs.openSync(file,'r');
    let result;
    try {
      const before=fs.fstatSync(fd,{bigint:true});
      const limit=mode===true ? 64n : mode==='bytes' ? 128n : 8192n;
      need(before.isFile() && before.size>0n && before.size<=limit*1024n*1024n,'Unsupported source size');
      if (mode===true || mode==='bytes') {
        const bytes=fs.readFileSync(fd);
        result={sha256:sha(bytes),value:mode===true?JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')):bytes};
      } else {
        const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(256*1024);
        for (let n;(n=fs.readSync(fd,buffer,0,buffer.length,null))>0;) hash.update(buffer.subarray(0,n));
        result={sha256:hash.digest('hex')};
      }
      const after=fs.statSync(file,{bigint:true});
      need(before.ino===after.ino && before.dev===after.dev && before.size===after.size &&
        before.ctimeNs===after.ctimeNs,'Source changed during inspection');
    } finally { fs.closeSync(fd); }
    cache.set(cacheKey,result);
    return result;
  };
}

// Exact loader pair used by the privately qualified Enhanced mirror. The
// authored profile uses inert markers and cannot match the game executable.
const gameBuild='b48e80f5fc899eb89e5dcc9f3b68e9551cc8dcfac78b2a940b207e569e9987ea';
const mirrorFiles={
  'openrpf.asi':'57d6cc782d8608c32b5b43b74882a3ad162796e0215c58b8fcb2f7c7d9e9d3a8',
  'dinput8.dll':'9fd9e02353b7d39fe07b9667f7ea2697229a7f2d0e7d389eb79eb212b1bb181d'
};
const fixtureBuild=sha('Authored Enhanced mirror fixture');
const fixtureFiles={'openrpf.asi':sha('Authored inert OpenRPF marker'),'dinput8.dll':sha('Authored inert ASI loader marker')};

function closedInventory(root,watchFiles) {
  const files=new Map(), pending=[''];
  for (let i=0;i<pending.length;i++) {
    const directory=pending[i];
    watchFiles.add(path.join(root,directory));
    for (const entry of fs.readdirSync(path.join(root,directory),{withFileTypes:true})) {
      const name=relativeSource(directory ? directory+'/'+entry.name : entry.name);
      need(!entry.isSymbolicLink() && (entry.isDirectory() || entry.isFile()),'Linked or special installation entry');
      if (entry.isDirectory()) pending.push(name);
      else {
        const key=name.toLowerCase();
        need(!files.has(key),'Ambiguous installation path');
        files.set(key,name);
      }
      need(files.size + pending.length <= 20000,'Installation exceeds bounded mirror profile');
    }
  }
  return files;
}

// closedFiles comes from the trusted vanilla reference, outside the installation.
// Extra archives, loaders, configuration and scripts keep the entire bounded
// loadout unresolved. Explicit Vanilla predicts only the stock counterfactual.
export function inspectEnhancedArchiveMount({gameRoot,logicalArchive,expectedBuildSha256,profile='Automatic',closedFiles,rule='enhanced-openrpf-0.1-mirror-v1',watchFiles=new Set()}) {
  relativeSource(logicalArchive);
  need(/\.rpf$/i.test(logicalArchive) && !/^mods\//i.test(logicalArchive),'Expected base game archive path');
  need(['Automatic','Mods','Vanilla'].includes(profile) && digest(expectedBuildSha256),'Expected exact mount profile and build');
  const fixture=rule==='authored-openrpf-mirror-v1';
  need(fixture || rule==='enhanced-openrpf-0.1-mirror-v1','Unsupported Enhanced mount rule');
  const read=openProfileReader(gameRoot,watchFiles), observations=[];
  const buildSha256=read('GTA5_Enhanced.exe').sha256;
  const report=(state,basis,selectedPath=null,selectedLayer=null,archiveSha256=null)=>{
    const result={state,basis,rule,profile,logicalArchive,selectedPath,selectedLayer,archiveSha256,buildSha256,
      observations,liveMountObserved:false,nativeTakeoverAuthorized:false};
    return {...result,fingerprint:sha(JSON.stringify(result))};
  };
  if (buildSha256!==expectedBuildSha256.toLowerCase() || buildSha256!==(fixture?fixtureBuild:gameBuild))
    return report('unknown','unsupported-build');
  if (profile==='Vanilla') return report('predicted','explicit-vanilla-reference',logicalArchive,'stock',read(logicalArchive).sha256);
  if (!Array.isArray(closedFiles) || !closedFiles.length) return report('unknown','installation-loadout-unverified');
  need(closedFiles.length<=20000,'Bounded closed installation required');
  const expected=new Map(), loader=fixture?fixtureFiles:mirrorFiles, mirror=('mods/'+logicalArchive).toLowerCase();
  for (const pin of closedFiles) {
    const key=relativeSource(pin.path).toLowerCase();
    need(!expected.has(key) && !Object.hasOwn(loader,key) && !key.startsWith('mods/') &&
      !/\.asi$|^(?:scripts|plugins)\//.test(key) && digest(pin.sha256),'Invalid trusted vanilla file');
    expected.set(key,pin.sha256.toLowerCase());
  }
  need(expected.get('gta5_enhanced.exe')===buildSha256 && expected.has(logicalArchive.toLowerCase()),
    'Trusted vanilla closure lacks requested build or archive');
  const files=closedInventory(gameRoot,watchFiles);
  for (const key of [...files.keys()].sort()) {
    if (!expected.has(key) && !Object.hasOwn(loader,key) && key!==mirror) {
      observations.push({path:key,state:'outside-trusted-loadout'});
      return report('unknown','open-or-unsupported-loadout');
    }
  }
  for (const [key,pin] of [...expected].sort(([a],[b])=>a.localeCompare(b))) {
    const actual=files.has(key)?read(files.get(key)).sha256:null;
    observations.push({path:key,sha256:actual});
    if (pin!==actual) return report('unknown','stock-reference-input-mismatch');
  }
  const enabled=Object.keys(loader).filter(key=>files.has(key));
  for (const key of enabled) {
    const actual=read(files.get(key)).sha256;
    observations.push({path:key,sha256:actual});
    if (actual!==loader[key]) return report('unknown','unsupported-mirror-loader');
  }
  if ((enabled.length && enabled.length!==Object.keys(loader).length) || (profile==='Mods'&&!enabled.length))
    return report('unknown','mirror-loader-incomplete');
  if (enabled.length && files.has(mirror)) {
    const selected=files.get(mirror);
    return report('predicted','whole-archive-mirror',selected,'openrpf-mirror',read(selected).sha256);
  }
  return report('predicted','closed-vanilla-archive',logicalArchive,'stock',read(logicalArchive).sha256);
}

// A bounded plain RPF7 projection. The production installed decoder handles
// encrypted game archives separately. Traversal never falls through to a
// lower archive when a selected mirror omits or cannot decode a member.
function readTable(bytes) {
  need(bytes.length>=16 && bytes.readUInt32LE(0)===0x52504637,'Expected RPF7 archive');
  const count=bytes.readUInt32LE(4),size=bytes.readUInt32LE(8),tag=bytes.readUInt32LE(12);
  const strings=16+count*16, end=strings+size;
  need((tag===0 || tag===0x4e45504f) && count>0 && count<=32768 && size>0 &&
    size<=1024*1024 && end<=bytes.length,'Unsupported RPF7 projection table');
  const result=new Map(), visited=new Set(),ranges=[];
  function visit(index,parent,depth) {
    need(!visited.has(index) && depth<=16,'Ambiguous RPF7 hierarchy');
    visited.add(index);
    const entry=16+index*16, kind=bytes.readUInt32LE(entry+4), dir=kind===0x7fffff00;
    const offset=dir?bytes.readUInt32LE(entry):bytes.readUInt16LE(entry);
    const start=strings+offset, stop=bytes.indexOf(0,start);
    need(start<end && stop>=start && stop<end && stop-start<=128,'Invalid RPF7 name');
    const name=bytes.toString('latin1',start,stop);
    if (!index) need(dir && name==='','Missing RPF7 root');
    else need(/^[a-zA-Z0-9_. +-]+$/.test(name) && name!=='.' && name!=='..','Invalid RPF7 member');
    const full=(parent?parent+'/':'')+name.toLowerCase();
    need(!result.has(full),'Ambiguous RPF7 member');
    result.set(full,null);
    if (dir) {
      const from=bytes.readUInt32LE(entry+8),length=bytes.readUInt32LE(entry+12);
      need(from<=count && length<=count-from,'Invalid RPF7 directory range');
      for(let i=from;i<from+length;i++) visit(i,full,depth+1);
    } else {
      const compressed=bytes.readUIntLE(entry+2,3),block=bytes.readUIntLE(entry+5,3);
      const length=bytes.readUInt32LE(entry+8),encryption=bytes.readUInt32LE(entry+12);
      need(!(block&0x800000) && encryption===0,'Unsupported RPF7 resource or encrypted member');
      const from=block*512,stored=compressed||length;
      need(from>=end && length<=128*1024*1024 && from<=bytes.length && stored<=bytes.length-from,'Invalid RPF7 binary extent');
      ranges.push([from,from+stored]);
      result.set(full,()=> {
        const data=bytes.subarray(from,from+stored);
        const decoded=compressed?inflateRawSync(data,{maxOutputLength:Math.max(length,1)}):data;
        need(decoded.length===length,'RPF7 member size differs');
        return decoded;
      });
    }
  }
  visit(0,'',0);
  ranges.sort((a,b)=>a[0]-b[0]);
  need(visited.size===count && ranges.every((r,i)=>!i || r[0]>=ranges[i-1][1]),'Unowned or overlapping RPF7 data');
  return result;
}

export function openArchiveMembers(read,mount) {
  const raw=read(mount.selectedPath,'bytes');
  need(raw.sha256===mount.archiveSha256,'Selected archive changed during projection');
  const tables=new Map([['',readTable(raw.value)]]), evidence=new Map();
  let retainedBytes=raw.value.length;
  return function inspect(parts) {
    need(Array.isArray(parts) && parts.length>0 && parts.length<=4,'Expected exact nested RPF7 member chain');
    const chain=parts.map(p=>relativeSource(p).toLowerCase());
    const key=JSON.stringify(chain);
    if (evidence.has(key)) return evidence.get(key);
    let parent='', bytes;
    for (const [index,name] of chain.entries()) {
      const readEntry=tables.get(parent).get(name);
      need(readEntry,'Missing selected RPF7 member');
      const child=JSON.stringify(chain.slice(0,index+1));
      if (index===chain.length-1) bytes=readEntry();
      else {
        need(name.endsWith('.rpf'),'Expected nested RPF7 container');
        if (!tables.has(child)) {
          need(tables.size<32,'Nested RPF7 table budget exceeded');
          const nested=readEntry();
          retainedBytes+=nested.length;
          need(retainedBytes<=256*1024*1024,'Nested RPF7 byte budget exceeded');
          tables.set(child,readTable(nested));
        }
        parent=child;
      }
    }
    const identity={archive:mount.selectedPath,archiveSha256:mount.archiveSha256,members:chain,sha256:sha(bytes)};
    evidence.set(key,identity);
    return identity;
  };
}
