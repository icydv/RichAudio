import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {textVdf} from '../../../tools/Inspect-SteamInstall.mjs';

const appId='3240220';
function localPath(value) {
  return typeof value==='string' && path.isAbsolute(value) && !/^[/\\]{2}/.test(value);
}
function steamRootsOnWindows() {
  if (process.platform!=='win32') return [];
  const roots=[];
  const programFiles=process.env['ProgramFiles(x86)'];
  if (programFiles) roots.push(path.join(programFiles,'Steam'));
  try {
    const command=path.join(process.env.SystemRoot,'System32','reg.exe');
    const response=execFileSync(command,['query','HKCU\\Software\\Valve\\Steam','/v','SteamPath'],{
      windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:2000,
    });
    const installed=response.match(/^\s*SteamPath\s+REG_SZ\s+(.+?)\s*$/mi);
    if (installed) roots.push(installed[1]);
  } catch { /* A portable Steam client can still be supplied by its caller. */ }
  return roots;
}
function metadata(file) {
  if (!fs.existsSync(file)) return null;
  const info=fs.lstatSync(file);
  if (!info.isFile() || info.size>2*1024*1024) throw Error('Unsupported Steam metadata');
  return textVdf(fs.readFileSync(file,'utf8'));
}
function discover(roots) {
  const libraries=new Set(roots.filter(localPath).map(root=>path.resolve(root)));
  for (const client of [...libraries]) {
    const folders=metadata(path.join(client,'steamapps/libraryfolders.vdf'))?.libraryfolders;
    for (const row of Object.values(folders??{})) {
      if (localPath(row?.path)) libraries.add(path.resolve(row.path));
    }
  }
  const result=[];
  for (const library of libraries) {
    const steamapps=path.join(library,'steamapps');
    const state=metadata(path.join(steamapps,'appmanifest_'+appId+'.acf'))?.AppState;
    if (!state) continue;
    const name=state.installdir;
    if (state.appid!==appId || typeof name!=='string' || !name || /[\\/<>:"|?*]/.test(name) ||
        name==='.' || name==='..') throw Error('Invalid Enhanced install declaration');
    result.push(path.join(steamapps,'common',name));
  }
  return result;
}

// Discovery reports the installation that can be inspected offline. The
// package and generation verifiers own its content and playback decisions.
export function locateSetupInstallation({gameRoot,steamRoots,expectedGameSha256,verifyExecutable=false}={}) {
  const candidates=new Map();
  const result=(state,reason,root=null)=>({state,reason,gameRoot:root,candidates:[...candidates.values()]});
  try {
    const roots=gameRoot==null?discover(steamRoots??steamRootsOnWindows()):[gameRoot];
    for (const root of roots) {
      if (!localPath(root)) continue;
      const exe=path.join(root,'GTA5_Enhanced.exe');
      if (!fs.existsSync(exe) || !fs.lstatSync(exe).isFile()) continue;
      const actual=fs.realpathSync.native(root);
      candidates.set(process.platform==='win32'?actual.toLowerCase():actual,actual);
    }
    if (!candidates.size) return result('missing','Locate a local GTA V Enhanced installation containing GTA5_Enhanced.exe.');
    if (candidates.size>1) return result('ambiguous','Multiple Enhanced installations were found. Open setup from the intended installation.');
    const [root]=candidates.values();
    if (verifyExecutable) {
      const expected=String(expectedGameSha256??'').toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(expected)) return result('mismatch','A trusted Enhanced build fingerprint is required.');
      const hash=createHash('sha256').update(fs.readFileSync(path.join(root,'GTA5_Enhanced.exe'))).digest('hex');
      if (hash!==expected) return result('mismatch','The selected executable differs from the supported build.');
    }
    return result('selected','Enhanced installation located.',root);
  } catch {
    return result('unknown','Installation metadata could not be read safely. Check the local Steam library or open setup from the intended installation.');
  }
}

// Only inspect tool directories at known local locations. The conversion
// worker checks the full dependency set again before loading the parser.
export function locateSetupParser({configuredRoot,expectedCoreSha256,searchDirectories}={}) {
  const found=new Set(),matching=[];
  const result=(state,reason,codeWalkerRoot=null)=>({state,reason,codeWalkerRoot,candidates:[...found],});
  try {
    const expected=String(expectedCoreSha256??'').toLowerCase();
    if(!/^[a-f0-9]{64}$/.test(expected))return result('mismatch','A trusted CodeWalker build fingerprint is required.');
    const candidates=[];
    if(configuredRoot!=null)candidates.push(configuredRoot);
    else {
      const roots=searchDirectories??[path.join(os.homedir(),'Desktop'),process.env.ProgramFiles,
        process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Programs')];
      for(const directory of roots.filter(localPath)){
        if(!fs.existsSync(directory))continue;
        for(const e of fs.readdirSync(directory,{withFileTypes:true})){
          if(e.isDirectory()&&/^codewalker(?:$|[\s._0-9-])/i.test(e.name))candidates.push(path.join(directory,e.name));
        }
      }
    }
    for(const directory of candidates){
      if(!localPath(directory)||!fs.existsSync(directory)||fs.lstatSync(directory).isSymbolicLink())continue;
      const absolute=fs.realpathSync.native(directory),core=path.join(absolute,'CodeWalker.Core.dll');
      if(found.has(absolute)||!fs.existsSync(core))continue;
      found.add(absolute);
      const stat=fs.lstatSync(core);
      if(stat.isFile()&&stat.size>0&&stat.size<=64*1024*1024&&
         createHash('sha256').update(fs.readFileSync(core)).digest('hex')===expected)matching.push(absolute);
    }
    if(matching.length===1)return result('selected','Verified local CodeWalker parser located.',matching[0]);
    if(matching.length>1)return result('ambiguous','Multiple matching CodeWalker installations were found. Select one parser directory.');
    if(found.size)return result('mismatch','CodeWalker was found. Install the supported parser build.');
    return result('missing','Install or locate the supported CodeWalker parser and dependencies.');
  }catch{return result('unknown','CodeWalker could not be inspected. Check access to the local parser directory.');}
}
