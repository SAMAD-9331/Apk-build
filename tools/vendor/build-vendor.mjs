// Builds the offline "vendor" ESM modules that ship inside the APK.
//
// Why: a Vite project usually imports react / react-dom / react/jsx-runtime but
// its zip rarely contains node_modules. Shipping pre-bundled copies lets the
// dev server work with **no internet at all**.
//
// react, react-dom and the jsx runtimes are CommonJS packages, so they have to
// be converted carefully:
//
//   1. one bundle per module, format=esm
//   2. cross-package references (react-dom -> react, client -> react-dom) are
//      NOT left as externals: in ESM output esbuild turns a CJS `require()` of
//      an external into `__require(url)`, which throws
//      "Dynamic require of ... is not supported" in the browser
//   3. instead every reference is resolved to a tiny **static shim**
//        import * as NS from "/__devserver/vendor/react.js";
//        export const useState = NS.useState;
//        ...
//      so the browser sees a normal `import`, and every vendored file shares
//      ONE React instance (two copies would break hooks)
//
// The shim needs the real export names, so each package is first built and
// imported in node to enumerate them.
import * as esbuild from 'esbuild';
import { mkdir, writeFile, readFile, mkdtemp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const OUT_DIR = path.resolve('../../app/src/main/assets/devserver/vendor');
const VENDOR_PREFIX = '/__devserver/vendor/';
const nsRequire = createRequire(import.meta.url);

// spec -> vendored file it maps to (and the export names, filled in as we go)
const MODULES = {
  react: { file: 'react.js', url: VENDOR_PREFIX + 'react.js', names: [] },
  'react-dom': { file: 'react-dom.js', url: VENDOR_PREFIX + 'react-dom.js', names: [] }
};

const PACKAGES = [
  { spec: 'react', file: 'react.js', shims: [] },
  { spec: 'react-dom', file: 'react-dom.js', shims: ['react'] },
  { spec: 'react-dom/client', file: 'react-dom-client.js', shims: ['react', 'react-dom'] },
  { spec: 'react/jsx-runtime', file: 'jsx-runtime.js', shims: ['react'] },
  { spec: 'react/jsx-dev-runtime', file: 'jsx-dev-runtime.js', shims: ['react'] },
  // very common icon set: ESM only, react is shimmed to the vendored copy
  { spec: 'lucide-react', file: 'lucide-react.js', shims: ['react'], esmOnly: true }
];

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

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function shimSource(url, names) {
  return (
    `import * as NS from ${JSON.stringify(url)};\n` +
    names.map((name) => `export const ${name} = NS.${name};`).join('\n') +
    `\nexport default NS;\n`
  );
}

function shimPlugin(shims) {
  const specs = Object.keys(shims);
  return {
    name: 'vendor-shim',
    setup(build) {
      // url imports inside a shim stay as real (external) browser imports
      build.onResolve({ filter: /^\/__devserver\/vendor\// }, (args) => ({
        path: args.path,
        external: true
      }));
      if (!specs.length) {
        return;
      }
      build.onResolve({ filter: new RegExp(`^(${specs.map(escapeRegExp).join('|')})$`) }, (args) => ({
        path: args.path,
        namespace: 'vendor-shim'
      }));
      build.onLoad({ filter: /.*/, namespace: 'vendor-shim' }, (args) => {
        const entry = MODULES[args.path];
        if (!entry) {
          throw new Error(`no vendor shim registered for ${args.path}`);
        }
        return {
          contents: shimSource(entry.url, entry.names),
          loader: 'js',
          resolveDir: path.resolve('.')
        };
      });
    }
  };
}

async function bundle(source, shims) {
  const map = {};
  for (const spec of shims) {
    map[spec] = MODULES[spec];
  }
  const result = await esbuild.build({
    ...baseOptions,
    stdin: {
      contents: source,
      resolveDir: path.resolve('.'),
      sourcefile: 'vendor-entry.js',
      loader: 'js'
    },
    plugins: [shimPlugin(map)]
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
const namesByFile = {};

for (const entry of PACKAGES) {
  const realPath = nsRequire.resolve(entry.spec);

  // pass 1: enumerate the runtime export names (no shims, inlined deps)
  const probe = await bundle(
    `import * as NS from ${JSON.stringify(realPath)};\nexport default NS;\n`,
    []
  );
  const probeFile = path.join(scratch, entry.file.replace('.js', '.probe.mjs'));
  await writeFile(probeFile, probe, 'utf8');
  const probeModule = await import(pathToFileURL(probeFile).href);
  const names = exportNames(probeModule.default || {});
  if (!names.length) {
    throw new Error(`no exports discovered for ${entry.spec}`);
  }
  if (MODULES[entry.spec]) {
    MODULES[entry.spec].names = names;
  }
  namesByFile[entry.file] = names;

  // pass 2: the real bundle, cross-package refs via static shims
  const source =
    `import * as NS from ${JSON.stringify(realPath)};\n` +
    `export default NS;\n` +
    names.map((name) => `export const ${name} = NS.${name};`).join('\n') +
    '\n';
  const output = await bundle(source, entry.shims);

  if (output.includes('Dynamic require of')) {
    throw new Error(`${entry.file} still contains a dynamic require (${entry.spec})`);
  }

  await writeFile(path.join(OUT_DIR, entry.file), output, 'utf8');
  // the icon set has ~3000 exports: keep the manifest readable
  manifest[entry.file] = {
    bytes: output.length,
    exportCount: names.length,
    exports: names.length <= 120 ? names : undefined,
    esmOnly: entry.esmOnly === true
  };
  console.log(
    `built ${entry.file.padEnd(22)} ${(output.length / 1024).toFixed(1).padStart(7)} kB  ` +
      `${names.length} exports`
  );
}

// sanity checks: only static vendor imports, all pointing at shipped files
const shippable = new Set(PACKAGES.map((p) => p.file));
for (const entry of PACKAGES) {
  const text = await readFile(path.join(OUT_DIR, entry.file), 'utf8');
  const imports = [...text.matchAll(/(?:from|import)\s*"(\/__devserver\/vendor\/[^"]+)"/g)].map((m) => m[1]);
  for (const ref of imports) {
    const name = ref.replace(VENDOR_PREFIX, '');
    if (!shippable.has(name)) {
      throw new Error(`${entry.file} imports ${ref} which is not shipped`);
    }
  }
  if (/__require\(|Dynamic require of/.test(text)) {
    throw new Error(`${entry.file} contains a CommonJS require shim`);
  }
  console.log(`  ${entry.file}: vendor imports ${imports.length ? [...new Set(imports)].join(', ') : 'none'}`);
}

const required = {
  'react.js': [
    'useState',
    'useEffect',
    'createElement',
    'Component',
    'Fragment',
    '__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED'
  ],
  'react-dom.js': ['createPortal', 'flushSync', 'version', 'createRoot'],
  'react-dom-client.js': ['createRoot', 'hydrateRoot'],
  'jsx-runtime.js': ['jsx', 'jsxs', 'Fragment'],
  'jsx-dev-runtime.js': ['jsxDEV']
};
for (const [file, names] of Object.entries(required)) {
  const known = namesByFile[file] || [];
  for (const name of names) {
    if (!known.includes(name)) {
      throw new Error(`${file} is missing the "${name}" export`);
    }
  }
  console.log(`  ok ${file}: ${names.join(', ')}`);
}

await writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log('vendor bundles verified in', OUT_DIR);
