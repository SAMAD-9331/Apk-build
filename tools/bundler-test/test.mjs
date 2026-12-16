// Tests for the pure logic in app/src/main/assets/devserver/bundler.js
// The exact same file runs inside the Android WebView; here we drive it with
// the Node build of esbuild so CI (and a laptop) can catch regressions.
import * as esbuild from 'esbuild';
import * as bundler from '../../app/src/main/assets/devserver/bundler.js';

let failures = 0;
let checks = 0;

function ok(condition, message) {
  checks++;
  if (!condition) {
    failures++;
    console.error('  FAIL  ' + message);
  }
}

function includes(haystack, needle, message) {
  ok(haystack.includes(needle), message + '\n        missing: ' + needle);
}

function excludes(haystack, needle, message) {
  ok(!haystack.includes(needle), message + '\n        unexpected: ' + needle);
}

// engine that mirrors what the WebView does with esbuild.wasm
bundler.setEngine({
  name: 'esbuild-node',
  transform: async (code, fileName, cfg) => {
    const out = await esbuild.transform(code, {
      loader: bundler.loaderFor(fileName),
      format: 'esm',
      target: 'es2020',
      jsx: 'automatic',
      sourcefile: fileName,
      sourcemap: false,
      define: { 'import.meta.env': JSON.stringify(bundler.envObject(cfg)) }
    });
    return out.code;
  }
});

const cfg = {
  deps: { react: '^18.2.0', 'react-dom': '^18.2.0', 'lucide-react': '^0.400.0' },
  alias: [['@', '/src']],
  env: { VITE_APP_TITLE: 'Dev Server Demo' },
  cdn: false // offline: react comes from the bundles shipped inside the APK
};

const cdnCfg = { ...cfg, cdn: true };

const mainTsx = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Camera } from 'lucide-react';
import App from './App';
import './index.css';
import data from './data.json';
import logo from './logo.svg';
import raw from './notes.txt?raw';
import { helper } from '@/lib/helper';

const root = document.getElementById('root')!;
const title: string = import.meta.env.VITE_APP_TITLE;
console.log(React.version, title, import.meta.env.MODE, import.meta.env.DEV, helper(data.title));

createRoot(root).render(<App title={title} logo={logo} icon={<Camera />} raw={raw} />);
`;

console.log('\n[1] Vite + React + TS entry (.tsx)');
const outMain = await bundler.transformCode(mainTsx, '/src/main.tsx', cfg);
includes(outMain, '/__devserver/vendor/react.js', 'react -> vendored module (offline)');
includes(outMain, '/__devserver/vendor/react-dom-client.js', 'react-dom/client -> vendored module');
includes(outMain, '/__devserver/vendor/jsx-runtime.js', 'automatic JSX runtime -> vendored module');
includes(outMain, '/__devserver/vendor/lucide-react.js', 'lucide-react ships inside the APK');
excludes(outMain, 'esm.sh', 'offline output never points at esm.sh');
includes(outMain, '/__devserver/css.js?p=%2Fsrc%2Findex.css', 'css import -> css.js module');
includes(outMain, '/__devserver/json.js?p=%2Fsrc%2Fdata.json', 'json import -> json.js module');
includes(outMain, '/__devserver/asset.js?p=%2Fsrc%2Flogo.svg', 'svg import -> asset.js module');
includes(outMain, '/__devserver/raw.js?p=%2Fsrc%2Fnotes.txt', '?raw import -> raw.js module');
includes(outMain, 'from "/src/lib/helper"', 'tsconfig alias @ -> /src');
excludes(outMain, 'import.meta.env', 'import.meta.env replaced with a real object');
ok(/from ["']\.\/App["']/.test(outMain), 'relative import kept as-is');
includes(outMain, 'VITE_APP_TITLE', 'env vars inlined');
excludes(outMain, 'process.env.NODE_ENV', 'process.env.NODE_ENV replaced');
excludes(outMain, ': string', 'types are stripped');

console.log('\n[1b] CDN mode still works when explicitly enabled');
const outCdn = await bundler.transformCode(mainTsx, '/src/main.tsx', cdnCfg);
includes(outCdn, 'https://esm.sh/react@18', 'cdn mode: react -> esm.sh');
includes(outCdn, 'https://esm.sh/react-dom@18/client', 'cdn mode: react-dom/client -> esm.sh');
includes(outCdn, 'https://esm.sh/lucide-react@0', 'cdn mode: third party version from package.json');

console.log('\n[2] Output parses as valid ES module');
await esbuild.transform(outMain, { loader: 'js', format: 'esm' });
ok(true, 'main.tsx output parses');

console.log('\n[3] Component file (.tsx, no imports of its own)');
const appTsx = `
type Props = { title: string; logo: string; icon: React.ReactNode; raw: string };
export default function App({ title, logo, icon, raw }: Props) {
  const [n, setN] = React.useState<number>(0);
  return (
    <div className="app">
      <h1 onClick={() => setN(n + 1)}>{title} {n}</h1>
      <img src={logo} alt="logo" />
      {icon}
      <pre>{raw}</pre>
    </div>
  );
}
`;
const outApp = await bundler.transformCode(appTsx, '/src/App.tsx', cfg);
includes(outApp, '/__devserver/vendor/jsx-runtime.js', 'App.tsx gets the vendored jsx runtime');
await esbuild.transform(outApp, { loader: 'js', format: 'esm' });
ok(true, 'App.tsx output parses');

console.log('\n[4] Plain .ts file (types only, no JSX)');
const utilTs = `
export interface Item { id: number; name: string }
export function sum(items: Item[]): number {
  return items.reduce((acc, item) => acc + item.id, 0);
}
export enum Kind { A = 'a', B = 'b' }
`;
const outUtil = await bundler.transformCode(utilTs, '/src/lib/helper.ts', cfg);
excludes(outUtil, 'interface Item', 'interface removed');
excludes(outUtil, ': number', 'return type removed');
await esbuild.transform(outUtil, { loader: 'js', format: 'esm' });
ok(true, 'helper.ts output parses');

console.log('\n[5] .js file that uses JSX + a bare import');
const jsFile = `
import { clsx } from 'clsx';
export const Chip = ({ label }) => <span className={clsx('chip')}>{label}</span>;
`;
const outJs = await bundler.transformCode(jsFile, '/src/Chip.js', cfg);
includes(outJs, '/__devserver/missing.js?spec=clsx', 'unknown package -> offline error module');
includes(outJs, 'jsx-runtime', 'jsx allowed in .js');
await esbuild.transform(outJs, { loader: 'js', format: 'esm' });
ok(true, 'Chip.js output parses');

console.log('\n[6] resolveSpec edge cases');
const specs = [
  ['react', '/__devserver/vendor/react.js'],
  ['react-dom', '/__devserver/vendor/react-dom.js'],
  ['@tanstack/react-query', '/__devserver/missing.js?spec=%40tanstack%2Freact-query'],
  ['./styles/app.css', '/__devserver/css.js?p=%2Fsrc%2Fstyles%2Fapp.css'],
  ['../assets/pic.png?url', '/__devserver/asset.js?p=%2Fassets%2Fpic.png'],
  ['https://cdn.example.com/x.js', null],
  ['data:text/javascript,1', null],
  ['#anchor', null],
  ['@/lib/helper', '/src/lib/helper'],
  ['./App', null]
];
for (const [spec, expected] of specs) {
  const got = bundler.resolveSpec(spec, '/src/main.tsx', cfg);
  ok(got === expected, 'resolveSpec(' + spec + ') -> ' + got + ' (expected ' + expected + ')');
}

console.log('\n[7] path helpers');
ok(bundler.normalizePath('/src/a/../b/./c.tsx') === '/src/b/c.tsx', 'normalizePath');
ok(bundler.extOf('/x/y.SVG') === '.svg', 'extOf is lowercase');
ok(bundler.loaderFor('/a/b.tsx') === 'tsx', 'loaderFor tsx');
ok(bundler.loaderFor('/a/b.ts') === 'ts', 'loaderFor ts');
ok(bundler.loaderFor('/a/b.jsx') === 'jsx', 'loaderFor jsx');
ok(bundler.loaderFor('/a/b.js') === 'jsx', 'loaderFor js is permissive');

const nodeEnvCode = await bundler.transformCode(
  'if (process.env.NODE_ENV !== "production") { console.log("dev"); }',
  '/src/env-check.js',
  cfg
);
includes(nodeEnvCode, '"development"', 'NODE_ENV -> development');

console.log('\n[8] bundled packages + missing packages');
ok(bundler.resolveSpec('lucide-react', '/src/a.tsx', cfg) === '/__devserver/vendor/lucide-react.js',
  'lucide-react comes from the APK');
ok(bundler.resolveSpec('react-dom/client', '/src/a.tsx', cfg) === '/__devserver/vendor/react-dom-client.js',
  'react-dom/client comes from the APK');
ok(bundler.resolveSpec('left-pad', '/src/a.tsx', cfg) === '/__devserver/missing.js?spec=left-pad',
  'unknown package -> placeholder module');

const iconCode = await bundler.transformCode(
  "import { Check, X as Close } from 'lucide-react';\nconst a = <Check size={16} />;\nconst b = <Close />;",
  '/src/icons.tsx',
  cfg
);
includes(iconCode, '/__devserver/vendor/lucide-react.js', 'icons resolve to the bundled icon set');

const missingCode = await bundler.transformCode(
  "import { MagicIcon } from 'not-a-real-pkg';\nexport const M = () => <MagicIcon />;",
  '/src/missing.tsx',
  cfg
);
includes(missingCode, 'missing.js?spec=not-a-real-pkg', 'missing package points at the placeholder');
includes(missingCode, 'const { MagicIcon }', 'named import of a missing package is destructured');
ok(!/import\s*\{[^}]*\}\s*from\s*["'][^"']*missing\.js/.test(missingCode),
  'no named import left on the placeholder module');
includes(missingCode, 'MagicIcon', 'the component is still referenced');
ok(Array.isArray(bundler.VENDOR_EXPORTS['react.js']), 'vendor export list is exported for tests');

console.log('\n[8b] rewriteMissingImports patterns');
const rewritten = bundler.rewriteMissingImports(
  'import { A, B as C } from "/__devserver/missing.js?spec=x";\n' +
  'import D, { E } from "/__devserver/missing.js?spec=y";\n' +
  'export { F as G } from "/__devserver/missing.js?spec=z";\n' +
  'export * from "/__devserver/missing.js?spec=w";\n'
);
includes(rewritten, 'const { A, B: C }', 'named import -> destructuring with alias');
includes(rewritten, 'const { E } = D', 'default + named import');
includes(rewritten, 'export { F as G }', 're-export keeps its alias');
ok(!rewritten.includes('export * from'), 'star re-export of a missing package is dropped');
ok(bundler.rewriteMissingImports('const x = 1;') === 'const x = 1;', 'plain code untouched');

console.log('\n[9] JSON env object');
const env = bundler.envObject({ env: { VITE_X: '1' } });
ok(env.MODE === 'development' && env.DEV === true && env.PROD === false, 'vite env defaults');
ok(env.VITE_X === '1', 'custom env passthrough');

console.log('\n--------------------------------------------');
if (failures) {
  console.error(failures + ' of ' + checks + ' checks FAILED');
  process.exit(1);
}
console.log('all ' + checks + ' checks passed');
