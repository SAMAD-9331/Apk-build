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
  'jsx-dev-runtime.js',
  'lucide-react.js'
];
const MISSING_MODULE = path.resolve('../../app/src/main/assets/devserver/missing.js');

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

  // the placeholder module is a static asset, copy it next to the vendor files
  const missingCopy = path.join(dir, 'missing.js');
  await cp(MISSING_MODULE, missingCopy);
  const missingText = (await readFile(missingCopy, 'utf8')).split('/__devserver/vendor/').join('./');
  await writeFile(missingCopy, missingText, 'utf8');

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

  // 3b. the bundled icon set really renders an <svg>
  const icons = await import(pathToFileURL(path.join(dir, 'lucide-react.js')).href);
  ok('lucide-react ships named icons', icons.Check !== undefined && icons.Check !== null,
    typeof icons.Check);
  ok('lucide-react has many exports', Object.keys(icons).length > 1000, String(Object.keys(icons).length));

  const iconsFile = path.join(dir, 'icons.mjs');
  await writeFile(
    iconsFile,
    `import { createRoot } from "./react-dom-client.js";
import { jsx } from "./jsx-runtime.js";
import { Check, Play } from "./lucide-react.js";

const host = document.createElement("div");
host.id = "icons";
document.body.appendChild(host);
createRoot(host).render(jsx("div", { children: [jsx(Check, { size: 16 }), jsx(Play, { size: 24 })] }));
`,
    'utf8'
  );
  await import(pathToFileURL(iconsFile).href);
  await tick();
  const iconsHost = win.document.getElementById('icons');
  ok('icons render as svg', (iconsHost.querySelectorAll('svg').length || 0) >= 2,
    iconsHost.innerHTML.slice(0, 120));

  // 3c. a package the APK does not have must not blank the page
  const stubFile = path.join(dir, 'stub-check.mjs');
  await writeFile(
    stubFile,
    `import { createRoot } from "./react-dom-client.js";
import { jsx } from "./jsx-runtime.js";
// the dev server rewrites named imports of a missing package like this
import __missingPkg from "./missing.js?spec=not-a-real-pkg";
const { DefinitelyNotAnIcon, someFn } = __missingPkg;

const host = document.createElement("div");
host.id = "stub";
document.body.appendChild(host);
createRoot(host).render(jsx(DefinitelyNotAnIcon, { size: 16 }));
globalThis.__stubFnResult = someFn();
`,
    'utf8'
  );
  let stubError = null;
  try {
    await import(pathToFileURL(stubFile).href);
  } catch (error) {
    stubError = error;
  }
  ok('missing package module imports without throwing', stubError === null, String(stubError && stubError.message));
  await tick();
  const stubHost = win.document.getElementById('stub');
  ok('missing component renders a placeholder instead of crashing',
    !!stubHost.querySelector('[data-missing-package="not-a-real-pkg"]'), stubHost.innerHTML.slice(0, 120));
  ok('missing functions are harmless', globalThis.__stubFnResult === undefined, String(globalThis.__stubFnResult));
  ok('missing package shows a dismissible bar', !!win.document.getElementById('__devserver_missing_pkg'));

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

  // 5. the injected overlay turns a white screen into a readable report
  const overlayPath = path.resolve('../../app/src/main/assets/devserver/overlay.js');
  const overlaySource = await readFile(overlayPath, 'utf8');
  const overlayDom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://127.0.0.1:8080/',
    runScripts: 'dangerously'
  });
  const overlayWin = overlayDom.window;
  overlayWin.eval(overlaySource);

  overlayWin.__devServerError('ResizeObserver loop completed with undelivered notifications.');
  ok('benign resize noise shows no panel',
    !overlayWin.document.getElementById('__devserver_overlay'));

  overlayWin.__devServerError('boom: real error');
  const errorPanel = overlayWin.document.getElementById('__devserver_overlay');
  ok('real error is shown', !!errorPanel && /boom/.test(errorPanel.textContent), String(errorPanel && errorPanel.textContent));

  errorPanel.remove();
  overlayWin.__devServerMissing = { 'not-a-real-pkg': true };
  const report = overlayWin.__devServerReport();
  ok('white screen report names the problem', /render nahi hua/i.test(report), report.slice(0, 80));
  ok('white screen report lists missing packages', /not-a-real-pkg/.test(report), report);
  ok('white screen report is visible on the page',
    !!overlayWin.document.getElementById('__devserver_overlay'));

  console.log(`\n${checks} runtime checks passed`);
}

main().catch((error) => {
  console.error(String(error && error.message ? error.message : error));
  process.exit(1);
});
