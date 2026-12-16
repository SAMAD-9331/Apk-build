package com.devserver.app;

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

/**
 * A tiny static file HTTP server written with plain Java sockets.
 *
 * Extra features that matter for a dev server:
 *   - .ts / .tsx / .jsx are transpiled to JavaScript before being sent
 *   - extension-less imports resolve to .ts/.tsx/.js/.jsx or index.html
 *   - SPA fallback to index.html
 *   - CORS headers + no-store caching
 */
public class LocalServer {

    public interface Listener {
        void onLog(String line);
    }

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
        MIME.put("ico", "image/x-icon");
        MIME.put("bmp", "image/bmp");
        MIME.put("woff", "font/woff");
        MIME.put("woff2", "font/woff2");
        MIME.put("ttf", "font/ttf");
        MIME.put("otf", "font/otf");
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
            ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".json", ".html"
    };

    private final File root;
    private final int port;
    private final Transpiler transpiler;
    private final ExecutorService pool = Executors.newCachedThreadPool();

    private ServerSocket serverSocket;
    private volatile boolean running;
    private Listener listener;

    public LocalServer(File root, int port, Transpiler transpiler) {
        this.root = root;
        this.port = port;
        this.transpiler = transpiler;
    }

    public void setListener(Listener listener) {
        this.listener = listener;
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
        }
    }

    // ------------------------------------------------------------ lifecycle

    public void start() throws IOException {
        if (!root.exists() && !root.mkdirs()) {
            throw new IOException("Project folder ban nahi paaya");
        }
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
            socket.setSoTimeout(20000);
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
            serve(out, target, headOnly);
            out.flush();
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
        int q = path.indexOf('?');
        if (q >= 0) {
            path = path.substring(0, q);
        }
        int h = path.indexOf('#');
        if (h >= 0) {
            path = path.substring(0, h);
        }
        try {
            path = URLDecoder.decode(path, "UTF-8");
        } catch (Exception ignored) {
            // keep the raw path
        }
        if (path.isEmpty()) {
            path = "/";
        }
        log("GET " + path);

        File file = resolve(path);
        if (file == null) {
            File index = new File(root, "index.html");
            if (!hasExtension(path) && index.isFile()) {
                sendFile(out, index, headOnly);
                return;
            }
            writeText(out, 404, "Not Found",
                    "<!doctype html><meta name=viewport content=\"width=device-width,initial-scale=1\">"
                            + "<body style=\"font-family:system-ui;padding:24px\">"
                            + "<h1>404</h1><p>File nahi mili: <code>" + escapeHtml(path) + "</code></p>"
                            + "<p><a href=\"/\">Project root</a></p></body>",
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

    private File resolve(String path) {
        String rel = path;
        while (rel.startsWith("/")) {
            rel = rel.substring(1);
        }
        try {
            String rootPath = root.getCanonicalPath();
            File direct = new File(root, rel).getCanonicalFile();
            if (!isInside(rootPath, direct)) {
                return null;
            }
            if (direct.exists()) {
                return direct;
            }
            if (!hasExtension(rel)) {
                for (String ext : EXTENSION_FALLBACKS) {
                    File candidate = new File(root, rel + ext).getCanonicalFile();
                    if (isInside(rootPath, candidate) && candidate.isFile()) {
                        return candidate;
                    }
                }
                File index = new File(direct, "index.html").getCanonicalFile();
                if (isInside(rootPath, index) && index.isFile()) {
                    return index;
                }
            }
            return null;
        } catch (IOException e) {
            return null;
        }
    }

    private static boolean isInside(String rootPath, File file) {
        String p = file.getPath();
        return p.equals(rootPath) || p.startsWith(rootPath + File.separator);
    }

    private static boolean hasExtension(String path) {
        int slash = path.lastIndexOf('/');
        int dot = path.lastIndexOf('.');
        return dot > slash;
    }

    private void sendFile(OutputStream out, File file, boolean headOnly) throws IOException {
        String name = file.getName().toLowerCase(Locale.US);
        boolean transpile = name.endsWith(".ts") || name.endsWith(".tsx") || name.endsWith(".jsx");
        byte[] body;
        String contentType;

        if (transpile) {
            String source = new String(readAll(file), StandardCharsets.UTF_8);
            String compiled = null;
            if (transpiler != null) {
                compiled = transpiler.transpile(source, file.getName());
            }
            if (compiled == null || compiled.isEmpty()) {
                compiled = source;
            }
            body = compiled.getBytes(StandardCharsets.UTF_8);
            contentType = "application/javascript; charset=utf-8";
        } else {
            body = readAll(file);
            contentType = contentTypeFor(name);
        }

        StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 200 OK\r\n");
        head.append("Content-Type: ").append(contentType).append("\r\n");
        head.append("Content-Length: ").append(body.length).append("\r\n");
        head.append("Cache-Control: no-store, no-cache, must-revalidate\r\n");
        head.append("Access-Control-Allow-Origin: *\r\n");
        head.append("Connection: close\r\n\r\n");
        out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
        if (!headOnly) {
            out.write(body);
        }
    }

    private static String contentTypeFor(String name) {
        int dot = name.lastIndexOf('.');
        if (dot >= 0 && dot < name.length() - 1) {
            String ext = name.substring(dot + 1);
            String type = MIME.get(ext);
            if (type != null) {
                return type;
            }
        }
        return "application/octet-stream";
    }

    private static byte[] readAll(File file) throws IOException {
        long length = file.length();
        if (length > Integer.MAX_VALUE) {
            throw new IOException("File bahut bada hai");
        }
        ByteArrayOutputStream buffer = new ByteArrayOutputStream((int) Math.max(length, 64));
        FileInputStream in = new FileInputStream(file);
        try {
            byte[] chunk = new byte[16384];
            int read;
            while ((read = in.read(chunk)) > 0) {
                buffer.write(chunk, 0, read);
            }
        } finally {
            in.close();
        }
        return buffer.toByteArray();
    }

    private void writeText(OutputStream out, int status, String reason, String html, boolean headOnly)
            throws IOException {
        byte[] body = html.getBytes(StandardCharsets.UTF_8);
        StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n");
        head.append("Content-Type: text/html; charset=utf-8\r\n");
        head.append("Content-Length: ").append(body.length).append("\r\n");
        head.append("Cache-Control: no-store\r\n");
        head.append("Access-Control-Allow-Origin: *\r\n");
        head.append("Connection: close\r\n\r\n");
        out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
        if (!headOnly) {
            out.write(body);
        }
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

    private static String escapeHtml(String text) {
        return text.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;");
    }

    /**
     * Best effort local network IPv4 address so the project can be opened from
     * another device on the same WiFi. Returns null when nothing is found.
     */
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
}
