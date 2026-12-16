// Runtime test for the vendored modules that ship inside the APK.
//
// The static checks in build-vendor.mjs only look at text; a broken CommonJS
// interop (esbuild's `__require`, which throws "Dynamic require of ... is not
// supported") still looked fine on paper. This test actually *runs* the shipped
// files: they are copied, their `/__devserver/vendor/` URLs are rewritten to
// relative paths, and a small React app is rendered in jsdom.
import { mkdtemp, readFile, writeFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const VENDOR_DIR = path.resolve('../../app/src/main/assets/devserver/vendor');
const FILES = [
  'react.js',
  'react-dom.js',
  'react-dom-client.js',
  'jsx-runtime.js',
  'jsx-dev-runtime.js'
];

let checks = 0;
function ok(label, condition, detail = '') {
  checks += 1;
  if (!condition) {
    throw new Error(`FAIL  ${label}${detail ? ' -> ' + detail : ''}`);
  }
  console.log(`PASS  ${label}`);
}

async function main() {
  const dir = await mkdtemp(path.join(tmpdir(), 'vendor-runtime-'));
  for (const file of FILES) {
    await cp(path.join(VENDOR_DIR, file), path.join(dir, file));
  }

  // rewrite the browser URLs into relative imports so node can load the files
  for (const file of FILES) {
    const full = path.join(dir, file);
    const text = await readFile(full, 'utf8');
    await writeFile(full, text.split('/__devserver/vendor/').join('./'), 'utf8');
  }

  // 1. the shipped files must not contain a CommonJS require shim
  for (const file of FILES) {
    const text = await readFile(path.join(dir, file), 'utf8');
    ok(`${file} has no dynamic require`, !/Dynamic require of|__require\(/.test(text));
  }

  // 2. the browser-URL imports must be static ESM imports
  const clientText = await readFile(path.join(VENDOR_DIR, 'react-dom-client.js'), 'utf8');
  ok(
    'react-dom-client imports react-dom statically',
    /import\s*\*\s*as\s*\w+\s*from\s*"\/__devserver\/vendor\/react-dom\.js"/.test(clientText)
  );
  const domText = await readFile(path.join(VENDOR_DIR, 'react-dom.js'), 'utf8');
  ok(
    'react-dom imports react statically',
    /import\s*\*\s*as\s*\w+\s*from\s*"\/__devserver\/vendor\/react\.js"/.test(domText)
  );

  // 3. run a real React app in jsdom using the shipped files
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true
  });
  const win = dom.window;
  const globals = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'CustomEvent',
    'MutationObserver',
    'getComputedStyle',
    'requestAnimationFrame',
    'cancelAnimationFrame'
  ];
  for (const name of globals) {
    const value = name === 'window' ? win : win[name];
    const bound = typeof value === 'function' ? value.bind(win) : value;
    // node >= 21 defines some of these as getter-only properties
    try {
      globalThis[name] = bound;
    } catch (error) {
      Object.defineProperty(globalThis, name, { value: bound, configurable: true, writable: true });
    }
  }

  const appFile = path.join(dir, 'app.mjs');
  await writeFile(
    appFile,
    `import { createRoot } from "./react-dom-client.js";
import { useState } from "./react.js";
import { jsx, jsxs } from "./jsx-runtime.js";

function App() {
  const [count, setCount] = useState(0);
  return jsxs("div", {
    id: "app",
    children: [
      "count: " + count,
      jsx("button", { id: "add", onClick: () => setCount(count + 1), children: "add" })
    ]
  });
}

const root = createRoot(document.getElementById("root"));
root.render(jsx(App, {}));
export { App, root };
`,
    'utf8'
  );

  const app = await import(pathToFileURL(appFile).href);

  const tick = () => new Promise((resolve) => setTimeout(resolve, 120));
  await tick();

  ok('module exports a React component', typeof app.App === 'function');
  const root = win.document.getElementById('root');
  ok('createRoot + jsx-runtime rendered into the DOM', /count: 0/.test(root.textContent || ''), root.innerHTML);
  ok('jsx-runtime created the element tree', !!win.document.getElementById('app'));

  const button = win.document.getElementById('add');
  ok('button rendered', !!button);
  button.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  await tick();

  ok('useState updated the DOM after a click', /count: 1/.test(root.textContent || ''), root.textContent);

  // 4. react must be a single instance (two copies break hooks)
  const reactDirect = await import(pathToFileURL(path.join(dir, 'react.js')).href);
  const reactDom = await import(pathToFileURL(path.join(dir, 'react-dom.js')).href);
  ok('react version is exposed', reactDirect.version === '18.3.1', reactDirect.version);
  ok(
    'react-dom is the matching 18.x build',
    typeof reactDom.version === 'string' && reactDom.version.startsWith('18.'),
    reactDom.version
  );
  ok(
    'createElement from react works with react-dom',
    !!reactDirect.createElement && typeof reactDom.createPortal === 'function'
  );

  console.log(`\n${checks} runtime checks passed`);
}

main().catch((error) => {
  console.error(String(error && error.message ? error.message : error));
  process.exit(1);
});
