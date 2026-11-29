// Package inputs are wholly authored; the owning image is the compiled test driver.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {originalInstalledCache01} from './InstalledStaticCache01.mjs';
import {writeOriginalGameplayPackageStreet01} from './StreetGameplayPackage01.mjs';

const [destination, ownerImage, nodeExecutable, nodeLicense] = process.argv.slice(2,6).map(file => path.resolve(file));
const mode = process.argv[6];
const silent = mode === '--world-preparation-observation';
if (!destination || !ownerImage || !nodeExecutable || !nodeLicense ||
    !destination.split(path.sep).includes('.local') ||
    !ownerImage.split(path.sep).includes('.local') ||
    (mode !== undefined && !silent) ||
    path.basename(ownerImage) !== 'GTA5_Enhanced.exe' ||
    fs.existsSync(destination)) throw Error('Fresh private authored package and owner required');

const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const gameHash = digest(ownerImage);
// Keep this authored cache outside the staged installation. The normal
// producer must read, validate and apply it to the live fixture observations.
const workspace = path.join(path.dirname(destination), 'authored-world');
const outputRoot = silent ? path.join(workspace, '.local', 'plugin-world-warmup') : workspace;
if (silent) fs.mkdirSync(outputRoot, {recursive:true});
const world = originalInstalledCache01({
  outputDirectory: silent ? path.join(outputRoot, 'geometry') : outputRoot,
  gameHash,
  mesh: {vertices: [[-8,6,-2],[8,6,-2],[8,6,5],[-8,6,5]]}
});
const epoch = new Date().toISOString().slice(0,-1) + '0000Z';
world.manifest.ValidationEpochUtc01 = epoch;
for (const row of world.manifest.Resources) {
  row.ArchiveValidation01 = {EpochUtc: epoch, Source: 'current-archive-sha256', ArchiveSHA256: row.Result.ArchiveSHA256};
}
fs.writeFileSync(world.manifestPath, JSON.stringify(world.manifest));
if (silent) {
  const resolved = path.join(outputRoot, 'resolved');
  fs.mkdirSync(resolved);
  fs.renameSync(world.catalogPath, path.join(resolved, 'resolved-catalog.json'));
  fs.writeFileSync(path.join(path.dirname(destination), 'authored-world-warmup.json'), JSON.stringify({
    Schema: 1, Enabled: true, ImportQualifiedGeometry: true, GameExecutableSHA256: gameHash,
    GameRoot: path.dirname(ownerImage), WorkspaceRoot: workspace, OutputRoot: outputRoot
  }), {flag:'wx'});
}
const {manifest, config} = writeOriginalGameplayPackageStreet01(destination, {
  gameHash,
  acousticWorld: silent ? undefined : {
    privateCacheRoot: world.root,
    derivedCacheRoot: world.root,
    manifestPath: path.basename(world.manifestPath),
    catalogPath: path.basename(world.catalogPath),
    catalogSHA256: world.catalogSHA256
  },
  latencyProfile: 'street-01'
});
const runtime = path.join(destination, 'runtime');
fs.mkdirSync(runtime);
fs.copyFileSync(nodeExecutable, path.join(runtime, 'node.exe'), fs.constants.COPYFILE_EXCL);
fs.copyFileSync(nodeLicense, path.join(runtime, 'NODE-LICENSE.txt'), fs.constants.COPYFILE_EXCL);
Object.assign(config, {
  gameExecutable: ownerImage,
  gameVersion: '1.0.1158.16',
  rphVersion: '1.132.1428.17748',
  continuityPolicy: 'camera-source-01',
  outputSink: 'environment-observation',
  ...(silent ? {worldPreparationObservation:true} : {}),
  bindings: [...fs.readdirSync(destination, {withFileTypes: true})
    .filter(file => file.isFile() && file.name !== path.basename(manifest)).map(file => file.name),
    'runtime/node.exe', 'runtime/NODE-LICENSE.txt']
    .sort().map(file => ({file, sha256: digest(path.join(destination, file))}))
});
fs.writeFileSync(manifest, JSON.stringify(config));
