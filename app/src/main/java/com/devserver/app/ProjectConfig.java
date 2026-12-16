package com.devserver.app;

import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Reads what the bundler needs to know about the imported project:
 *
 *   deps  - react version etc. from package.json (used for esm.sh URLs)
 *   env   - VITE_* variables from .env files + vite defaults
 *   alias - "@" -> "/src" style aliases from tsconfig.json / vite.config.ts
 *
 * Everything is best effort: a broken package.json never breaks the server.
 */
public final class ProjectConfig {

    private static final String TAG = "ProjectConfig";

    private static final Pattern PATH_ENTRY =
            Pattern.compile("\"([^\"]+)\"\\s*:\\s*\\[\\s*\"([^\"]+)\"");

    private static final Pattern MODULE_SCRIPT =
            Pattern.compile("<script[^>]*type\\s*=\\s*[\"']module[\"'][^>]*>", Pattern.CASE_INSENSITIVE);

    private static final Pattern SRC_ATTR =
            Pattern.compile("src\\s*=\\s*[\"']([^\"']+)[\"']", Pattern.CASE_INSENSITIVE);

    private static final String[] ENTRY_CANDIDATES = {
            "/src/main.tsx", "/src/main.ts", "/src/index.tsx", "/src/index.ts",
            "/src/main.jsx", "/src/main.js", "/src/App.tsx", "/src/App.ts",
            "/main.tsx", "/main.ts", "/index.tsx", "/index.ts", "/app.tsx", "/main.jsx"
    };

    private static final Pattern VITE_ALIAS =
            Pattern.compile("[\"']([^\"'\\s]+)[\"']\\s*:\\s*(?:path\\.resolve\\([^)]*?[\"']([^\"']+)[\"']\\s*\\)|[\"']([^\"'/][^\"']*)[\"'])");

    private ProjectConfig() {
    }

    public static String build(File projectDir) {
        return build(projectDir, false);
    }

    /**
     * @param allowCdn when true, packages that are not available locally may be
     *                 fetched from esm.sh (needs internet). Off by default so the
     *                 server works completely offline.
     */
    public static String build(File projectDir, boolean allowCdn) {
        JSONObject config = new JSONObject();
        try {
            config.put("deps", readDeps(projectDir));
            config.put("env", readEnv(projectDir));
            config.put("alias", readAliases(projectDir));
            config.put("cdn", allowCdn);
            boolean nodeModules = new File(projectDir, "node_modules").isDirectory();
            config.put("hasNodeModules", nodeModules);
            String entry = detectEntry(projectDir);
            if (entry != null) {
                config.put("entry", entry);
            }
            // org.json escapes '/' as '\/', which is valid JSON but noisy in logs;
            // both forms parse to the same string.
            String json = config.toString().replace("\\/", "/");
            Log.i(TAG, "config: " + (json.length() > 500 ? json.substring(0, 500) + "..." : json));
            return json;
        } catch (Exception e) {
            Log.w(TAG, "config build failed: " + e);
            return "{}";
        }
    }

    // ------------------------------------------------------------ entry file

    /**
     * Finds the module script the project boots from: index.html first, then the
     * usual Vite entry points. Used for bundle mode (node_modules present).
     */
    public static String detectEntry(File projectDir) {
        String html = readText(new File(projectDir, "index.html"));
        if (html != null) {
            Matcher scripts = MODULE_SCRIPT.matcher(html);
            while (scripts.find()) {
                Matcher src = SRC_ATTR.matcher(scripts.group());
                if (!src.find()) {
                    continue;
                }
                String candidate = src.group(1);
                if (candidate.startsWith("http") || candidate.startsWith("//")) {
                    continue;
                }
                String normalized = candidate.startsWith("/") ? candidate : "/" + candidate;
                if (fileExists(projectDir, normalized)) {
                    return normalized;
                }
            }
        }
        for (String candidate : ENTRY_CANDIDATES) {
            if (fileExists(projectDir, candidate)) {
                return candidate;
            }
        }
        return null;
    }

    private static boolean fileExists(File projectDir, String requestPath) {
        File file = new File(projectDir, requestPath);
        if (file.isFile()) {
            return true;
        }
        for (String ext : new String[]{".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs"}) {
            if (new File(projectDir, requestPath + ext).isFile()) {
                return true;
            }
        }
        return false;
    }

    // ------------------------------------------------------------- deps

    private static JSONObject readDeps(File projectDir) {
        JSONObject deps = new JSONObject();
        JSONObject pkg = readJson(new File(projectDir, "package.json"));
        if (pkg == null) {
            return deps;
        }
        collect(pkg.optJSONObject("dependencies"), deps);
        collect(pkg.optJSONObject("devDependencies"), deps);
        collect(pkg.optJSONObject("peerDependencies"), deps);
        collect(pkg.optJSONObject("optionalDependencies"), deps);
        return deps;
    }

    private static void collect(JSONObject from, JSONObject into) {
        if (from == null) {
            return;
        }
        try {
            Iterator<String> keys = from.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                String value = from.optString(key, "");
                if (value.isEmpty()) {
                    continue;
                }
                try {
                    into.put(key, value);
                } catch (Exception ignored) {
                    // skip this key
                }
            }
        } catch (Exception ignored) {
            // nothing to do
        }
    }

    // -------------------------------------------------------------- env

    private static JSONObject readEnv(File projectDir) {
        JSONObject env = new JSONObject();
        String[] files = {".env", ".env.example", ".env.local", ".env.development", ".env.development.local"};
        Map<String, String> merged = new LinkedHashMap<String, String>();
        for (String name : files) {
            File file = new File(projectDir, name);
            if (!file.isFile()) {
                continue;
            }
            String text = readText(file);
            if (text == null) {
                continue;
            }
            for (String rawLine : text.split("\n")) {
                String line = rawLine.trim();
                if (line.isEmpty() || line.startsWith("#")) {
                    continue;
                }
                int eq = line.indexOf('=');
                if (eq <= 0) {
                    continue;
                }
                String key = line.substring(0, eq).trim();
                String value = line.substring(eq + 1).trim();
                if (value.length() >= 2) {
                    char first = value.charAt(0);
                    char last = value.charAt(value.length() - 1);
                    if ((first == '"' && last == '"') || (first == '\'' && last == '\'')) {
                        value = value.substring(1, value.length() - 1);
                    }
                }
                if (!key.isEmpty() && key.matches("[A-Za-z_][A-Za-z0-9_]*")) {
                    merged.put(key, value);
                }
            }
        }
        for (Map.Entry<String, String> entry : merged.entrySet()) {
            try {
                env.put(entry.getKey(), entry.getValue());
            } catch (Exception ignored) {
                // skip
            }
        }
        return env;
    }

    // ------------------------------------------------------------ aliases

    private static JSONArray readAliases(File projectDir) {
        Map<String, String> aliases = new LinkedHashMap<String, String>();

        String tsconfig = readText(new File(projectDir, "tsconfig.json"));
        if (tsconfig == null) {
            tsconfig = readText(new File(projectDir, "jsconfig.json"));
        }
        if (tsconfig != null) {
            int paths = tsconfig.indexOf("\"paths\"");
            if (paths < 0) {
                paths = tsconfig.indexOf("'paths'");
            }
            if (paths >= 0) {
                int open = tsconfig.indexOf('{', paths);
                int close = tsconfig.indexOf('}', open);
                if (open > 0 && close > open) {
                    String block = tsconfig.substring(open, close);
                    Matcher matcher = PATH_ENTRY.matcher(block);
                    while (matcher.find()) {
                        String pattern = matcher.group(1);
                        String target = matcher.group(2);
                        String prefix = pattern.endsWith("/*")
                                ? pattern.substring(0, pattern.length() - 2)
                                : pattern;
                        String base = target.endsWith("/*")
                                ? target.substring(0, target.length() - 2)
                                : target;
                        if (!prefix.isEmpty() && !base.isEmpty()) {
                            aliases.put(prefix, normalize(base));
                        }
                    }
                }
            }
        }

        for (String viteName : new String[]{"vite.config.ts", "vite.config.js", "vite.config.mjs"}) {
            String vite = readText(new File(projectDir, viteName));
            if (vite == null) {
                continue;
            }
            Matcher matcher = VITE_ALIAS.matcher(vite);
            while (matcher.find()) {
                String prefix = matcher.group(1);
                String target = matcher.group(2) != null ? matcher.group(2) : matcher.group(3);
                if (prefix == null || target == null || prefix.startsWith(".") || prefix.startsWith("/")) {
                    continue;
                }
                if ("alias".equals(prefix) || "resolve".equals(prefix)) {
                    continue;
                }
                String normalized = normalize(target);
                if (!aliases.containsKey(prefix)) {
                    aliases.put(prefix, normalized);
                }
            }
        }

        JSONArray array = new JSONArray();
        for (Map.Entry<String, String> entry : aliases.entrySet()) {
            JSONArray pair = new JSONArray();
            pair.put(entry.getKey());
            pair.put(entry.getValue());
            array.put(pair);
        }
        return array;
    }

    private static String normalize(String path) {
        String value = path.trim();
        if (value.startsWith("./")) {
            value = value.substring(2);
        }
        if (!value.startsWith("/")) {
            value = "/" + value;
        }
        if (value.endsWith("/")) {
            value = value.substring(0, value.length() - 1);
        }
        return value;
    }

    // -------------------------------------------------------------- io

    private static JSONObject readJson(File file) {
        String text = readText(file);
        if (text == null) {
            return null;
        }
        try {
            return new JSONObject(text);
        } catch (Exception e) {
            Log.w(TAG, "bad json " + file.getName() + ": " + e.getMessage());
            return null;
        }
    }

    private static String readText(File file) {
        if (file == null || !file.isFile()) {
            return null;
        }
        InputStream in = null;
        try {
            in = new FileInputStream(file);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            int total = 0;
            while ((read = in.read(buffer)) > 0) {
                total += read;
                if (total > 4 * 1024 * 1024) {
                    break;
                }
                out.write(buffer, 0, read);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (Exception ignored) {
                    // nothing
                }
            }
        }
    }
}
