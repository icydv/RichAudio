import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const root=path.resolve(process.argv[2]);
const receipt=JSON.parse(readFileSync(path.join(root,'package-receipt.json'),'utf8').replace(/^\uFEFF/,''));
let imports=0;
for(const pin of receipt.files){
  const file=path.resolve(root,pin.file);
  assert(file.startsWith(root+path.sep));
  assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),pin.sha256,pin.file);
  assert(!/\.(?:asi)$/i.test(pin.file));
  assert(!/(?:^|\/)RichAudio\.GateAProfile|(?:^|\/)RagePluginHook|rph-prerequisite|plugin\/RichAudio\.dll/i.test(pin.file));
  if(!file.endsWith('.mjs'))continue;
  const text=readFileSync(file,'utf8');
  for(const match of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(|\bimport\s*)["'](\.{1,2}\/[^"']+)["']/g)){
    const target=path.resolve(path.dirname(file),match[1]);
    assert(target.startsWith(root+path.sep),'relative import escaped');
    assert(existsSync(target),`${pin.file}: missing ${match[1]}`);imports++;
  }
}
const config=JSON.parse(readFileSync(path.join(root,'scripts/RichAudio/integration.json'),'utf8').replace(/^\uFEFF/,''));
for(const name of ['enabled','hostEnabled','allowMemoryTelemetry','useEnhancedNativeTelemetry','soundMapEnabled','worldWarmupEnabled'])assert.equal(config[name],false,name);
const descriptor=JSON.parse(readFileSync(path.join(root,'scripts/RichAudio/package.json'),'utf8').replace(/^\uFEFF/,''));
let setupBindings=0;
if(descriptor.setupLauncherSha256) {
  const prefix='scripts/RichAudio/payload/';
  const bindings=new Map(receipt.files.map(pin=>[pin.file,pin.sha256]));
  const launcher=prefix+'setup/launcher.json';
  assert.equal(bindings.get(launcher),descriptor.setupLauncherSha256);
  const spec=JSON.parse(readFileSync(path.join(root,launcher),'utf8'));
  const declared=new Set();
  for(const pin of spec.files) {
    assert(!declared.has(pin.file.toLowerCase()),'Duplicate setup binding: '+pin.file);
    declared.add(pin.file.toLowerCase());
    assert.equal(bindings.get(prefix+pin.file),pin.sha256,'Setup binding differs from package: '+pin.file);
  }
  for (const name of ['runtime/node.exe','runtime/node-license.txt','tools/prepare-gamesetup.mjs','setup/config.json']) {
    assert(declared.has(name),'Missing setup binding: '+name);
  }
  const setup=JSON.parse(readFileSync(path.join(root,prefix,'setup/config.json'),'utf8').replace(/^\uFEFF/,''));
  if(setup.installed) {
    assert(!Object.hasOwn(setup.installed,'codeWalkerRoot'),'Installation setup retained a build-machine parser path');
    if(setup.installed.selectedArchiveAudio) {
      assert(declared.has('tools/read-selecteddlcaudiograph.ps1'),'Missing bound selected archive reader');
    }
    if(setup.installed.sharedRoleRel||setup.installed.sharedUpdateRel) {
      assert(declared.has('tools/read-sharedinstalledrolerel.ps1'),'Missing bound shared role REL reader');
    }
    assert.notEqual(Boolean(setup.installed.queue),Boolean(setup.installed.banks),'Expected one installed bank recipe');
    for(const field of ['catalog','atlas','profiles',...(setup.installed.queue?['queue']:[])]) {
      const pin=setup.installed[field];
      assert.equal(pin.path,'metadata/'+field+'.json','External private setup metadata: '+field);
      assert(declared.has('setup/'+pin.path));
      assert.equal(bindings.get(prefix+'setup/'+pin.path),pin.sha256);
    }
    if(setup.installed.banks&&!receipt.privateRetainedAssets){
      assert(!receipt.files.some(f=>/\.(?:f32|wav|awc|rpf)$/i.test(f.file)),'Setup-only package contains installed assets');
    }
  }
  setupBindings=declared.size;
}
console.log(JSON.stringify({passed:true,files:receipt.files.length,relativeImports:imports,setupBindings,probeIncluded:false,installed:false}));
