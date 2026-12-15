/* SPDX-License-Identifier: MPL-2.0 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });

await build({
  configFile: false,
  logLevel: 'silent',
  build: {
    outDir: path.join(root, 'dist'),
    emptyOutDir: false,
    lib: {
      entry: path.join(root, 'src/engine-entry.ts'),
      formats: ['cjs'],
      fileName: () => 'loopnotch-engine.cjs',
    },
  },
});

console.log('Built dist/loopnotch-engine.cjs');
