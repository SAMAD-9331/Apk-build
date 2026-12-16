package com.devserver.app;

import android.content.res.AssetManager;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * The on-device development server.
 *
 * Project files are served from the imported folder. On top of plain static
 * serving it also provides:
 *
 *   /__devserver/bundler.html|bundler.js|esbuild.js|esbuild.wasm|typescript.js
 *       the transpiler host page + engines (served from assets, so WASM works)
 *   /__devserver/css.js?p=..      css import  -> <link> injection module
 *   /__devserver/json.js?p=..     json import -> "export default {...}"
 *   /__devserver/asset.js?p=..    image/font  -> "export default '/__raw?p=..'"
 *   /__devserver/raw.js?p=..      ?raw import -> text as a string
 *   /__devserver/health           engine state, useful while debugging
 *   /__raw?p=..                   untransformed file bytes
 *
 * .ts/.tsx/.jsx/.js get transpiled on request; .html gets an error overlay so
 * runtime problems are visible on the phone instead of only in logcat.
 */
public class LocalServer {

    public interface Listener {
        void onLog(String line);
    }

    private static final String TAG = "LocalServer";
    private static final String DEV = "/__devserver/";
    private static final long MAX_TRANSFORM_BYTES = 3L * 1024L * 1024L;

    private static final Map<String, String> MIME = new HashMap<String, String>();

    static {
        MIME.put("html", "text/html; charset=utf-8");
        MIME.put("htm", "text/html; charset=utf-8");
        MIME.put("js", "application/javascript; charset=utf-8");
        MIME.put("mjs", "application/javascript; charset=utf-8");
        MIME.put("cjs", "application/javascript; charset=utf-8");
        MIME.put("css", "text/css; charset=utf-8");
        MIME.put("json", "application/json; charset=utf-8");
        MIME.put("map", "application/json; charset=utf-8");
        MIME.put("txt", "text/plain; charset=utf-8");
        MIME.put("md", "text/plain; charset=utf-8");
        MIME.put("xml", "application/xml; charset=utf-8");
        MIME.put("svg", "image/svg+xml");
        MIME.put("png", "image/png");
        MIME.put("jpg", "image/jpeg");
        MIME.put("jpeg", "image/jpeg");
        MIME.put("gif", "image/gif");
        MIME.put("webp", "image/webp");
        MIME.put("avif", "image/avif");
        MIME.put("ico", "image/x-icon");
        MIME.put("bmp", "image/bmp");
        MIME.put("woff", "font/woff");
        MIME.put("woff2", "font/woff2");
        MIME.put("ttf", "font/ttf");
        MIME.put("otf", "font/otf");
        MIME.put("eot", "application/vnd.ms-fontobject");
        MIME.put("wasm", "application/wasm");
        MIME.put("mp3", "audio/mpeg");
        MIME.put("wav", "audio/wav");
        MIME.put("ogg", "audio/ogg");
        MIME.put("mp4", "video/mp4");
        MIME.put("webm", "video/webm");
        MIME.put("pdf", "application/pdf");
        MIME.put("zip", "application/zip");
    }

    private static final String[] EXTENSION_FALLBACKS = {
            ".ts", ".tsx", ".jsx", ".js", ".mjs", ".cjs", ".css", ".json", ".html"
    };

    private static final String[] SCRIPT_EXTENSIONS = {"ts", "tsx", "jsx", "js", "mjs", "cjs"};

    private final File root;
    private final int port;
    private final Transpiler transpiler;
    private final AssetManager assets;
    private final ExecutorService pool = Executors.newCachedThreadPool();

    private static final Pattern MODULE_SCRIPT_TAG = Pattern.compile(
            "<script[^>]*type\\s*=\\s*[\"']module[\"'][^>]*>\\s*</script>",
            Pattern.CASE_INSENSITIVE);

    private static final long BUNDLE_TTL_MS = 5000L;

    private volatile String configJson;
    private volatile String rootPath;
    private volatile boolean bundleMode;
    private volatile String bundleEntry;
    private volatile String bundleJs;
    private volatile String bundleCss = "";
    private volatile long bundleStamp;
    private volatile String bundleError;
    private volatile boolean bundleLogged;
    private ServerSocket serverSocket;
    private volatile boolean running;
    private Listener listener;

    public LocalServer(File root, int port, Transpiler transpiler, AssetManager assets, String configJson) {
        this.root = root;
        this.port = port;
        this.transpiler = transpiler;
        this.assets = assets;
        this.configJson = configJson == null ? "{}" : configJson;
    }

    public void setListener(Listener listener) {
        this.listener = listener;
    }

    public void setConfig(String config) {
        if (config == null || config.isEmpty()) {
            return;
        }
        this.configJson = config;
        try {
            JSONObject json = new JSONObject(config);
            boolean nodeModules = json.optBoolean("hasNodeModules", false);
            String entry = json.optString("entry", "");
            this.bundleMode = nodeModules && !entry.isEmpty();
            this.bundleEntry = entry.isEmpty() ? null : entry;
        } catch (Exception e) {
            this.bundleMode = false;
            this.bundleEntry = null;
        }
        // project changed -> rebuild the bundle on the next request
        this.bundleJs = null;
        this.bundleCss = "";
        this.bundleStamp = 0L;
        this.bundleError = null;
        this.bundleLogged = false;
    }

    public boolean isBundleMode() {
        return bundleMode;
    }

    public int getPort() {
        return port;
    }

    public boolean isRunning() {
        return running;
    }

    private void log(String line) {
        Listener l = listener;
        if (l != null) {
            l.onLog(line);
        } else {
            Log.i(TAG, line);
        }
    }

    // ------------------------------------------------------------ lifecycle

    public void start() throws IOException {
        if (!root.exists() && !root.mkdirs()) {
            throw new IOException("Project folder ban nahi paaya");
        }
        rootPath = root.getCanonicalPath();
        serverSocket = new ServerSocket();
        serverSocket.setReuseAddress(true);
        serverSocket.bind(new InetSocketAddress("0.0.0.0", port), 64);
        running = true;
        pool.execute(new Runnable() {
            @Override
            public void run() {
                acceptLoop();
            }
        });
    }

    public void stop() {
        running = false;
        ServerSocket socket = serverSocket;
        serverSocket = null;
        if (socket != null) {
            try {
                socket.close();
            } catch (IOException ignored) {
                // nothing to do
            }
        }
        pool.shutdownNow();
    }

    private void acceptLoop() {
        while (running) {
            ServerSocket socket = serverSocket;
            if (socket == null) {
                break;
            }
            try {
                final Socket client = socket.accept();
                pool.execute(new Runnable() {
                    @Override
                    public void run() {
                        handle(client);
                    }
                });
            } catch (IOException e) {
                if (running) {
                    log("accept error: " + e.getMessage());
                }
                break;
            } catch (Exception e) {
                log("accept error: " + e);
            }
        }
    }

    // ------------------------------------------------------------- requests

    private void handle(Socket socket) {
        try {
            socket.setSoTimeout(60000);
            InputStream rawIn = socket.getInputStream();
            BufferedInputStream in = new BufferedInputStream(rawIn);

            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) {
                return;
            }
            int guard = 0;
            String header;
            while ((header = readLine(in)) != null && !header.isEmpty()) {
                if (++guard > 200) {
                    break;
                }
            }

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                return;
            }
            String method = parts[0];
            String target = parts[1];

            OutputStream out = new BufferedOutputStream(socket.getOutputStream());
            boolean headOnly = "HEAD".equalsIgnoreCase(method);
            if (!headOnly && !"GET".equalsIgnoreCase(method)) {
                writeText(out, 405, "Method Not Allowed",
                        "<h1>405</h1><p>Sirf GET / HEAD supported hai.</p>", false);
                out.flush();
                return;
            }
            try {
                serve(out, target, headOnly);
                out.flush();
            } catch (Exception e) {
                log("request error: " + target + " -> " + e);
                try {
                    writeText(out, 500, "Error", "<h1>500</h1><p>"
                            + escapeHtml(String.valueOf(e)) + "</p>", headOnly);
                    out.flush();
                } catch (Exception ignored) {
                    // client already gone
                }
            }
        } catch (Exception e) {
            log("request error: " + e);
        } finally {
            try {
                socket.close();
            } catch (IOException ignored) {
                // nothing to do
            }
        }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') {
                break;
            }
            if (c != '\r') {
                buffer.write(c);
            }
            if (buffer.size() > 65536) {
                break;
            }
        }
        if (c == -1 && buffer.size() == 0) {
            return null;
        }
        return new String(buffer.toByteArray(), StandardCharsets.ISO_8859_1);
    }

    private void serve(OutputStream out, String target, boolean headOnly) throws IOException {
        String path = target;
        String query = "";
        int q = path.indexOf('?');
        if (q >= 0) {
            query = path.substring(q + 1);
            path = path.substring(0, q);
        }
        int h = path.indexOf('#');
        if (h >= 0) {
            path = path.substring(0, h);
        }
        try {
            path = URLDecoder.decode(path, "UTF-8");
        } catch (Exception ignored) {
            // keep raw
        }
        if (path.isEmpty()) {
            path = "/";
        }

        if (path.startsWith(DEV)) {
            serveDev(path.substring(DEV.length()), query, out, headOnly);
            return;
        }
        if ("/__raw".equals(path)) {
            serveRaw(param(query, "p"), out, headOnly);
            return;
        }

        log("GET " + path + (query.isEmpty() ? "" : "?" + query));

        File file = resolve(path);
        if (file == null) {
            File index = new File(root, "index.html");
            if (!hasExtension(path) && index.isFile()) {
                sendFile(out, index, headOnly);
                return;
            }
            writeText(out, 404, "Not Found",
                    openOverlayBody("<h1>404</h1><p>File nahi mili: <code>" + escapeHtml(path) + "</code></p>")
                            + "<p><a href=\"/\">Project root</a></p>",
                    headOnly);
            return;
        }

        if (file.isDirectory()) {
            File index = new File(file, "index.html");
            if (index.isFile()) {
                sendFile(out, index, headOnly);
                return;
            }
            writeText(out, 200, "OK", directoryListing(file, path), headOnly);
            return;
        }

        sendFile(out, file, headOnly);
    }

    // ------------------------------------------------------- dev endpoints

    private void serveDev(String name, String query, OutputStream out, boolean headOnly) throws IOException {
        if (name.isEmpty() || "bundler.html".equals(name)) {
            serveAsset(out, "devserver/bundler.html", "text/html; charset=utf-8", headOnly);
        } else if ("bundler.js".equals(name)) {
            serveAsset(out, "devserver/bundler.js", "application/javascript; charset=utf-8", headOnly);
        } else if ("esbuild.js".equals(name)) {
            serveAsset(out, "devserver/esbuild.js", "application/javascript; charset=utf-8", headOnly);
        } else if ("esbuild.wasm".equals(name)) {
            serveAsset(out, "devserver/esbuild.wasm", "application/wasm", headOnly);
        } else if ("typescript.js".equals(name)) {
            serveAsset(out, "ts/typescript.js", "application/javascript; charset=utf-8", headOnly);
        } else if ("css.js".equals(name)) {
            serveText(out, "application/javascript; charset=utf-8", cssModule(param(query, "p")), headOnly);
        } else if ("json.js".equals(name)) {
            serveText(out, "application/javascript; charset=utf-8", jsonModule(param(query, "p")), headOnly);
        } else if ("asset.js".equals(name)) {
            String p = normalizeRequestPath(param(query, "p"));
            serveText(out, "application/javascript; charset=utf-8",
                    "export default " + JSONObject.quote("/__raw?p=" + encode(p)) + ";\n", headOnly);
        } else if ("raw.js".equals(name)) {
            serveText(out, "application/javascript; charset=utf-8", rawModule(param(query, "p")), headOnly);
        } else if (name.startsWith("vendor/")) {
            String file = name.substring("vendor/".length());
            if (file.matches("[A-Za-z0-9._-]+\\.js")) {
                serveAsset(out, "devserver/vendor/" + file, "application/javascript; charset=utf-8", headOnly);
            } else {
                writeText(out, 404, "Not Found", "unknown vendor file", headOnly);
            }
        } else if ("sample".equals(name)) {
            serveSample(param(query, "name"), out, headOnly);
        } else if ("missing.js".equals(name)) {
            String spec = param(query, "spec");
            serveText(out, "application/javascript; charset=utf-8",
                    errorModule("import \"" + (spec == null ? "?" : spec) + "\"",
                            "Ye package app ke andar nahi hai (offline mode).\n\n"
                                    + "Do options:\n"
                                    + "  1. Apne zip me node_modules folder daal do -> bundle mode offline chalega\n"
                                    + "  2. App me \"Allow CDN (internet)\" on karo -> esm.sh se aayega"),
                    headOnly);
        } else if ("bundle.js".equals(name)) {
            serveBundleScript(out, query, headOnly);
        } else if ("bundle.css".equals(name)) {
            if (bundleCss == null || bundleCss.isEmpty()) {
                if (bundleJs == null) {
                    buildBundle();
                }
            }
            serveText(out, "text/css; charset=utf-8", bundleCss == null ? "" : bundleCss, headOnly);
        } else if ("config".equals(name)) {
            if (query != null && query.contains("reload")) {
                boolean cdn = false;
                try {
                    cdn = new JSONObject(configJson).optBoolean("cdn", false);
                } catch (Exception ignored) {
                    cdn = false;
                }
                setConfig(ProjectConfig.build(root, cdn));
                log("config reloaded: " + configJson);
            }
            serveText(out, "application/json; charset=utf-8", configJson, headOnly);
        } else if ("health".equals(name)) {
            serveText(out, "application/json; charset=utf-8", healthJson(), headOnly);
        } else {
            writeText(out, 404, "Not Found", openOverlayBody("<h1>404</h1><p>Unknown dev endpoint: "
                    + escapeHtml(name) + "</p>"), headOnly);
        }
    }

    private String healthJson() {
        JSONObject json = new JSONObject();
        try {
            json.put("engine", transpiler == null ? "none" : transpiler.getState());
            json.put("mode", bundleMode ? "bundle" : "transform");
            json.put("entry", bundleEntry == null ? "" : bundleEntry);
            if (bundleError != null) {
                json.put("bundleError", bundleError);
            }
            json.put("config", configJson);
            json.put("root", root.getAbsolutePath());
        } catch (Exception ignored) {
            // nothing
        }
        // org.json escapes '/' as '\/'; both parse the same, but readable is nicer
        return json.toString().replace("\\/", "/");
    }

    private String cssModule(String rawPath) {
        String path = normalizeRequestPath(rawPath);
        File file = resolve(path);
        if (file == null || !file.isFile()) {
            return errorModule(path, "CSS file nahi mili");
        }
        String href = "/__raw?p=" + encode(path);
        return "const href = " + JSONObject.quote(href) + ";\n"
                + "if (typeof document !== 'undefined') {\n"
                + "  const existing = document.querySelector('link[data-dev=\"' + href + '\"]');\n"
                + "  if (!existing) {\n"
                + "    const link = document.createElement('link');\n"
                + "    link.rel = 'stylesheet';\n"
                + "    link.href = href;\n"
                + "    link.setAttribute('data-dev', href);\n"
                + "    (document.head || document.documentElement).appendChild(link);\n"
                + "  }\n"
                + "}\n"
                + "export default href;\n";
    }

    private String jsonModule(String rawPath) {
        String path = normalizeRequestPath(rawPath);
        File file = resolve(path);
        if (file == null || !file.isFile()) {
            return errorModule(path, "JSON file nahi mili");
        }
        try {
            String text = new String(readAll(file), StandardCharsets.UTF_8);
            text = text.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
            return "export default " + text.trim() + ";\n";
        } catch (Exception e) {
            return errorModule(path, "JSON read failed: " + e);
        }
    }

    private String rawModule(String rawPath) {
        String path = normalizeRequestPath(rawPath);
        File file = resolve(path);
        if (file == null || !file.isFile()) {
            return errorModule(path, "File nahi mili");
        }
        try {
            String text = new String(readAll(file), StandardCharsets.UTF_8);
            return "export default " + JSONObject.quote(text) + ";\n";
        } catch (Exception e) {
            return errorModule(path, "Read failed: " + e);
        }
    }

    private static String errorModule(String path, String message) {
        String text = "Dev Server: transform failed\n\n" + path + "\n\n" + message;
        return "const msg = " + JSONObject.quote(text) + ";\n"
                + "console.error(msg);\n"
                + "if (typeof globalThis.__devServerError === 'function') { globalThis.__devServerError(msg); }\n"
                + "else if (typeof document !== 'undefined' && document.body) {\n"
                + "  const box = document.createElement('pre');\n"
                + "  box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;max-height:45%;overflow:auto;"
                + "margin:0;padding:12px;background:#7f1d1d;color:#fff;font:12px ui-monospace,monospace;"
                + "white-space:pre-wrap;z-index:2147483647';\n"
                + "  box.textContent = msg;\n"
                + "  document.body.appendChild(box);\n"
                + "}\n"
                + "export default undefined;\n";
    }

    /** Replaces the project with one of the sample projects bundled in the APK. */
    private void serveSample(String sampleName, OutputStream out, boolean headOnly) throws IOException {
        String name = sampleName == null ? "sample" : sampleName;
        if (!"sample".equals(name) && !"sample-bundle".equals(name)) {
            writeText(out, 404, "Not Found", "unknown sample: " + escapeHtml(name), headOnly);
            return;
        }
        File staging = new File(root.getParentFile(), root.getName() + ".loading");
        try {
            ZipImporter.deleteRecursive(staging);
            //noinspection ResultOfMethodCallIgnored
            staging.mkdirs();
            int files = AssetLoader.copyDir(assets, name, staging);
            // swap: the project folder is replaced in one step so requests that
            // arrive meanwhile never see a half deleted tree
            ZipImporter.deleteRecursive(root);
            if (!staging.renameTo(root)) {
                //noinspection ResultOfMethodCallIgnored
                root.mkdirs();
                files = AssetLoader.copyDir(assets, name, root);
            }
            boolean cdn = false;
            try {
                cdn = new JSONObject(configJson).optBoolean("cdn", false);
            } catch (Exception ignored) {
                cdn = false;
            }
            setConfig(ProjectConfig.build(root, cdn));
            log("sample loaded: " + name + " (" + files + " files)");
            JSONObject response = new JSONObject();
            response.put("ok", true);
            response.put("sample", name);
            response.put("files", files);
            serveText(out, "application/json; charset=utf-8", response.toString(), headOnly);
        } catch (Exception e) {
            log("sample load failed: " + e);
            writeText(out, 500, "Error", "sample copy failed: " + escapeHtml(String.valueOf(e)), headOnly);
        }
    }

    private void serveRaw(String rawPath, OutputStream out, boolean headOnly) throws IOException {
        String path = normalizeRequestPath(rawPath);
        File file = resolveExact(path);
        if (file == null || file.isDirectory()) {
            writeText(out, 404, "Not Found", "raw not found: " + escapeHtml(path), headOnly);
            return;
        }
        byte[] body = readAll(file);
        writeBytes(out, 200, "OK", contentTypeFor(file.getName().toLowerCase(Locale.US)), body, headOnly);
    }

    private void serveAsset(OutputStream out, String assetPath, String contentType, boolean headOnly) {
        try {
            byte[] body = readAsset(assetPath);
            writeBytes(out, 200, "OK", contentType, body, headOnly);
        } catch (Exception e) {
            log("missing asset: " + assetPath + " (" + e + ")");
            try {
                writeText(out, 404, "Not Found", "missing asset: " + escapeHtml(assetPath), headOnly);
            } catch (IOException ignored) {
                // nothing
            }
        }
    }

    private byte[] readAsset(String assetPath) throws IOException {
        InputStream in = assets.open(assetPath);
        try {
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[32768];
            int read;
            while ((read = in.read(chunk)) > 0) {
                buffer.write(chunk, 0, read);
            }
            return buffer.toByteArray();
        } finally {
            in.close();
        }
    }

    // -------------------------------------------------------- file serving

    private void sendFile(OutputStream out, File file, boolean headOnly) throws IOException {
        String name = file.getName().toLowerCase(Locale.US);
        String ext = extensionOf(name);

        if (isScriptExtension(ext)) {
            serveScript(out, file, headOnly);
            return;
        }

        byte[] body = readAll(file);
        String contentType = contentTypeFor(name);
        if (contentType.startsWith("text/html")) {
            String text = new String(body, StandardCharsets.UTF_8);
            if (bundleMode) {
                text = rewriteHtmlForBundle(text);
            }
            body = injectOverlay(text).getBytes(StandardCharsets.UTF_8);
        }
        writeBytes(out, 200, "OK", contentType, body, headOnly);
    }

    private void serveScript(OutputStream out, File file, boolean headOnly) throws IOException {
        byte[] raw = readAll(file);
        String source = new String(raw, StandardCharsets.UTF_8);
        String requestPath = toRequestPath(file);

        String body;
        if (source.length() > MAX_TRANSFORM_BYTES) {
            log("skip transform (too big): " + requestPath);
            body = source;
        } else if (transpiler == null) {
            body = source;
        } else {
            Transpiler.Result result = transpiler.transpile(source, requestPath, configJson);
            if (result == null || result.unavailable()) {
                body = source;
            } else if (result.failed()) {
                log("transform failed: " + requestPath + " -> " + result.error);
                body = errorModule(requestPath, result.error);
            } else {
                body = result.code;
            }
        }
        writeBytes(out, 200, "OK", "application/javascript; charset=utf-8",
                body.getBytes(StandardCharsets.UTF_8), headOnly);
    }

    private String toRequestPath(File file) {
        String base = rootPath != null ? rootPath : root.getAbsolutePath();
        String path = file.getAbsolutePath();
        if (path.startsWith(base)) {
            path = path.substring(base.length());
        }
        path = path.replace(File.separatorChar, '/');
        if (!path.startsWith("/")) {
            path = "/" + path;
        }
        return path;
    }

    private static boolean isScriptExtension(String ext) {
        for (String candidate : SCRIPT_EXTENSIONS) {
            if (candidate.equals(ext)) {
                return true;
            }
        }
        return false;
    }

    private File resolve(String path) {
        String rel = path;
        while (rel.startsWith("/")) {
            rel = rel.substring(1);
        }
        try {
            String base = rootPath != null ? rootPath : root.getCanonicalPath();
            File direct = new File(root, rel).getCanonicalFile();
            if (!isInside(base, direct)) {
                return null;
            }
            if (direct.exists()) {
                return direct;
            }
            if (!hasExtension(rel)) {
                for (String ext : EXTENSION_FALLBACKS) {
                    File candidate = new File(root, rel + ext).getCanonicalFile();
                    if (isInside(base, candidate) && candidate.isFile()) {
                        return candidate;
                    }
                }
                File index = new File(direct, "index.html").getCanonicalFile();
                if (isInside(base, index) && index.isFile()) {
                    return index;
                }
            }
            return null;
        } catch (IOException e) {
            return null;
        }
    }

    /** Exact path lookup, no extension / index fallbacks (used by the bundler). */
    private File resolveExact(String path) {
        String rel = path;
        while (rel.startsWith("/")) {
            rel = rel.substring(1);
        }
        try {
            String base = rootPath != null ? rootPath : root.getCanonicalPath();
            File file = new File(root, rel).getCanonicalFile();
            if (!isInside(base, file) || !file.isFile()) {
                return null;
            }
            return file;
        } catch (IOException e) {
            return null;
        }
    }

    private static boolean isInside(String rootAbsolute, File file) {
        String p = file.getPath();
        return p.equals(rootAbsolute) || p.startsWith(rootAbsolute + File.separator);
    }

    private static boolean hasExtension(String path) {
        int slash = path.lastIndexOf('/');
        int dot = path.lastIndexOf('.');
        return dot > slash;
    }

    private static String extensionOf(String name) {
        int dot = name.lastIndexOf('.');
        return dot >= 0 && dot < name.length() - 1 ? name.substring(dot + 1) : "";
    }

    private static String contentTypeFor(String name) {
        String ext = extensionOf(name.toLowerCase(Locale.US));
        String type = MIME.get(ext);
        return type != null ? type : "application/octet-stream";
    }

    private static String normalizeRequestPath(String raw) {
        if (raw == null || raw.isEmpty()) {
            return "/";
        }
        String path = raw;
        try {
            path = URLDecoder.decode(path, "UTF-8");
        } catch (Exception ignored) {
            // keep raw
        }
        if (path.startsWith("http://") || path.startsWith("https://")) {
            int slash = path.indexOf('/', path.indexOf("//") + 2);
            path = slash > 0 ? path.substring(slash) : "/";
        }
        if (!path.startsWith("/")) {
            path = "/" + path;
        }
        return path;
    }

    private static String encode(String value) {
        try {
            return URLEncoder.encode(value, "UTF-8");
        } catch (Exception e) {
            return value;
        }
    }

    private static String param(String query, String name) {
        if (query == null || query.isEmpty()) {
            return null;
        }
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            String key = eq >= 0 ? pair.substring(0, eq) : pair;
            if (name.equals(key)) {
                String value = eq >= 0 ? pair.substring(eq + 1) : "";
                try {
                    return URLDecoder.decode(value, "UTF-8");
                } catch (Exception e) {
                    return value;
                }
            }
        }
        return null;
    }

    // -------------------------------------------------------------- bundling

    private void serveBundleScript(OutputStream out, String query, boolean headOnly) throws IOException {
        boolean rebuild = query != null && query.contains("rebuild");
        long now = System.currentTimeMillis();
        String js = bundleJs;
        if (js == null || rebuild || now - bundleStamp > BUNDLE_TTL_MS) {
            js = buildBundle();
        }
        if (js == null) {
            String reason = bundleError == null ? "bundle mode off" : bundleError;
            serveText(out, "application/javascript; charset=utf-8",
                    errorModule(bundleEntry == null ? "/" : bundleEntry, reason), headOnly);
            return;
        }
        serveText(out, "application/javascript; charset=utf-8", js, headOnly);
    }

    private String buildBundle() {
        bundleStamp = System.currentTimeMillis();
        if (!bundleMode || bundleEntry == null) {
            bundleError = "Bundle mode off: project me node_modules folder nahi mila.";
            return null;
        }
        if (transpiler == null) {
            bundleError = "Transpiler available nahi hai.";
            return null;
        }
        if (!bundleLogged) {
            bundleLogged = true;
            log("bundling " + bundleEntry + " (offline, node_modules) ...");
        }
        long started = System.currentTimeMillis();
        Transpiler.Result result = transpiler.bundle(bundleEntry, configJson);
        if (result == null || result.unavailable()) {
            bundleError = "Transpiler engine ready nahi hai.";
            return null;
        }
        if (result.failed()) {
            bundleError = result.error;
            log("bundle failed: " + result.error);
            return null;
        }
        try {
            JSONObject json = new JSONObject(result.code);
            String js = json.optString("js", "");
            String css = json.optString("css", "");
            org.json.JSONArray errors = json.optJSONArray("errors");
            if (errors != null && errors.length() > 0) {
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < errors.length(); i++) {
                    if (sb.length() > 0) {
                        sb.append('\n');
                    }
                    sb.append(errors.optString(i));
                }
                bundleError = "Build errors:\n" + sb;
                log("bundle errors: " + sb);
                return null;
            }
            if (js.isEmpty()) {
                bundleError = "Bundle khali nikla (entry: " + bundleEntry + ")";
                return null;
            }
            bundleError = null;
            bundleJs = js;
            bundleCss = css;
            log("bundle ready (" + js.length() + " bytes js, " + css.length() + " bytes css, "
                    + (System.currentTimeMillis() - started) + " ms)");
            return js;
        } catch (Exception e) {
            bundleError = "Bundle parse failed: " + e;
            return null;
        }
    }

    private String rewriteHtmlForBundle(String html) {
        String stripped = MODULE_SCRIPT_TAG.matcher(html).replaceAll("");
        String injection = "<link rel=\"stylesheet\" href=\"/__devserver/bundle.css\">\n"
                + "<script type=\"module\" src=\"/__devserver/bundle.js\"></script>\n";
        int head = indexOfIgnoreCase(stripped, "</head>");
        if (head >= 0) {
            return stripped.substring(0, head) + injection + stripped.substring(head);
        }
        int body = indexOfIgnoreCase(stripped, "<body");
        if (body >= 0) {
            int close = stripped.indexOf('>', body);
            if (close > 0) {
                return stripped.substring(0, close + 1) + "\n" + injection + stripped.substring(close + 1);
            }
        }
        return injection + stripped;
    }

    // ------------------------------------------------------------ responses

    private void serveText(OutputStream out, String contentType, String text, boolean headOnly)
            throws IOException {
        writeBytes(out, 200, "OK", contentType, text.getBytes(StandardCharsets.UTF_8), headOnly);
    }

    private void writeText(OutputStream out, int status, String reason, String html, boolean headOnly)
            throws IOException {
        writeBytes(out, status, reason, "text/html; charset=utf-8",
                html.getBytes(StandardCharsets.UTF_8), headOnly);
    }

    private void writeBytes(OutputStream out, int status, String reason, String contentType,
                            byte[] body, boolean headOnly) throws IOException {
        StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n");
        head.append("Content-Type: ").append(contentType).append("\r\n");
        head.append("Content-Length: ").append(body.length).append("\r\n");
        head.append("Cache-Control: no-store, no-cache, must-revalidate\r\n");
        head.append("Access-Control-Allow-Origin: *\r\n");
        head.append("Accept-Ranges: none\r\n");
        head.append("Connection: close\r\n\r\n");
        out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
        if (!headOnly) {
            out.write(body);
        }
    }

    // --------------------------------------------------------------- extras

    private static String injectOverlay(String html) {
        String overlay = OVERLAY_SCRIPT;
        int head = indexOfIgnoreCase(html, "</head>");
        if (head >= 0) {
            return html.substring(0, head) + overlay + html.substring(head);
        }
        int body = indexOfIgnoreCase(html, "<body");
        if (body >= 0) {
            int close = html.indexOf('>', body);
            if (close > 0) {
                return html.substring(0, close + 1) + overlay + html.substring(close + 1);
            }
        }
        return overlay + html;
    }

    private static String openOverlayBody(String inner) {
        return "<!doctype html><meta charset=\"utf-8\">"
                + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                + "<body style=\"font-family:system-ui;padding:24px;background:#0f172a;color:#e2e8f0\">"
                + inner;
    }

    private static int indexOfIgnoreCase(String haystack, String needle) {
        return haystack.toLowerCase(Locale.US).indexOf(needle.toLowerCase(Locale.US));
    }

    private static String escapeHtml(String text) {
        return text.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;");
    }

    private String directoryListing(File dir, String urlPath) {
        File[] files = dir.listFiles();
        List<File> items = new ArrayList<File>();
        if (files != null) {
            Collections.addAll(items, files);
        }
        Collections.sort(items, new java.util.Comparator<File>() {
            @Override
            public int compare(File a, File b) {
                if (a.isDirectory() != b.isDirectory()) {
                    return a.isDirectory() ? -1 : 1;
                }
                return a.getName().compareToIgnoreCase(b.getName());
            }
        });

        StringBuilder sb = new StringBuilder();
        sb.append("<!doctype html><html><head><meta charset=\"utf-8\">");
        sb.append("<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">");
        sb.append("<title>").append(escapeHtml(urlPath)).append("</title>");
        sb.append("<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;")
                .append("background:#0f172a;color:#e2e8f0;padding:20px;line-height:1.6}")
                .append("a{color:#22d3ee;text-decoration:none}a:hover{text-decoration:underline}")
                .append("li{list-style:none;padding:2px 0}code{background:#1e293b;padding:2px 6px;border-radius:4px}")
                .append("h1{font-size:18px}small{color:#94a3b8}</style></head><body>");
        sb.append("<h1>Index of ").append(escapeHtml(urlPath)).append("</h1>");
        sb.append("<p><small>Dev Server. ").append(items.size()).append(" entries;</small></p><ul>");

        String base = urlPath.endsWith("/") ? urlPath : urlPath + "/";
        if (base.length() > 1) {
            sb.append("<li><a href=\"").append(escapeHtml(parentOf(base))).append("\">../</a></li>");
        }
        for (File f : items) {
            String label = f.getName() + (f.isDirectory() ? "/" : "");
            sb.append("<li><a href=\"").append(escapeHtml(base + label)).append("\">")
                    .append(escapeHtml(label)).append("</a>");
            if (f.isFile()) {
                sb.append(" <small>").append(f.length()).append(" B</small>");
            }
            sb.append("</li>");
        }
        sb.append("</ul></body></html>");
        return sb.toString();
    }

    private static String parentOf(String dirUrl) {
        String trimmed = dirUrl.endsWith("/") ? dirUrl.substring(0, dirUrl.length() - 1) : dirUrl;
        int idx = trimmed.lastIndexOf('/');
        if (idx <= 0) {
            return "/";
        }
        return trimmed.substring(0, idx + 1);
    }

    private static byte[] readAll(File file) throws IOException {
        long length = file.length();
        if (length > Integer.MAX_VALUE) {
            throw new IOException("File bahut bada hai");
        }
        ByteArrayOutputStream buffer = new ByteArrayOutputStream((int) Math.max(length, 64));
        FileInputStream in = new FileInputStream(file);
        try {
            byte[] chunk = new byte[32768];
            int read;
            while ((read = in.read(chunk)) > 0) {
                buffer.write(chunk, 0, read);
            }
        } finally {
            in.close();
        }
        return buffer.toByteArray();
    }

    /** Best effort local IPv4 so the project can be opened from another device. */
    public static String localIp() {
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface nic = interfaces.nextElement();
                if (nic.isLoopback() || !nic.isUp()) {
                    continue;
                }
                Enumeration<InetAddress> addresses = nic.getInetAddresses();
                while (addresses.hasMoreElements()) {
                    InetAddress address = addresses.nextElement();
                    if (address instanceof Inet4Address && !address.isLoopbackAddress()
                            && address.isSiteLocalAddress()) {
                        return address.getHostAddress();
                    }
                }
            }
        } catch (Exception ignored) {
            // no network
        }
        return null;
    }

    /** Injected into every served HTML page so runtime errors are visible on the phone. */
    private static final String OVERLAY_SCRIPT =
            "<script>(function(){"
                    + "function benign(message){"
                    + "return /ResizeObserver loop/i.test(message)"
                    + "|| /^Script error\\\\.?$/i.test(message)"
                    + "|| /AbortError/i.test(message)"
                    + "|| /webkit.*cancel/i.test(message);}"
                    + "function show(message){try{"
                    + "if(!message||benign(message))return;"
                    + "if(message.length>2000)message=message.slice(0,2000)+'\\n...';"
                    + "var id='__devserver_overlay';var box=document.getElementById(id);"
                    + "if(!box){box=document.createElement('pre');box.id=id;"
                    + "box.style.cssText='position:fixed;left:0;right:0;bottom:0;max-height:45%;overflow:auto;"
                    + "margin:0;padding:12px;background:rgba(127,29,29,.96);color:#fff;"
                    + "font:12px ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;"
                    + "z-index:2147483647;border-top:2px solid #f87171';"
                    + "box.addEventListener('click',function(){box.remove();});"
                    + "(document.body||document.documentElement).appendChild(box);}"
                    + "box.textContent=(box.textContent?box.textContent+'\\n\\n':'TAP TO DISMISS \u2715\\n\\n')+message;}catch(e){}}"
                    + "window.__devServerError=show;"
                    + "window.addEventListener('error',function(event){"
                    + "var target=event.target;"
                    + "if(target&&target!==window&&(target.src||target.href)){"
                    + "show('Failed to load: '+(target.src||target.href));return;}"
                    + "if(event.message){show('Error: '+event.message+(event.filename?'\\n'+event.filename+':'+event.lineno:''));}"
                    + "},true);"
                    + "window.addEventListener('unhandledrejection',function(event){"
                    + "var reason=event.reason;"
                    + "show('Unhandled rejection: '+((reason&&reason.message)||reason||'unknown'));});"
                    + "})();</script>";
}
