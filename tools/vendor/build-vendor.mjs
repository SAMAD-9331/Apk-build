// Builds the offline "vendor" ESM modules that ship inside the APK.
//
// Why: a Vite project usually imports react / react-dom / react/jsx-runtime but
// its zip rarely contains node_modules. Shipping pre-bundled copies lets the
// dev server work with **no internet at all**.
//
// Two passes per package:
//   1. bundle `import * as NS from '<pkg>'; export default NS` and import it in
//      node to learn the real runtime export names (CJS modules cannot be
//      re-exported with `export *`, that is why this is needed)
//   2. rebuild with explicit `export const X = NS.X;` lines for every name
//
// react-dom and the jsx runtimes import react from our own vendor/react.js
// (external absolute URL), so only ONE React instance ever loads on the page.
import * as esbuild from 'esbuild';
import { mkdir, writeFile, readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const OUT_DIR = path.resolve('../../app/src/main/assets/devserver/vendor');
const VENDOR_PREFIX = '/__devserver/vendor/';

const PACKAGES = [
  { spec: 'react', file: 'react.js', external: [] },
  { spec: 'react-dom', file: 'react-dom.js', external: ['react'] },
  { spec: 'react-dom/client', file: 'react-dom-client.js', external: ['react', 'react-dom'] },
  { spec: 'react/jsx-runtime', file: 'jsx-runtime.js', external: ['react'] },
  { spec: 'react/jsx-dev-runtime', file: 'jsx-dev-runtime.js', external: ['react'] }
];

const EXTERNALS = {
  react: VENDOR_PREFIX + 'react.js',
  'react-dom': VENDOR_PREFIX + 'react-dom.js'
};

function externalPlugin(allowed) {
  return {
    name: 'vendor-external',
    setup(build) {
      build.onResolve({ filter: /^(react|react-dom)$/ }, (args) => {
        if (!allowed.includes(args.path)) return null; // e.g. don't externalise a package into itself
        const url = EXTERNALS[args.path];
        return url ? { path: url, external: true } : null;
      });
    }
  };
}

const baseOptions = {
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'silent'
};

async function runBuild(source, externals) {
  const result = await esbuild.build({
    ...baseOptions,
    stdin: {
      contents: source,
      resolveDir: path.resolve('.'),
      sourcefile: 'vendor-entry.js',
      loader: 'js'
    },
    plugins: externals.length ? [externalPlugin(externals)] : []
  });
  return result.outputFiles[0].text;
}

function exportNames(namespace) {
  return Object.keys(namespace)
    .filter((name) => name !== 'default' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name))
    .sort();
}

const scratch = await mkdtemp(path.join(tmpdir(), 'vendor-'));
await mkdir(OUT_DIR, { recursive: true });
const manifest = {};
const discovered = {};

for (const entry of PACKAGES) {
  // pass 1: no externals, only to enumerate the runtime export names
  const probe = await runBuild(
    `import * as NS from ${JSON.stringify(entry.spec)};\nexport default NS;\n`,
    []
  );
  const probeFile = path.join(scratch, entry.file.replace('.js', '.probe.mjs'));
  await writeFile(probeFile, probe, 'utf8');
  const probeModule = await import(pathToFileURL(probeFile).href);
  const names = exportNames(probeModule.default || {});
  discovered[entry.file] = names;

  if (!names.length) {
    throw new Error(`no exports discovered for ${entry.spec}`);
  }

  // pass 2: the real bundle, with explicit named re-exports
  const source =
    `import * as NS from ${JSON.stringify(entry.spec)};\n` +
    `export default NS;\n` +
    names.map((name) => `export const ${name} = NS.${name};`).join('\n') +
    '\n';
  const output = await runBuild(source, entry.external);

  await writeFile(path.join(OUT_DIR, entry.file), output, 'utf8');
  manifest[entry.file] = { bytes: output.length, exports: names.length };
  console.log(
    `built ${entry.file.padEnd(22)} ${(output.length / 1024).toFixed(1).padStart(7)} kB  ` +
      `${names.length} exports`
  );
}

// sanity checks
for (const entry of PACKAGES) {
  const text = await readFile(path.join(OUT_DIR, entry.file), 'utf8');
  const imports = [...text.matchAll(/from\s*"(\/__devserver\/vendor\/[^"]+)"/g)].map((m) => m[1]);
  for (const ref of imports) {
    const name = ref.replace(VENDOR_PREFIX, '');
    if (!PACKAGES.some((p) => p.file === name)) {
      throw new Error(`${entry.file} imports ${ref} which is not shipped`);
    }
  }
  console.log(`  ${entry.file}: vendor imports ${imports.length ? imports.join(', ') : 'none'}`);
}

const required = {
  'react.js': ['useState', 'useEffect', 'createElement', 'Component', 'Fragment'],
  'react-dom.js': ['createPortal', 'flushSync', 'version'],
  'react-dom-client.js': ['createRoot', 'hydrateRoot'],
  'jsx-runtime.js': ['jsx', 'jsxs', 'Fragment'],
  'jsx-dev-runtime.js': ['jsxDEV']
};
for (const [file, names] of Object.entries(required)) {
  for (const name of names) {
    if (!(discovered[file] || []).includes(name)) {
      throw new Error(`${file} is missing the "${name}" export`);
    }
  }
  console.log(`  ok ${file}: ${required[file].join(', ')}`);
}

await writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log('vendor bundles verified in', OUT_DIR);
