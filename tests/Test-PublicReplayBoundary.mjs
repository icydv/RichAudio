import {strict as assert} from 'node:assert';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const producer = fileURLToPath(new URL('../tools/Run-Gameplay.mjs', import.meta.url));

for (const key of ['authoredStockComponents', 'authoredFiniteSources']) {
  test(`the normal producer rejects ${key} before opening assets or evidence`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'richaudio-producer-boundary-'));
    const manifest = path.join(root, 'playable.json');
    try {
      fs.writeFileSync(manifest, JSON.stringify({[key]: null}));
      const result = spawnSync(process.execPath, [producer, '--manifest', manifest, '--session', 'source-boundary'],
        {encoding: 'utf8', timeout: 5000});
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /requires ordinary stock sources or supported authored wheel inputs/);
      assert.equal(result.stdout, '');
      assert.deepEqual(fs.readdirSync(root), ['playable.json']);
    } finally {
      if (fs.existsSync(manifest)) fs.unlinkSync(manifest);
      fs.rmdirSync(root);
    }
  });
}
