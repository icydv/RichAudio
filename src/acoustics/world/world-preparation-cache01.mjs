import fs from 'node:fs/promises';
import path from 'node:path';

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const inside = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};

async function rejectLinkedPath(filename) {
  for (let current = filename;; current = path.dirname(current)) {
    try {
      if ((await fs.lstat(current)).isSymbolicLink()) throw Error('Linked map preparation path');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (path.dirname(current) === current) return;
  }
}

// The installer writes this local binding outside the immutable payload.
// The F10 owner separately verifies the tools and cache before publishing an epoch.
export async function readWorldPreparationCache01(payloadRoot, { gameExecutable, gameSha256 }) {
  const sidecar = path.resolve(payloadRoot, '..', 'world-warmup.json');
  await rejectLinkedPath(sidecar);
  let handle;
  try {
    handle = await fs.open(sidecar, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let config;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > 65536) throw Error('Bounded map preparation binding required');
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size) throw Error('Map preparation binding changed while being read');
    config = JSON.parse(bytes.toString('utf8', 0, stat.size).replace(/^\uFEFF/, ''));
  } finally {
    await handle.close();
  }
  const { Schema, Enabled, ImportQualifiedGeometry, GameRoot, GameExecutableSHA256, WorkspaceRoot, OutputRoot } = config;
  if (Schema !== 1 || Enabled !== true || ImportQualifiedGeometry !== true ||
      GameExecutableSHA256 !== gameSha256 ||
      ![GameRoot, WorkspaceRoot, OutputRoot].every(p => typeof p === 'string' && path.isAbsolute(p))) {
    throw Error('Map preparation binding does not match this package');
  }
  const game = path.resolve(GameRoot);
  const workspace = path.resolve(WorkspaceRoot);
  const output = path.resolve(OutputRoot);
  if (!samePath(game, path.dirname(path.resolve(gameExecutable))) || samePath(game, workspace) ||
      inside(game, workspace) || samePath(game, output) || inside(game, output) || !inside(path.join(workspace, '.local'), output)) {
    throw Error('External private map preparation workspace required');
  }
  await rejectLinkedPath(output);
  return {
    manifestPath: path.join(output, 'geometry', 'manifest.json'),
    catalogPath: path.join(output, 'resolved', 'resolved-catalog.json'),
  };
}
