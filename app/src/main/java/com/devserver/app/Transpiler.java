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
 * Transpiles .ts / .tsx / .jsx source to JavaScript.
 *
 * How: the official TypeScript compiler (typescript.js, bundled as an asset by
 * the build) runs inside an invisible 1x1 WebView. That gives real TS/TSX
 * support without shipping a native engine, and it works on every device that
 * has a WebView (i.e. all of them).
 *
 * If the compiler asset is missing, transpile() returns null and the caller
 * serves the original source instead - the server still works.
 */
public class Transpiler {

    private static final String TAG = "Transpiler";
    private static final long READY_TIMEOUT_MS = 12000L;
    private static final long RESULT_TIMEOUT_S = 20L;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, String> cache = new ConcurrentHashMap<String, String>();
    private final Map<Integer, Pending> pending = new ConcurrentHashMap<Integer, Pending>();
    private final AtomicInteger nextId = new AtomicInteger(0);

    private volatile boolean ready;
    private volatile boolean broken;
    private WebView webView;

    private static final class Pending {
        final CountDownLatch latch = new CountDownLatch(1);
        volatile String result;
    }

    /** Must be called from the UI thread. The web view is added to the given parent. */
    public void attach(Activity activity, ViewGroup parent) {
        final Activity act = activity;
        final ViewGroup container = parent;
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    WebView view = new WebView(act);
                    view.getSettings().setJavaScriptEnabled(true);
                    view.getSettings().setAllowFileAccess(true);
                    view.getSettings().setDomStorageEnabled(false);
                    view.setBackgroundColor(0x00000000);
                    view.setAlpha(0f);
                    view.addJavascriptInterface(new Bridge(Transpiler.this), "AndroidBridge");
                    view.setWebViewClient(new WebViewClient() {
                        @Override
                        public void onPageFinished(WebView v, String url) {
                            ready = true;
                            Log.i(TAG, "transpiler page loaded");
                        }
                    });
                    ViewGroup.LayoutParams lp =
                            new ViewGroup.LayoutParams(1, 1);
                    container.addView(view, lp);
                    webView = view;
                    view.loadUrl("file:///android_asset/ts/transpiler.html");
                } catch (Throwable t) {
                    broken = true;
                    Log.w(TAG, "cannot create web view: " + t);
                }
            }
        });
    }

    /**
     * @return compiled JavaScript, or null when the compiler is unavailable.
     */
    public String transpile(String code, String fileName) {
        if (code == null || broken) {
            return null;
        }
        WebView view = webView;
        if (view == null) {
            return null;
        }

        String key = fileName + "|" + code.length() + "|" + code.hashCode();
        String cached = cache.get(key);
        if (cached != null) {
            return cached;
        }

        long deadline = System.currentTimeMillis() + READY_TIMEOUT_MS;
        while (!ready && !broken && System.currentTimeMillis() < deadline) {
            try {
                Thread.sleep(40L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return null;
            }
        }
        if (!ready && !broken) {
            // still not loaded, but try anyway once
            Log.w(TAG, "compiler not ready yet, trying anyway");
        }

        int id = nextId.incrementAndGet();
        Pending job = new Pending();
        pending.put(id, job);

        final String script = "window.__tp && window.__tp(" + id + ","
                + JSONObject.quote(code) + ","
                + JSONObject.quote(fileName == null ? "file.ts" : fileName) + ");";
        main.post(new Runnable() {
            @Override
            public void run() {
                WebView v = webView;
                if (v == null) {
                    return;
                }
                try {
                    v.evaluateJavascript(script, null);
                } catch (Throwable t) {
                    Log.w(TAG, "evaluate failed: " + t);
                }
            }
        });

        try {
            job.latch.await(RESULT_TIMEOUT_S, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        pending.remove(id);

        String result = job.result;
        if (result != null && result.length() > 0) {
            if (cache.size() > 300) {
                cache.clear();
            }
            cache.put(key, result);
            return result;
        }
        return null;
    }

    public void destroy() {
        broken = true;
        main.post(new Runnable() {
            @Override
            public void run() {
                WebView v = webView;
                webView = null;
                if (v != null) {
                    try {
                        v.loadUrl("about:blank");
                        v.destroy();
                    } catch (Throwable ignored) {
                        // nothing to do
                    }
                }
                cache.clear();
            }
        });
    }

    /** Object exposed to JavaScript as AndroidBridge. */
    public static final class Bridge {
        private final Transpiler owner;

        Bridge(Transpiler owner) {
            this.owner = owner;
        }

        @JavascriptInterface
        public void result(int id, String code) {
            Pending job = owner.pending.remove(id);
            if (job == null) {
                return;
            }
            job.result = code;
            job.latch.countDown();
        }

        @JavascriptInterface
        public void ready() {
            owner.ready = true;
        }
    }
}
