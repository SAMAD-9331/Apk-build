// Injected into every served HTML page: turns silent failures (white screen,
// module that never ran, package that is not in the APK) into an on-screen
// report the user can read or copy - no adb / logcat needed.
//
// Everything here must be defensive: it runs on pages we do not control.
(function () {
  if (window.__devServerOverlay) {
    return;
  }
  window.__devServerOverlay = true;

  var MAX_LOG = 12;
  var logs = [];
  var failedRequests = [];

  function remember(kind, text) {
    try {
      var line = kind + ': ' + String(text == null ? '' : text).slice(0, 400);
      logs.push(line);
      if (logs.length > MAX_LOG) {
        logs.shift();
      }
    } catch (ignored) {
      // nothing
    }
  }

  function benign(message) {
    return /ResizeObserver loop/i.test(message)
      || /^Script error\.?$/i.test(message)
      || /AbortError/i.test(message)
      || /cancelled/i.test(message)
      || /The user aborted a request/i.test(message);
  }

  function panel() {
    var id = '__devserver_overlay';
    var box = document.getElementById(id);
    if (!box) {
      box = document.createElement('pre');
      box.id = id;
      box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;max-height:60%;overflow:auto;'
        + 'margin:0;padding:12px;background:rgba(127,29,29,.97);color:#fff;'
        + 'font:12px ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;'
        + 'z-index:2147483647;border-top:2px solid #f87171;-webkit-user-select:text;'
        + 'user-select:text';
      box.addEventListener('click', function () {
        box.remove();
      });
      (document.body || document.documentElement).appendChild(box);
    }
    return box;
  }

  function show(message) {
    try {
      if (!message || benign(message)) {
        return;
      }
      var text = String(message);
      if (text.length > 2000) {
        text = text.slice(0, 2000) + '\n...';
      }
      var box = panel();
      box.textContent = (box.textContent ? box.textContent + '\n\n' : 'TAP TO DISMISS \u2715\n\n') + text;
    } catch (ignored) {
      // nothing
    }
  }

  window.__devServerError = show;

  window.addEventListener('error', function (event) {
    var target = event.target;
    if (target && target !== window && (target.src || target.href)) {
      failedRequests.push(String(target.src || target.href));
      show('Failed to load: ' + (target.src || target.href));
      return;
    }
    if (event.message) {
      remember('error', event.message);
      show('Error: ' + event.message + (event.filename ? '\n' + event.filename + ':' + event.lineno : ''));
    }
  }, true);

  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason;
    var text = (reason && reason.message) || reason || 'unknown';
    remember('rejection', text);
    show('Unhandled rejection: ' + text);
  });

  // keep the last console errors: React reports render failures only there
  try {
    var originalError = console.error;
    console.error = function () {
      var parts = [];
      for (var i = 0; i < arguments.length; i++) {
        var arg = arguments[i];
        parts.push(arg && arg.message ? arg.message : String(arg));
      }
      remember('console', parts.join(' '));
      return originalError.apply(console, arguments);
    };
    var originalWarn = console.warn;
    console.warn = function () {
      var parts = [];
      for (var i = 0; i < arguments.length; i++) {
        var arg = arguments[i];
        parts.push(arg && arg.message ? arg.message : String(arg));
      }
      remember('warn', parts.join(' '));
      return originalWarn.apply(console, arguments);
    };
  } catch (ignored) {
    // console locked down
  }

  function missingPackages() {
    try {
      var seen = window.__devServerMissing || {};
      return Object.keys(seen);
    } catch (ignored) {
      return [];
    }
  }

  function visibleContent() {
    try {
      var body = document.body;
      if (!body) {
        return false;
      }
      var text = (body.innerText || '').trim();
      if (text.length > 0) {
        return true;
      }
      return !!document.querySelector('canvas,svg,img,video,iframe,input,button,table');
    } catch (ignored) {
      return true;
    }
  }

  // A zip whose index.html points at a file that does not exist (for example
  // /src/main.tsx while the project has src/main.ts) never runs any module and
  // shows a white screen with no error event. Fetch every module script and
  // report the ones the server does not have.
  function checkModuleScripts() {
    if (typeof fetch !== 'function') {
      return;
    }
    var scripts = document.querySelectorAll('script[type="module"][src]');
    if (!scripts.length) {
      return;
    }
    var bad = [];
    var pending = scripts.length;
    for (var i = 0; i < scripts.length; i++) {
      (function (src) {
        fetch(src, { cache: 'no-store' }).then(function (response) {
          if (!response.ok) {
            bad.push(src + ' -> HTTP ' + response.status);
          }
        }).catch(function (error) {
          bad.push(src + ' -> ' + ((error && error.message) || 'fetch failed'));
        }).then(function () {
          pending -= 1;
          if (pending === 0 && bad.length) {
            show('Module load nahi hua:\n' + bad.join('\n')
              + '\n\nFix: index.html ka <script src> project ke asli file se match karo.');
          }
        });
      })(scripts[i].getAttribute('src'));
    }
  }

  function moduleScripts() {
    try {
      var list = [];
      var scripts = document.querySelectorAll('script[type="module"][src]');
      for (var i = 0; i < scripts.length; i++) {
        list.push(scripts[i].getAttribute('src'));
      }
      return list;
    } catch (ignored) {
      return [];
    }
  }

  /** Build (and show) a report about why nothing is on screen. */
  function report(reason) {
    var lines = [];
    lines.push('Kuch render nahi hua (' + reason + ')');
    lines.push('URL: ' + location.href);
    var scripts = moduleScripts();
    lines.push('Modules: ' + (scripts.length ? scripts.join(', ') : 'koi <script type=module> nahi mila'));
    var missing = missingPackages();
    lines.push('Package APK me nahi: ' + (missing.length ? missing.join(', ')
      : 'koi nahi (agar aage error aa raha hai to console me hoga)'));
    if (failedRequests.length) {
      lines.push('Load fail: ' + failedRequests.slice(0, 5).join(', '));
    }
    if (logs.length) {
      lines.push('---- console ----');
      for (var i = 0; i < logs.length; i++) {
        lines.push(logs[i]);
      }
    }
    lines.push('---- page ----');
    lines.push('body: ' + (document.body ? document.body.children.length + ' child, '
      + (document.body.innerHTML || '').length + ' byte' : 'no body'));
    lines.push('TAP TO DISMISS \u2715');
    show(lines.join('\n'));
    return lines.join('\n');
  }

  window.__devServerReport = function () {
    return report('manual');
  };

  // white screen watchdog: if the page has drawn nothing after a few seconds,
  // say why instead of leaving the user with an empty screen
  function watchdog() {
    try {
      if (!document.body || visibleContent()) {
        return;
      }
      report('page khali hai');
    } catch (ignored) {
      // nothing
    }
  }

  function afterLoad() {
    setTimeout(checkModuleScripts, 800);
    setTimeout(watchdog, 3500);
  }

  if (document.readyState === 'complete') {
    afterLoad();
  } else {
    window.addEventListener('load', afterLoad);
  }
})();
