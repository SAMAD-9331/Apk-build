// Bundle-mode tests: real node_modules on disk, the exact plugin code that runs
// inside the WebView, driven by the node build of esbuild.
import * as esbuild from 'esbuild';
import * as bundler from '../../app/src/main/assets/devserver/bundler.js';
import { mkdtemp, mkdir, writeFile, readFile, cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

let failures = 0;
let checks = 0;

function ok(condition, message) {
  checks++;
  if (!condition) {
    failures++;
    console.error('  FAIL  ' + message);
  }
}

function includes(text, needle, message) {
  ok(String(text).includes(needle), message + '\n        missing: ' + needle);
}

function excludes(text, needle, message) {
  ok(!String(text).includes(needle), message + '\n        unexpected: ' + needle);
}

const root = await mkdtemp(path.join(tmpdir(), 'devserver-fixture-'));
const abs = (p) => path.join(root, p);

async function put(file, contents) {
  const target = abs(file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, 'utf8');
}

// ---- fixture: a small Vite-ish project with node_modules --------------------
// react comes from the real npm package (copied), react-dom is intentionally
// absent so the vendored copy inside the APK has to be used.
await cp('../vendor/node_modules/react', abs('node_modules/react'), { recursive: true }).catch(async () => {
  // fall back to the package installed for this test harness
  await cp('node_modules/react', abs('node_modules/react'), { recursive: true });
});

await put('node_modules/tiny-lib/package.json', JSON.stringify({
  name: 'tiny-lib',
  version: '1.0.0',
  main: 'lib/index.js'
}));
await put('node_modules/tiny-lib/lib/index.js', `
export const tinyName = 'tiny-lib inside node_modules';
export function tinyAdd(a, b) { return a + b; }
`);

// package that only exposes an "exports" map (modern style)
await put('node_modules/modern-lib/package.json', JSON.stringify({
  name: 'modern-lib',
  version: '2.0.0',
  type: 'module',
  exports: { '.': { import: './dist/index.mjs' } }
}));
await put('node_modules/modern-lib/dist/index.mjs', `
export const modernValue = 'resolved through the exports map';
`);

await put('index.html', `<!doctype html>
<html><body><div id="root"></div>
<script type="module" src="/src/main.tsx"></script>
</body></html>`);

await put('src/main.tsx', `
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { tinyName, tinyAdd } from 'tiny-lib';
import { modernValue } from 'modern-lib';
import { App } from './App';
import './styles.css';
import logo from './logo.svg';

const root = document.getElementById('root')!;
console.log(tinyName, tinyAdd(1, 2), modernValue, logo);
createRoot(root).render(<App title={tinyName} />);
`);

await put('src/App.tsx', `
import { useState } from 'react';
export function App({ title }: { title: string }) {
  const [n, setN] = useState(0);
  return <div className="app" onClick={() => setN(n + 1)}>{title} {n}</div>;
}
`);

await put('src/styles.css', `.app { color: #22d3ee; font-weight: 600; }\n`);
await put('src/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>');
await put('package.json', JSON.stringify({ name: 'fixture', dependencies: { react: '^18.3.1' } }));

const io = {
  async readText(p) {
    try {
      return await readFile(abs(p), 'utf8');
    } catch {
      return null;
    }
  },
  async readBytes(p) {
    try {
      return new Uint8Array(await readFile(abs(p)));
    } catch {
      return null;
    }
  }
};

const cfg = { deps: { react: '^18.3.1' }, alias: [], env: {}, cdn: false };

console.log('\n[1] resolveForBundle resolution');
const r1 = await bundler.resolveForBundle('react', '/src/main.tsx', cfg, io);
ok(r1.path === '/node_modules/react/index.js', 'react -> ' + r1.path);
const r2 = await bundler.resolveForBundle('tiny-lib', '/src/main.tsx', cfg, io);
ok(r2.path === '/node_modules/tiny-lib/lib/index.js', 'tiny-lib main field -> ' + r2.path);
const r3 = await bundler.resolveForBundle('modern-lib', '/src/main.tsx', cfg, io);
ok(r3.path === '/node_modules/modern-lib/dist/index.mjs', 'modern-lib exports map -> ' + r3.path);
const r4 = await bundler.resolveForBundle('react-dom/client', '/src/main.tsx', cfg, io);
ok(r4.vendor === r4.path && r4.path === '/__devserver/vendor/react-dom-client.js',
  'react-dom/client -> vendored module (' + r4.path + ')');
const r5 = await bundler.resolveForBundle('./App', '/src/main.tsx', cfg, io);
ok(r5.path === '/src/App.tsx', './App -> ' + r5.path);
const r6 = await bundler.resolveForBundle('./nope', '/src/main.tsx', cfg, io);
ok(typeof r6.error === 'string', 'missing relative import reports an error');
const rIcons = await bundler.resolveForBundle('lucide-react', '/src/main.tsx', cfg, io);
ok(rIcons.external === true && rIcons.path === '/__devserver/vendor/lucide-react.js',
  'lucide-react is a plain (ESM) vendor import in bundle mode');
const r7 = await bundler.resolveForBundle('left-pad', '/src/main.tsx', cfg, io);
ok(typeof r7.error === 'string' && r7.error.includes('Offline mode'),
  'unknown package in offline mode explains what to do');

console.log('\n[2] bundleProject (offline, node_modules present)');
bundler.setEngine({
  name: 'esbuild-node',
  transform: async (code, fileName) => (await esbuild.transform(code, {
    loader: bundler.loaderFor(fileName), format: 'esm', target: 'es2020', jsx: 'automatic'
  })).code,
  build: (options) => esbuild.build(options)
});

const result = await bundler.bundleProject('/src/main.tsx', cfg, io);
ok(result.errors.length === 0, 'bundle has no errors: ' + JSON.stringify(result.errors));
ok(result.js.length > 1000, 'bundle.js is not empty (' + result.js.length + ' bytes)');
includes(result.js, 'tiny-lib inside node_modules', 'tiny-lib code is bundled');
includes(result.js, 'resolved through the exports map', 'exports-map package is bundled');
includes(result.js, 'useState', 'react is bundled from node_modules');
includes(result.js, '/__devserver/vendor/react-dom-client.js', 'react-dom/client uses the vendored module');
excludes(result.js, 'esm.sh', 'no CDN url in offline bundle');
ok(result.css.includes('.app'), 'css was extracted (' + JSON.stringify(result.css.slice(0, 40)) + ')');
includes(result.js, 'data:image/svg+xml', 'svg import became a data url');
ok(result.js.includes('/__devserver/vendor/react.js') === false,
  'react is NOT vendored here (node_modules wins)');

console.log('\n[3] bundleProject with CDN enabled for a missing package');
await put('src/cdn.tsx', `
import { clsx } from 'clsx';
export const x = clsx('a', 'b');
`);
const cdnResult = await bundler.bundleProject('/src/cdn.tsx', { ...cfg, cdn: true }, io);
ok(cdnResult.errors.length === 0, 'cdn bundle built: ' + JSON.stringify(cdnResult.errors));
includes(cdnResult.js, 'https://esm.sh/clsx', 'missing package falls back to esm.sh when CDN is on');

console.log('\n[4] offline + missing package fails with a helpful error');
const failResult = await bundler.bundleProject('/src/cdn.tsx', cfg, io);
ok(failResult.errors.length > 0, 'offline bundle reports an error');
ok(failResult.errors.join(' ').includes('Offline mode'), 'error explains offline mode');

// ---- CommonJS interop -------------------------------------------------------
// A package that does `require('react')` must get a static ESM import of the
// vendored react. Marking the module external would make esbuild emit
// `__require(url)`, which throws "Dynamic require of ... is not supported".
console.log('\n[5] CommonJS dependency requiring react (offline vendor)');
const root2 = await mkdtemp(path.join(tmpdir(), 'devserver-cjs-'));
const abs2 = (p) => path.join(root2, p);
async function put2(file, contents) {
  const target = abs2(file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, 'utf8');
}
await put2('node_modules/cjs-widget/package.json', JSON.stringify({
  name: 'cjs-widget',
  version: '1.0.0',
  main: 'index.js'
}));
await put2('node_modules/cjs-widget/index.js', `var React = require('react');
module.exports = function widget(text) {
  return React.createElement('span', { className: 'w' }, text);
};
`);
await put2('src/main.jsx', `import widget from 'cjs-widget';
export const el = widget('from cjs');
`);

const io2 = {
  async readText(p) {
    try {
      return await readFile(abs2(p), 'utf8');
    } catch {
      return null;
    }
  },
  async readBytes(p) {
    try {
      return new Uint8Array(await readFile(abs2(p)));
    } catch {
      return null;
    }
  }
};

const cjsResult = await bundler.bundleProject('/src/main.jsx', cfg, io2);
ok(cjsResult.errors.length === 0, 'cjs bundle built: ' + JSON.stringify(cjsResult.errors));
excludes(cjsResult.js, 'Dynamic require of', 'no CommonJS require shim in the bundle');
includes(cjsResult.js, '/__devserver/vendor/react.js', 'cjs require("react") became a static vendor import');
includes(cjsResult.js, 'createElement', 'cjs dependency code is in the bundle');
await rm(root2, { recursive: true, force: true });

// ---- the shim list must stay in sync with the built vendor bundles ----------
console.log('\n[6] vendor export list matches the shipped bundles');
const manifest = JSON.parse(
  await readFile('../../app/src/main/assets/devserver/vendor/manifest.json', 'utf8')
);
for (const [file, meta] of Object.entries(manifest)) {
  if (!meta.exports) {
    // huge ESM-only modules (icon set) are served directly, no shim needed
    ok(meta.esmOnly === true, `${file}: large module is flagged esmOnly`);
    continue;
  }
  const shipped = [...meta.exports].sort().join(',');
  const shimmed = [...(bundler.VENDOR_EXPORTS[file] || [])].sort().join(',');
  ok(shipped === shimmed, `${file}: shim exports match the bundle (${meta.exports.length} names)`);
}

await rm(root, { recursive: true, force: true });

console.log('\n--------------------------------------------');
if (failures) {
  console.error(failures + ' of ' + checks + ' checks FAILED');
  process.exit(1);
}
console.log('all ' + checks + ' checks passed');
