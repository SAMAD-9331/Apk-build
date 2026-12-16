// bundler.js
// ---------------------------------------------------------------------------
// Runs inside the app's hidden WebView. The page itself is served by the app's
// own HTTP server (http://127.0.0.1:PORT/__devserver/bundler.html) so fetch()
// and WASM streaming work with a normal http origin.
//
// Two modes:
//
//   transform mode (default, no node_modules in the project)
//     one request per file: ts/tsx/jsx/js -> browser ESM
//     bare imports -> bundled vendor modules shipped in the APK (react family)
//                    or esm.sh when the user explicitly enables the CDN
//                    or a clear "not available offline" module
//
//   bundle mode (when the project has node_modules)
//     esbuild.build() the entry point once, resolving every import from the
//     project folder -> single bundle.js (+ css). Fully offline, any package.
//
// The pure functions are shared with the node tests in tools/bundler-test.
// ---------------------------------------------------------------------------

var ASSET_EXT = [
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.avif', '.ico', '.bmp', '.tiff',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp3', '.wav', '.ogg', '.mp4', '.webm', '.pdf', '.wasm'
];

var STYLE_EXT = ['.css', '.scss', '.sass', '.less', '.styl'];

// Pre-bundled inside the APK (tools/vendor/build-vendor.mjs) -> works offline.
var VENDOR = {
  'react': '/__devserver/vendor/react.js',
  'react-dom': '/__devserver/vendor/react-dom.js',
  'react-dom/client': '/__devserver/vendor/react-dom-client.js',
  'react/jsx-runtime': '/__devserver/vendor/jsx-runtime.js',
  'react/jsx-dev-runtime': '/__devserver/vendor/jsx-dev-runtime.js',
  // icon set is ESM only and has ~3000 named exports, so it is served as a real
  // module instead of going through an export-name shim
  'lucide-react': '/__devserver/vendor/lucide-react.js'
};

var VENDOR_ESM_ONLY = {
  '/__devserver/vendor/lucide-react.js': true
};

// Runtime export names of the vendored modules (tools/vendor/build-vendor.mjs
// writes the same list into vendor/manifest.json; the node tests check that
// both stay in sync).
//
// Bundle mode resolves `react` etc. to a small ESM shim built from these names
// instead of marking the module external: esbuild turns a CommonJS
// `require("react")` of an external into `__require(url)`, which throws
// "Dynamic require of ... is not supported" in the browser.
export var VENDOR_EXPORTS = {
  'react.js': [
    'Children', 'Component', 'Fragment', 'Profiler', 'PureComponent', 'StrictMode', 'Suspense',
    '__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED', 'act', 'cloneElement', 'createContext',
    'createElement', 'createFactory', 'createRef', 'forwardRef', 'isValidElement', 'lazy', 'memo',
    'startTransition', 'unstable_act', 'useCallback', 'useContext', 'useDebugValue',
    'useDeferredValue', 'useEffect', 'useId', 'useImperativeHandle', 'useInsertionEffect',
    'useLayoutEffect', 'useMemo', 'useReducer', 'useRef', 'useState', 'useSyncExternalStore',
    'useTransition', 'version'
  ],
  'react-dom.js': [
    '__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED', 'createPortal', 'createRoot',
    'findDOMNode', 'flushSync', 'hydrate', 'hydrateRoot', 'render', 'unmountComponentAtNode',
    'unstable_batchedUpdates', 'unstable_renderSubtreeIntoContainer', 'version'
  ],
  'react-dom-client.js': ['createRoot', 'hydrateRoot'],
  'jsx-runtime.js': ['Fragment', 'jsx', 'jsxs'],
  'jsx-dev-runtime.js': ['Fragment', 'jsxDEV']
};

var VENDOR_URL_PREFIX = '/__devserver/vendor/';

/** Static ESM re-export shim for one vendored module url. */
function vendorShimSource(url) {
  var file = url.substring(VENDOR_URL_PREFIX.length);
  var names = VENDOR_EXPORTS[file] || [];
  var lines = ['import * as NS from ' + JSON.stringify(url) + ';'];
  lines.push('export default NS.default || NS;');
  for (var i = 0; i < names.length; i++) {
    lines.push('export const ' + names[i] + ' = NS.' + names[i] + ';');
  }
  return lines.join('\n') + '\n';
}

// '' first: an import can already carry its extension (./cjs/x.production.min.js)
var RESOLVE_EXTS = ['', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.json', '.css'];
var INDEX_EXTS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.json'];

var engine = null; // { name, transform(code,file,cfg), build(options) }

export function setEngine(next) {
  engine = next;
}

export function getEngineName() {
  return engine ? engine.name : 'none';
}

export function isReady() {
  return !!engine;
}

// ------------------------------------------------------------------ helpers

function splitQuery(spec) {
  var i = spec.indexOf('?');
  if (i < 0) return [spec, ''];
  return [spec.slice(0, i), spec.slice(i + 1)];
}

export function extOf(path) {
  var clean = String(path).split('#')[0].split('?')[0];
  var dot = clean.lastIndexOf('.');
  var slash = clean.lastIndexOf('/');
  return dot > slash ? clean.slice(dot).toLowerCase() : '';
}

function dirOf(path) {
  var i = path.lastIndexOf('/');
  if (i <= 0) return '/';
  return path.slice(0, i);
}

export function normalizePath(path) {
  var absolute = String(path).charAt(0) === '/';
  var segments = String(path).split('/');
  var out = [];
  for (var i = 0; i < segments.length; i++) {
    var seg = segments[i];
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return (absolute ? '/' : '') + out.join('/');
}

function joinPath(base, relative) {
  if (!relative) return normalizePath(base);
  if (relative.charAt(0) === '/') return normalizePath(relative);
  return normalizePath(base + '/' + relative);
}

function majorOf(range) {
  var match = String(range).match(/(\d+)/);
  return match ? match[1] : null;
}

/** react@18.2.0 + react-dom/client  ->  https://esm.sh/react-dom@18/client */
export function cdnUrl(spec, cfg) {
  var parts = spec.split('/');
  var pkg;
  var sub;
  if (spec.charAt(0) === '@') {
    pkg = parts.slice(0, 2).join('/');
    sub = parts.slice(2).join('/');
  } else {
    pkg = parts[0];
    sub = parts.slice(1).join('/');
  }
  var deps = (cfg && cfg.deps) || {};
  var url = 'https://esm.sh/' + pkg;
  if (deps[pkg]) {
    var major = majorOf(deps[pkg]);
    if (major) url += '@' + major;
  }
  if (sub) url += '/' + sub;
  return url;
}

function aliasTarget(path, cfg) {
  var aliases = (cfg && cfg.alias) || [];
  for (var i = 0; i < aliases.length; i++) {
    var prefix = aliases[i][0];
    var target = aliases[i][1];
    if (!prefix) continue;
    if (path === prefix) return target;
    if (path.indexOf(prefix + '/') === 0) return target + path.slice(prefix.length);
  }
  return null;
}

function missingModuleUrl(spec) {
  return '/__devserver/missing.js?spec=' + encodeURIComponent(spec);
}

/**
 * Bare specifier resolution for transform mode (no bundling).
 * @return rewritten specifier, or null to keep the original one.
 */
export function resolveSpec(spec, fileName, cfg) {
  if (!spec) return null;
  if (/^(https?:|data:|blob:|file:|#|\/\/)/i.test(spec)) return null;

  var split = splitQuery(spec);
  var path = split[0];
  var query = split[1];

  var isRelative = path.charAt(0) === '.' || path.charAt(0) === '/';
  var absolutePath;
  if (isRelative) {
    absolutePath = path.charAt(0) === '/'
      ? normalizePath(path)
      : normalizePath(dirOf(fileName || '/index.js') + '/' + path);
  } else {
    var aliased = aliasTarget(path, cfg);
    if (aliased) {
      absolutePath = normalizePath(aliased);
    } else if ((cfg && cfg.cdn) === true) {
      return cdnUrl(path, cfg); // explicitly opted in to the CDN
    } else if (VENDOR[path]) {
      return VENDOR[path]; // bundled inside the app -> offline
    } else {
      return missingModuleUrl(path);
    }
  }

  var encoded = '/__devserver/';
  var q = (query || '').toLowerCase();
  if (q === 'url' || q === 'inline' || q === 'no-inline') {
    return encoded + 'asset.js?p=' + encodeURIComponent(absolutePath);
  }
  if (q === 'raw' || q === 'text') {
    return encoded + 'raw.js?p=' + encodeURIComponent(absolutePath);
  }

  var ext = extOf(absolutePath);
  if (STYLE_EXT.indexOf(ext) >= 0) {
    return encoded + 'css.js?p=' + encodeURIComponent(absolutePath);
  }
  if (ext === '.json') {
    return encoded + 'json.js?p=' + encodeURIComponent(absolutePath);
  }
  if (ASSET_EXT.indexOf(ext) >= 0) {
    return encoded + 'asset.js?p=' + encodeURIComponent(absolutePath);
  }
  // Plain relative import -> leave untouched, the browser resolves it against
  // the module URL. An alias (@/components/x) must become a server-root path.
  return isRelative ? null : absolutePath;
}

export function envObject(cfg) {
  var env = {
    MODE: 'development',
    DEV: true,
    PROD: false,
    BASE_URL: '/'
  };
  var extra = (cfg && cfg.env) || {};
  for (var key in extra) {
    if (Object.prototype.hasOwnProperty.call(extra, key)) env[key] = extra[key];
  }
  return env;
}

var IMPORT_RE = /(\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'])([^"'\n]+)\2/g;

export function rewriteImports(code, fileName, cfg) {
  var withEnv = String(code)
    .replace(/import\.meta\.env/g, JSON.stringify(envObject(cfg)))
    .replace(/process\.env\.NODE_ENV/g, '"development"');
  return withEnv.replace(IMPORT_RE, function (whole, lead, quote, spec) {
    var replaced = resolveSpec(spec, fileName, cfg);
    if (!replaced) return whole;
    return lead + quote + replaced + quote;
  });
}

// --------------------------------------------------------------- transform

export function loaderFor(fileName) {
  var name = String(fileName || '').toLowerCase();
  if (/\.tsx$/.test(name)) return 'tsx';
  if (/\.ts$/.test(name) || /\.mts$/.test(name) || /\.cts$/.test(name)) return 'ts';
  if (/\.css$/.test(name)) return 'css';
  if (/\.json$/.test(name)) return 'json';
  return 'jsx'; // .js / .jsx / .mjs: permissive, JSX allowed
}

function loaderForBundle(fileName) {
  var name = String(fileName || '').toLowerCase();
  if (/\.tsx$/.test(name)) return 'tsx';
  if (/\.ts$/.test(name) || /\.mts$/.test(name) || /\.cts$/.test(name)) return 'ts';
  if (/\.jsx$/.test(name)) return 'jsx';
  if (/\.css$/.test(name)) return 'css';
  if (/\.json$/.test(name)) return 'json';
  if (/\.txt$/.test(name) || /\.md$/.test(name)) return 'text';
  return 'js';
}

function defineFor(cfg) {
  return {
    'import.meta.env': JSON.stringify(envObject(cfg)),
    'process.env.NODE_ENV': '"development"'
  };
}

var MISSING_MODULE_PATH = '/__devserver/missing.js';

/**
 * Swap `import { Check } from "/__devserver/missing.js?..."` for a default
 * import + destructuring. A placeholder module cannot provide real named
 * exports, and a missing named export is a hard SyntaxError that blanks the
 * whole page.
 */
export function rewriteMissingImports(code) {
  var text = String(code);
  if (text.indexOf(MISSING_MODULE_PATH) < 0) {
    return text;
  }
  var counter = 0;

  function isMissing(quoted) {
    return quoted.slice(1, -1).indexOf(MISSING_MODULE_PATH) === 0;
  }
  function bindings(list) {
    return list
      .split(',')
      .map(function (part) { return part.trim(); })
      .filter(Boolean)
      .map(function (part) { return part.replace(/\s+as\s+/g, ': '); })
      .join(', ');
  }
  function exportNames(list) {
    return list
      .split(',')
      .map(function (part) { return part.trim(); })
      .filter(Boolean)
      .join(', ');
  }

  // import Def, { A as B } from "missing"
  text = text.replace(
    /(^|\n)[ \t]*import[ \t]+([A-Za-z_$][\w$]*)[ \t]*,[ \t]*\{([^{}]*)\}[ \t]*from[ \t]*("[^"]+");?/g,
    function (whole, lead, def, list, quoted) {
      if (!isMissing(quoted)) return whole;
      counter += 1;
      return lead + 'import ' + def + ' from ' + quoted + ';\nconst { ' + bindings(list)
        + ' } = ' + def + ';';
    }
  );

  // import { A as B } from "missing"
  text = text.replace(
    /(^|\n)[ \t]*import[ \t]*\{([^{}]*)\}[ \t]*from[ \t]*("[^"]+");?/g,
    function (whole, lead, list, quoted) {
      if (!isMissing(quoted)) return whole;
      counter += 1;
      var local = '__missingPkg' + counter;
      return lead + 'import ' + local + ' from ' + quoted + ';\nconst { ' + bindings(list)
        + ' } = ' + local + ';';
    }
  );

  // export { A as B } from "missing"
  text = text.replace(
    /(^|\n)[ \t]*export[ \t]*\{([^{}]*)\}[ \t]*from[ \t]*("[^"]+");?/g,
    function (whole, lead, list, quoted) {
      if (!isMissing(quoted)) return whole;
      counter += 1;
      var local = '__missingPkg' + counter;
      return lead + 'import ' + local + ' from ' + quoted + ';\nconst { ' + bindings(list)
        + ' } = ' + local + ';\nexport { ' + exportNames(list) + ' };';
    }
  );

  // export * from "missing": a proxy cannot be star re-exported
  text = text.replace(
    /(^|\n)[ \t]*export[ \t]*\*[ \t]*from[ \t]*("[^"]+");?/g,
    function (whole, lead, quoted) {
      if (!isMissing(quoted)) return whole;
      return lead + '/* dev-server: skipped re-export from a missing package */';
    }
  );

  return text;
}

export async function transformCode(code, fileName, cfg) {
  if (!engine) throw new Error('bundler engine not ready');
  var js = await engine.transform(code, fileName, cfg);
  return rewriteMissingImports(rewriteImports(js, fileName, cfg));
}

// ------------------------------------------------------------ bundle mode

/**
 * File system access used by the bundler. Abstracted so the same code runs in
 * the WebView (http) and in node (tests).
 *   readText(path)  -> Promise<string|null>
 *   readBytes(path) -> Promise<Uint8Array|null>
 */
export function httpIO(origin) {
  var base = origin || '';
  function get(path) {
    return fetch(base + '/__raw?p=' + encodeURIComponent(path), { cache: 'no-store' });
  }
  return {
    readText: async function (path) {
      var response = await get(path);
      if (!response.ok) return null;
      return response.text();
    },
    readBytes: async function (path) {
      var response = await get(path);
      if (!response.ok) return null;
      return new Uint8Array(await response.arrayBuffer());
    }
  };
}

async function probeFile(base, io) {
  for (var i = 0; i < RESOLVE_EXTS.length; i++) {
    var candidate = base + RESOLVE_EXTS[i];
    var text = await io.readText(candidate);
    if (text != null) return candidate;
  }
  return null;
}

async function probeIndex(dir, io) {
  for (var i = 0; i < INDEX_EXTS.length; i++) {
    var candidate = dir + '/index' + INDEX_EXTS[i];
    var text = await io.readText(candidate);
    if (text != null) return candidate;
  }
  return null;
}

async function probeFileOrDir(base, io) {
  var file = await probeFile(base, io);
  if (file) return file;
  return probeIndex(base, io);
}

function pickCondition(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    for (var i = 0; i < value.length; i++) {
      var nested = pickCondition(value[i]);
      if (nested) return nested;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    var order = ['browser', 'import', 'module', 'default', 'require'];
    for (var k = 0; k < order.length; k++) {
      if (value[order[k]] != null) {
        var picked = pickCondition(value[order[k]]);
        if (picked) return picked;
      }
    }
  }
  return null;
}

export function packageEntry(pkg, subPath) {
  if (!pkg || typeof pkg !== 'object') return null;
  var exportsField = pkg.exports;
  var key = subPath ? './' + subPath : '.';
  var target = null;

  if (typeof exportsField === 'string') {
    if (!subPath) target = exportsField;
  } else if (exportsField && typeof exportsField === 'object') {
    var hasSubpathKeys = Object.keys(exportsField).some(function (name) {
      return name === '.' || name.indexOf('./') === 0;
    });
    if (hasSubpathKeys) {
      if (exportsField[key] != null) target = pickCondition(exportsField[key]);
    } else if (!subPath) {
      target = pickCondition(exportsField);
    }
  }

  if (!target) {
    if (subPath) {
      target = subPath;
    } else {
      target = pkg.browser || pkg.module || pkg.main || 'index.js';
      if (typeof target !== 'string') target = 'index.js';
    }
  }
  return target;
}

async function resolveFromNodeModules(spec, importer, io) {
  var parts = spec.split('/');
  var pkgName;
  var subPath;
  if (spec.charAt(0) === '@') {
    pkgName = parts.slice(0, 2).join('/');
    subPath = parts.slice(2).join('/');
  } else {
    pkgName = parts[0];
    subPath = parts.slice(1).join('/');
  }

  var roots = [];
  var dir = dirOf(importer || '/index.tsx');
  while (dir && dir !== '/') {
    roots.push(dir);
    dir = dirOf(dir);
  }
  roots.push('/');

  for (var i = 0; i < roots.length; i++) {
    var prefix = roots[i] === '/' ? '' : roots[i];
    var pkgDir = prefix + '/node_modules/' + pkgName;
    var pkgText = await io.readText(pkgDir + '/package.json');
    if (pkgText == null) continue;

    var pkg = {};
    try {
      pkg = JSON.parse(pkgText);
    } catch (ignored) {
      pkg = {};
    }

    var target = packageEntry(pkg, subPath);
    if (target) {
      var found = await probeFileOrDir(joinPath(pkgDir, target), io);
      if (found) return found;
    }
    var dirIndex = await probeIndex(pkgDir + (subPath ? '/' + subPath : ''), io);
    if (dirIndex) return dirIndex;
  }
  return null;
}

/**
 * Resolve one import for bundle mode.
 * @return { path } | { external: true, path } | { error: string }
 */
export async function resolveForBundle(spec, importer, cfg, io) {
  if (/^(https?:|data:|blob:)/i.test(spec)) {
    return { external: true, path: spec };
  }

  var split = splitQuery(spec);
  var clean = split[0];
  var query = (split[1] || '').toLowerCase();

  if (clean.charAt(0) === '.' || clean.charAt(0) === '/') {
    var base = clean.charAt(0) === '/'
      ? normalizePath(clean)
      : normalizePath(dirOf(importer || '/index.tsx') + '/' + clean);
    var file = await probeFileOrDir(base, io);
    if (file) return { path: file, query: query };
    return { error: 'Import nahi mila: "' + spec + '" (importer: ' + importer + ')' };
  }

  var local = await resolveFromNodeModules(clean, importer, io);
  if (local) return { path: local, query: query };

  var aliased = aliasTarget(clean, cfg);
  if (aliased) {
    var aliasedFile = await probeFileOrDir(normalizePath(aliased), io);
    if (aliasedFile) return { path: aliasedFile, query: query };
  }

  if (VENDOR[clean]) {
    if (VENDOR_ESM_ONLY[VENDOR[clean]]) {
      return { external: true, path: VENDOR[clean] };
    }
    return { vendor: VENDOR[clean], path: VENDOR[clean] };
  }
  if (cfg && cfg.cdn === true) {
    return { external: true, path: cdnUrl(clean, cfg) };
  }
  return {
    error: 'Offline mode: package "' + clean + '" zip me nahi mila.\n' +
      'node_modules zip me daal do (bundle mode), ya app me "Allow CDN (internet)" on karo.'
  };
}

async function loadForBundle(path, query, io) {
  var ext = extOf(path);

  if (query === 'raw' || query === 'text') {
    var rawText = await io.readText(path);
    if (rawText == null) return { errors: [{ text: 'missing file: ' + path }] };
    return { contents: rawText, loader: 'text' };
  }

  if (ASSET_EXT.indexOf(ext) >= 0 || query === 'url') {
    var bytes = await io.readBytes(path);
    if (bytes == null) return { errors: [{ text: 'missing asset: ' + path }] };
    if (bytes.length <= 512 * 1024) {
      return { contents: bytes, loader: 'dataurl' };
    }
    // big asset: hand the browser a URL instead of a huge data url
    return {
      contents: 'export default "/__raw?p=' + encodeURIComponent(path) + '";\n',
      loader: 'js'
    };
  }

  var text = await io.readText(path);
  if (text == null) return { errors: [{ text: 'missing file: ' + path }] };
  return { contents: text, loader: loaderForBundle(path) };
}

export function serverPlugin(cfg, io) {
  return {
    name: 'devserver-fs',
    setup: function (build) {
      // imports of our own vendor urls stay real (external) browser imports
      build.onResolve({ filter: /^\/__devserver\/vendor\// }, function (args) {
        return { path: args.path, external: true };
      });

      build.onLoad({ filter: /.*/, namespace: 'vendor-shim' }, function (args) {
        return { contents: vendorShimSource(args.path), loader: 'js', resolveDir: '/' };
      });

      build.onResolve({ filter: /.*/ }, async function (args) {
        var resolved = await resolveForBundle(args.path, args.importer, cfg, io);
        if (resolved.error) {
          return { errors: [{ text: resolved.error }] };
        }
        if (resolved.external) {
          return { path: resolved.path, external: true };
        }
        if (resolved.vendor) {
          return { path: resolved.vendor, namespace: 'vendor-shim' };
        }
        return {
          path: resolved.path,
          namespace: 'devserver',
          pluginData: { query: resolved.query || '' }
        };
      });

      build.onLoad({ filter: /.*/, namespace: 'devserver' }, async function (args) {
        var query = (args.pluginData && args.pluginData.query) || '';
        return loadForBundle(args.path, query, io);
      });
    }
  };
}

/**
 * Bundle the whole project with esbuild (works offline when node_modules is
 * part of the imported zip).
 * @return { js, css, errors }
 */
function describeErrors(list) {
  return (list || []).map(function (error) {
    var where = error.location
      ? ' (' + error.location.file + ':' + error.location.line + ')'
      : '';
    return (error.text || 'error') + where;
  });
}

export async function bundleProject(entry, cfg, io) {
  if (!engine || !engine.build) throw new Error('bundler engine cannot bundle');
  var result;
  try {
    result = await engine.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    outdir: '/__out',
    format: 'esm',
    target: 'es2020',
    jsx: 'automatic',
    sourcemap: false,
    logLevel: 'silent',
    legalComments: 'none',
    charset: 'utf8',
      define: defineFor(cfg),
      plugins: [serverPlugin(cfg, io)]
    });
  } catch (error) {
    // esbuild rejects on build errors; surface them instead of failing hard
    return {
      js: '',
      css: '',
      errors: describeErrors(error && error.errors).concat(
        error && error.errors ? [] : [String((error && error.message) || error)]
      )
    };
  }

  var js = [];
  var css = [];
  var files = result.outputFiles || [];
  for (var i = 0; i < files.length; i++) {
    var file = files[i];
    if (/\.css$/.test(file.path)) css.push(file.text);
    else if (/\.js$/.test(file.path)) js.push(file.text);
  }
  return {
    js: js.join('\n'),
    css: css.join('\n'),
    errors: describeErrors(result.errors)
  };
}

// ------------------------------------------------------------ browser boot

function bridge() {
  if (typeof AndroidBridge === 'undefined') return null;
  return AndroidBridge;
}

function sendLog(message) {
  var b = bridge();
  if (b && b.log) {
    try {
      b.log(String(message).slice(0, 4000));
    } catch (ignored) {
      // nothing
    }
  }
}

function sendResult(id, code, error) {
  var b = bridge();
  if (b && b.result) {
    try {
      b.result(id, code || '', error || '');
    } catch (ignored) {
      // nothing
    }
  }
}

function loadClassicScript(url) {
  return new Promise(function (resolve, reject) {
    var script = document.createElement('script');
    script.src = url;
    script.onload = function () { resolve(); };
    script.onerror = function () { reject(new Error('cannot load ' + url)); };
    document.head.appendChild(script);
  });
}

async function initEsbuild() {
  var mod = await import('/__devserver/esbuild.js');
  await mod.initialize({ wasmURL: location.origin + '/__devserver/esbuild.wasm' });
  setEngine({
    name: 'esbuild ' + mod.version,
    transform: async function (code, fileName, cfg) {
      var options = {
        loader: loaderFor(fileName),
        format: 'esm',
        target: 'es2020',
        jsx: 'automatic',
        sourcefile: fileName || 'file.tsx',
        sourcemap: false,
        legalComments: 'none',
        charset: 'utf8',
        define: defineFor(cfg)
      };
      if (options.loader === 'json') {
        return 'export default ' + code + ';';
      }
      var out = await mod.transform(code, options);
      return out.code || '';
    },
    build: mod.build
  });
  return 'esbuild ' + mod.version;
}

async function initTypescript() {
  await loadClassicScript('/__devserver/typescript.js');
  var ts = window.ts;
  if (!ts || !ts.transpileModule) throw new Error('typescript fallback unavailable');
  setEngine({
    name: 'typescript (fallback, no bundling)',
    transform: function (code, fileName) {
      var isJsx = /\.(tsx|jsx)$/i.test(fileName || '');
      var out = ts.transpileModule(code, {
        fileName: fileName || 'file.tsx',
        reportDiagnostics: false,
        compilerOptions: {
          target: ts.ScriptTarget.ES2020,
          module: ts.ModuleKind.ESNext,
          jsx: isJsx ? ts.JsxEmit.ReactJSX : ts.JsxEmit.None,
          allowJs: true,
          esModuleInterop: true,
          isolatedModules: true
        }
      });
      return out.outputText || '';
    }
  });
  return 'typescript (fallback, no bundling)';
}

export function boot() {
  var io = httpIO(location.origin);

  var initPromise = (async function () {
    try {
      var name = await initEsbuild();
      sendLog('transpiler ready: ' + name);
      return { ok: true, name: name };
    } catch (error) {
      sendLog('esbuild.wasm failed (' + error + '), trying typescript fallback');
      try {
        var fallback = await initTypescript();
        sendLog('transpiler ready: ' + fallback);
        return { ok: true, name: fallback };
      } catch (error2) {
        sendLog('transpiler NOT ready: ' + error2);
        return { ok: false, name: 'none', error: String(error2) };
      }
    }
  })();

  function parseCfg(cfgJson) {
    if (!cfgJson) return {};
    try {
      return JSON.parse(cfgJson);
    } catch (ignored) {
      return {};
    }
  }

  // transform one file: window.__tp(id, code, fileName, cfgJson)
  window.__tp = async function (id, code, fileName, cfgJson) {
    try {
      var init = await initPromise;
      if (!init.ok) throw new Error(init.error || 'transpiler not ready');
      var out = await transformCode(code, fileName, parseCfg(cfgJson));
      sendResult(id, out, '');
    } catch (error) {
      sendResult(id, '', String((error && error.message) || error));
    }
  };

  // bundle the project: window.__bp(id, entry, cfgJson)
  window.__bp = async function (id, entry, cfgJson) {
    try {
      var init = await initPromise;
      if (!init.ok) throw new Error(init.error || 'transpiler not ready');
      var result = await bundleProject(entry, parseCfg(cfgJson), io);
      sendResult(id, JSON.stringify(result), '');
    } catch (error) {
      sendResult(id, '', String((error && error.message) || error));
    }
  };

  initPromise.then(function (result) {
    var b = bridge();
    if (b && b.state) {
      try {
        b.state(result.ok ? ('ready: ' + result.name) : ('failed: ' + result.error));
      } catch (ignored) {
        // nothing
      }
    }
  });
}
