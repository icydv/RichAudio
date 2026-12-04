import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {locateSetupInstallation,locateSetupParser} from '../src/acoustics/setup/locate-installation.mjs';

test('setup discovers the Enhanced app through local Steam metadata and checks its selected build', t => {
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'richaudio-discovery-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const client=path.join(root,'client'),library=path.join(root,'other-library');
  fs.mkdirSync(path.join(client,'steamapps'),{recursive:true});
  fs.writeFileSync(path.join(client,'steamapps/libraryfolders.vdf'),
    '"libraryfolders" { "1" { "path" '+JSON.stringify(library)+' } }');
  function makeInstall(base) {
    const game=path.join(base,'steamapps/common/Authored Enhanced');
    fs.mkdirSync(game,{recursive:true});
    fs.writeFileSync(path.join(base,'steamapps/appmanifest_3240220.acf'),
      '"AppState" { "appid" "3240220" "installdir" "Authored Enhanced" }');
    fs.writeFileSync(path.join(game,'GTA5_Enhanced.exe'),'authored build');
    return fs.realpathSync.native(game);
  }
  const query={steamRoots:[client],verifyExecutable:true,
    expectedGameSha256:createHash('sha256').update('authored build').digest('hex')};
  assert.equal(locateSetupInstallation(query).state,'missing');
  const first=makeInstall(library);
  assert.equal(locateSetupInstallation(query).gameRoot,first);
  assert.equal(locateSetupInstallation({...query,expectedGameSha256:'0'.repeat(64)}).state,'mismatch');
  makeInstall(client);
  assert.equal(locateSetupInstallation(query).state,'ambiguous');
  assert.equal(locateSetupInstallation({...query,gameRoot:first}).gameRoot,first);
  assert.equal(locateSetupInstallation({...query,gameRoot:path.join(root,'removed')}).state,'missing');
});

test('first setup locates the pinned installed parser without executing a candidate',t=>{
  const directory=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'richaudio-parser-')));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const expectedGameTool='authored parser';
  const options={searchDirectories:[directory],expectedCoreSha256:createHash('sha256').update(expectedGameTool).digest('hex')};
  function candidate(name,bytes){
    const root=path.join(directory,name);
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root,'CodeWalker.Core.dll'),bytes);
    return root;
  }
  assert.equal(locateSetupParser(options).state,'missing');
  const unsupported=candidate('CodeWalker-old','other');
  assert.equal(locateSetupParser(options).state,'mismatch');
  const supported=candidate('CodeWalker30_fixture',expectedGameTool);
  assert.equal(locateSetupParser(options).codeWalkerRoot,fs.realpathSync.native(supported));
  candidate('CodeWalker-copy',expectedGameTool);
  assert.equal(locateSetupParser(options).state,'ambiguous');
  assert.equal(locateSetupParser({...options,configuredRoot:unsupported}).state,'mismatch');
  assert.equal(locateSetupParser({...options,configuredRoot:supported}).state,'selected');
});
