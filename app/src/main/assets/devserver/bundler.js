// bundler.js
// ---------------------------------------------------------------------------
// Runs inside the app's hidden WebView. The page itself is served by the app's
// own HTTP server (http://127.0.0.1:PORT/__devserver/bundler.html) so that
// fetch() / WASM streaming work with a normal http origin.
//
// Job: turn one .ts / .tsx / .jsx / .js file into browser-ready ES module code.
//   1. transform   -> esbuild.wasm (fast, real JSX support)
//                     fallback: typescript.js if the device WebView has no WASM
//   2. import fixes -> bare specifiers go to esm.sh, css/json/assets become
//                     tiny JS modules, import.meta.env becomes a real object
//
// The pure functions (resolveSpec / rewriteImports / transformCode) are also
// imported by the Node test in tools/bundler-test, so keep them browser-free.
// ---------------------------------------------------------------------------

var ASSET_EXT = [
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.avif', '.ico', '.bmp', '.tiff',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp3', '.wav', '.ogg', '.mp4', '.webm', '.pdf', '.wasm'
];

var STYLE_EXT = ['.css', '.scss', '.sass', '.less', '.styl'];

var engine = null; // { name, transform(code, fileName, cfg) -> Promise<string> }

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
  var absolute = path.charAt(0) === '/';
  var segments = path.split('/');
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

/**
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
    } else {
      return cdnUrl(path, cfg); // bare specifier -> CDN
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

export async function transformCode(code, fileName, cfg) {
  if (!engine) throw new Error('bundler engine not ready');
  var js = await engine.transform(code, fileName, cfg);
  return rewriteImports(js, fileName, cfg);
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
        define: {
          'import.meta.env': JSON.stringify(envObject(cfg)),
          'process.env.NODE_ENV': '"development"'
        }
      };
      if (options.loader === 'json') {
        // json is served through json.js, this never happens in practice
        return 'export default ' + code + ';';
      }
      var out = await mod.transform(code, options);
      return out.code || '';
    }
  });
  return 'esbuild ' + mod.version;
}

async function initTypescript() {
  await loadClassicScript('/__devserver/typescript.js');
  var ts = window.ts;
  if (!ts || !ts.transpileModule) throw new Error('typescript fallback unavailable');
  setEngine({
    name: 'typescript (fallback)',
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
  return 'typescript (fallback)';
}

export function boot() {
  var state = { id: 0, error: '' };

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
        state.error = String(error2);
        sendLog('transpiler NOT ready: ' + error2);
        return { ok: false, name: 'none', error: String(error2) };
      }
    }
  })();

  // Called from Java: window.__tp(id, code, fileName, cfgJson)
  window.__tp = async function (id, code, fileName, cfgJson) {
    try {
      var init = await initPromise;
      if (!init.ok) throw new Error(init.error || 'transpiler not ready');
      var cfg = {};
      if (cfgJson) {
        try {
          cfg = JSON.parse(cfgJson);
        } catch (ignored) {
          cfg = {};
        }
      }
      var out = await transformCode(code, fileName, cfg);
      sendResult(id, out, '');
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
