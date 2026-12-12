import path from 'node:path';
import {sha256, meshLimits} from './collision-mesh.mjs';

const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
function requireMatch(ok, message) {
  if (!ok) throw new Error(message);
}

// The reader is responsible for confining I/O to the user's private derived roots.
// Archive and member names are compared as provenance and never passed to read.
export function readRetainedCollision(row, {parser, read}) {
  const pin = row.Result ?? row.PotentialResult;
  requireMatch(pin && !(row.Result && row.PotentialResult), 'ambiguous resource binding');
  function verified(file, expected) {
    requireMatch(hex(expected), 'missing digest');
    const bytes = read(file);
    requireMatch(Buffer.isBuffer(bytes) && same(sha256(bytes), expected), 'derived file digest mismatch');
    return bytes;
  }
  const metadata = (file, digest) => JSON.parse(verified(file,digest).toString('utf8').replace(/^\uFEFF/,''));
  const index = metadata(pin.IndexPath, pin.IndexSHA256);
  const receipt = metadata(pin.ReceiptPath, pin.ReceiptSHA256);
  const source = index.source;
  requireMatch(hex(parser) && same(receipt.ParserSHA256, parser) &&
    hex(source?.sha256) && same(source.sha256, receipt.SourceSHA256) &&
    same(source.entry, row.EntryPath) && same(source.entry, receipt.Entry) &&
    same(source.archive, row.PhysicalArchive) && same(source.archive, receipt.Archive) &&
    source.entry.toLowerCase().startsWith(source.archive.toLowerCase() + '/') &&
    receipt.ArchiveUnchanged === true && receipt.ArchiveVerification === 'sha256-before-after' &&
    hex(pin.ArchiveSHA256) && same(receipt.BeforeSHA256, pin.ArchiveSHA256) &&
    same(receipt.AfterSHA256, pin.ArchiveSHA256), 'physical source binding mismatch');
  // Some derived revisions have a separately pinned index. A conversion receipt
  // can then attest the input, but cannot certify the revised index bytes.
  const conversionIndexMatches = same(receipt.Result?.indexSHA256, pin.IndexSHA256);
  if (!conversionIndexMatches) {
    const d = index.analyticDerivation01;
    requireMatch(d?.revision === 'native-indexed-affine-compact-v1' && d.archiveDecoded === false &&
      same(d.nativeSourceSHA256, source.sha256) && same(d.baseIndexSHA256, receipt.Result?.indexSHA256) &&
      d.baseIndexPath === receipt.Result?.index &&
      path.basename(d.baseIndexPath) === 'index.json', 'unverified index derivation');
    if (path.dirname(d.baseIndexPath) !== path.dirname(pin.IndexPath)) {
      const points = index.nativeSupportBounds01;
      requireMatch(points?.revision === 'native-indexed-surface-points-v1' &&
        same(points.nativeSourceSHA256, source.sha256) &&
        JSON.stringify(points.chunkSHA256) === JSON.stringify(index.chunks.map(c => c.sha256)),
        'relocated index requires matching native supports');
    }
    const original = metadata(d.baseIndexPath, d.baseIndexSHA256);
    requireMatch(same(original.source.sha256, source.sha256) &&
      JSON.stringify(original.chunks) === JSON.stringify(index.chunks), 'changed mesh derivation');
  }
  let triangles = 0;
  requireMatch(Array.isArray(index.chunks) && index.chunks.length <= meshLimits.triangles, 'chunk inventory');
  for (const [id, chunk] of index.chunks.entries()) {
    requireMatch(chunk.id === id && chunk.file === 'chunk-' + String(id).padStart(6,'0') + '.racmesh' &&
      Number.isInteger(chunk.count) && chunk.count > 0 && chunk.count <= meshLimits.chunkTriangles,
      'chunk identity or count');
    const data = verified(path.join(path.dirname(pin.IndexPath), chunk.file), chunk.sha256);
    requireMatch(data.length === chunk.bytes && data.length === 24 + chunk.count * 96 &&
      data.toString('latin1', 0, 8) === 'RACMESH1' && data.readUInt32LE(8) === 1 &&
      data.readUInt32LE(12) === 96 && data.readUInt32LE(16) === chunk.count &&
      data.readUInt32LE(20) === 0, 'chunk header mismatch');
    triangles += chunk.count;
  }
  requireMatch(triangles === index.counts?.triangles && triangles <= meshLimits.triangles,
    'resource triangle count mismatch');
  return {index, receipt, conversionIndexMatches, activation:'unobserved'};
}
