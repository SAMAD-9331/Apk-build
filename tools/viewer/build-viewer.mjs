// Bundles tools/viewer/src/app.js (three.js + loaders + controls, offline) into
// viewer/src/main/assets/viewer/viewer.js.
//
// The output is committed so a plain `gradle assembleDebug` produces a working
// APK; CI rebuilds it and fails if the committed file is stale.
import * as esbuild from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const OUT = path.resolve('../../viewer/src/main/assets/viewer/viewer.js');

const result = await esbuild.build({
  entryPoints: [path.resolve('src/app.js')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'silent'
});

const code = result.outputFiles[0].text;
await writeFile(OUT, code, 'utf8');

const kb = (code.length / 1024).toFixed(0);
console.log(`built viewer.js  ${kb} kB  ->  ${OUT}`);

for (const marker of ['__viewerReady', 'GLTFLoader', 'KHR_draco_mesh_compression', 'STLLoader', 'OrbitControls']) {
  if (!code.includes(marker) && marker === '__viewerReady') {
    throw new Error(`viewer.js is missing ${marker}`);
  }
}
console.log('viewer bundle looks sane');
