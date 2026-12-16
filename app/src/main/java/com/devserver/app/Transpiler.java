package com.devserver.app;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Hosts the on-device transpiler / bundler.
 *
 * The page http://127.0.0.1:PORT/__devserver/bundler.html is served by our own
 * LocalServer, so the page can fetch() esbuild.wasm (WASM streaming does not
 * work from a file:// page). The heavy lifting is done by esbuild.wasm; if the
 * device WebView cannot run it we fall back to typescript.js.
 *
 * Two entry points:
 *   transpile() - one file (transform mode)
 *   bundle()    - whole project from an entry point (bundle mode, offline)
 */
public class Transpiler {

    public interface Listener {
        void onLog(String line);
    }

    /** Result of one transform / bundle request. */
    public static final class Result {
        /** output, or null when the engine is not available */
        public final String code;
        /** error message, or null on success */
        public final String error;

        Result(String code, String error) {
            this.code = code;
            this.error = error;
        }

        public boolean failed() {
            return error != null && !error.isEmpty();
        }

        boolean unavailable() {
            return code == null && !failed();
        }
    }

    private static final String TAG = "Transpiler";
    private static final long READY_TIMEOUT_MS = 25000L;
    private static final long TRANSFORM_TIMEOUT_MS = 45000L;
    private static final long BUNDLE_TIMEOUT_MS = 120000L;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<Integer, Pending> pending = new ConcurrentHashMap<Integer, Pending>();
    private final Map<String, String> cache = new ConcurrentHashMap<String, String>();
    private final AtomicInteger nextId = new AtomicInteger(0);

    private volatile boolean ready;
    private volatile boolean broken;
    private volatile String state = "not started";
    private WebView webView;
    private Listener listener;

    private static final class Pending {
        final CountDownLatch latch = new CountDownLatch(1);
        volatile String code;
        volatile String error;
    }

    public void setListener(Listener listener) {
        this.listener = listener;
    }

    public String getState() {
        return state;
    }

    private void log(String line) {
        Listener l = listener;
        if (l != null) {
            l.onLog(line);
        } else {
            Log.i(TAG, line);
        }
    }

    /** Must be called on the UI thread (from Activity.onCreate). */
    public void attach(Activity activity, ViewGroup parent) {
        final Activity act = activity;
        final ViewGroup container = parent;
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    WebView view = new WebView(act);
                    view.getSettings().setJavaScriptEnabled(true);
                    view.getSettings().setAllowFileAccess(false);
                    view.getSettings().setAllowContentAccess(false);
                    view.getSettings().setDomStorageEnabled(false);
                    view.setBackgroundColor(0x00000000);
                    view.setAlpha(0f);
                    view.addJavascriptInterface(new Bridge(Transpiler.this), "AndroidBridge");
                    view.setWebViewClient(new WebViewClient() {
                        @Override
                        public void onPageFinished(WebView v, String url) {
                            ready = true;
                            Log.i(TAG, "bundler page loaded: " + url);
                        }

                        @Override
                        public void onReceivedError(WebView v, int code, String description, String failingUrl) {
                            state = "page error: " + description;
                            log("transpiler page error: " + description);
                        }
                    });
                    container.addView(view, new ViewGroup.LayoutParams(1, 1));
                    webView = view;
                } catch (Throwable t) {
                    broken = true;
                    state = "webview unavailable: " + t;
                    Log.w(TAG, "cannot create web view: " + t);
                }
            }
        });
    }

    /** Point the hidden WebView at the running server. Safe to call again after a restart. */
    public void load(final int port) {
        ready = false;
        broken = false;
        final WebView view = webView;
        if (view == null) {
            state = "no webview";
            return;
        }
        final String url = "http://127.0.0.1:" + port + "/__devserver/bundler.html";
        state = "loading";
        cache.clear();
        main.post(new Runnable() {
            @Override
            public void run() {
                try {
                    view.loadUrl(url);
                    Log.i(TAG, "loading " + url);
                } catch (Throwable t) {
                    broken = true;
                    state = "load failed: " + t;
                }
            }
        });
    }

    public boolean isBroken() {
        return broken || webView == null;
    }

    /**
     * @param code    source file contents
     * @param path    request path of the file, e.g. /src/main.tsx
     * @param cfgJson project config JSON from {@link ProjectConfig}
     */
    public Result transpile(String code, String path, String cfgJson) {
        if (code == null || broken || webView == null) {
            return new Result(null, null);
        }

        String key = path + "|" + code.length() + "|" + code.hashCode();
        String hit = cache.get(key);
        if (hit != null) {
            return new Result(hit, null);
        }

        Result result = invoke(
                "window.__tp && window.__tp(",
                ","
                        + JSONObject.quote(code) + ","
                        + JSONObject.quote(path == null ? "/index.tsx" : path) + ","
                        + JSONObject.quote(cfgJson == null ? "{}" : cfgJson) + ");",
                TRANSFORM_TIMEOUT_MS);

        if (result.code != null && !result.failed()) {
            if (cache.size() > 200) {
                cache.clear();
            }
            cache.put(key, result.code);
        }
        return result;
    }

    /**
     * Bundles the whole project starting at {@code entry} (bundle mode).
     * The returned JSON looks like {@code {"js":"..","css":"..","errors":[".."]}}.
     */
    public Result bundle(String entry, String cfgJson) {
        if (broken || webView == null) {
            return new Result(null, null);
        }
        return invoke("window.__bp && window.__bp(",
                ","
                        + JSONObject.quote(entry) + ","
                        + JSONObject.quote(cfgJson == null ? "{}" : cfgJson) + ");",
                BUNDLE_TIMEOUT_MS);
    }

    // ------------------------------------------------------------- plumbing

    private Result invoke(String callPrefix, String callSuffix, long timeoutMs) {
        long deadline = System.currentTimeMillis() + READY_TIMEOUT_MS;
        while (!ready && !broken && System.currentTimeMillis() < deadline) {
            try {
                Thread.sleep(50L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return new Result(null, null);
            }
        }
        if (broken) {
            return new Result(null, null);
        }

        int id = nextId.incrementAndGet();
        final Pending job = new Pending();
        pending.put(id, job);

        final String script = callPrefix + id + callSuffix;
        main.post(new Runnable() {
            @Override
            public void run() {
                WebView view = webView;
                if (view == null) {
                    return;
                }
                try {
                    view.evaluateJavascript(script, null);
                } catch (Throwable t) {
                    Log.w(TAG, "evaluate failed: " + t);
                }
            }
        });

        try {
            job.latch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        pending.remove(id);

        if (job.error != null && !job.error.isEmpty()) {
            return new Result(null, job.error);
        }
        if (job.code == null) {
            return new Result(null, "transpiler timeout (engine state: " + state + ")");
        }
        if (job.code.trim().isEmpty()) {
            return new Result(null, "transpiler returned empty output");
        }
        return new Result(job.code, null);
    }

    public void destroy() {
        broken = true;
        main.post(new Runnable() {
            @Override
            public void run() {
                WebView view = webView;
                webView = null;
                if (view != null) {
                    try {
                        view.loadUrl("about:blank");
                        view.destroy();
                    } catch (Throwable ignored) {
                        // nothing
                    }
                }
                cache.clear();
            }
        });
    }

    /** Exposed to JavaScript as AndroidBridge. */
    public static final class Bridge {
        private final Transpiler owner;

        Bridge(Transpiler owner) {
            this.owner = owner;
        }

        @JavascriptInterface
        public void result(int id, String code, String error) {
            Pending job = owner.pending.remove(id);
            if (job == null) {
                return;
            }
            job.code = code == null ? "" : code;
            job.error = error;
            job.latch.countDown();
        }

        @JavascriptInterface
        public void log(String message) {
            owner.log("[bundler] " + message);
        }

        @JavascriptInterface
        public void state(String value) {
            owner.state = value == null ? "unknown" : value;
            owner.log("[engine] " + owner.state);
        }
    }
}
