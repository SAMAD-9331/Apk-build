package com.devserver.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.CompoundButton;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Dev Server - a tiny on-device development server.
 *
 * Workflow:
 *   1. Import a .zip project   -> extracted into filesDir/www
 *   2. Start the server        -> http://127.0.0.1:PORT
 *   3. Preview / open browser  -> .ts / .tsx / .jsx files are transpiled on the fly
 */
public class MainActivity extends Activity {

    private static final int REQ_ZIP = 1001;
    private static final int MATCH_PARENT = ViewGroup.LayoutParams.MATCH_PARENT;
    private static final int WRAP_CONTENT = ViewGroup.LayoutParams.WRAP_CONTENT;

    private TextView statusView;
    private TextView logView;
    private EditText portView;
    private FrameLayout rootLayout;
    private CheckBox cdnBox;
    private static final String PREFS = "devserver";
    private static final String PREF_CDN = "allow_cdn";

    private LocalServer server;
    private Transpiler transpiler;
    private final Handler ui = new Handler(Looper.getMainLooper());

    private File wwwDir;
    private int fileCount;
    private int lastPort = 8080;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        wwwDir = new File(getFilesDir(), "www");
        if (!wwwDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            wwwDir.mkdirs();
        }

        buildUi();

        transpiler = new Transpiler();
        transpiler.setListener(new Transpiler.Listener() {
            @Override
            public void onLog(String line) {
                log(line);
            }
        });
        transpiler.attach(this, rootLayout);

        ensureSampleProject();
        refreshStatus();
        log("Dev Server ready.");
        log("Tip: import a .zip project, then press Start.");

        // start right away so the local URL is usable without extra taps
        startServer();
    }

    // ------------------------------------------------------------------ UI

    private int dp(int value) {
        return (int) (getResources().getDisplayMetrics().density * value);
    }

    private LinearLayout.LayoutParams lp(int height, float weight) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(MATCH_PARENT, height);
        p.weight = weight;
        p.topMargin = dp(6);
        return p;
    }

    private void buildUi() {
        rootLayout = new FrameLayout(this);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(14);
        col.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("Dev Server");
        title.setTextSize(22f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        col.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText("Run JS / TS / TSX from a .zip project on this phone");
        subtitle.setTextSize(12f);
        col.addView(subtitle);

        statusView = new TextView(this);
        statusView.setTextSize(12f);
        statusView.setPadding(0, dp(8), 0, dp(8));
        statusView.setTypeface(Typeface.MONOSPACE);
        col.addView(statusView);

        Button importBtn = new Button(this);
        importBtn.setText("Import project (.zip)");
        importBtn.setAllCaps(false);
        importBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                pickZip();
            }
        });
        col.addView(importBtn, lp(WRAP_CONTENT, 0f));

        LinearLayout portRow = new LinearLayout(this);
        portRow.setOrientation(LinearLayout.HORIZONTAL);
        portRow.setPadding(0, dp(6), 0, 0);

        TextView portLabel = new TextView(this);
        portLabel.setText("Port  ");
        portLabel.setTextSize(14f);
        portRow.addView(portLabel, new LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT));

        portView = new EditText(this);
        portView.setText(String.valueOf(lastPort));
        portView.setTextSize(14f);
        portView.setSingleLine(true);
        portView.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        LinearLayout.LayoutParams portLp = new LinearLayout.LayoutParams(0, WRAP_CONTENT);
        portLp.weight = 1f;
        portRow.addView(portView, portLp);
        col.addView(portRow, lp(WRAP_CONTENT, 0f));

        cdnBox = new CheckBox(this);
        cdnBox.setText("Allow CDN (internet) for missing packages");
        cdnBox.setChecked(isCdnAllowed());
        cdnBox.setOnCheckedChangeListener(new CompoundButton.OnCheckedChangeListener() {
            @Override
            public void onCheckedChanged(CompoundButton button, boolean checked) {
                getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(PREF_CDN, checked).apply();
                log(checked
                        ? "CDN on: jo package local nahi mila wo esm.sh se aayega."
                        : "Offline mode: sirf local node_modules + app ke andar ke modules.");
                if (server != null) {
                    server.setConfig(ProjectConfig.build(wwwDir, checked));
                }
                refreshStatus();
            }
        });
        col.addView(cdnBox, lp(WRAP_CONTENT, 0f));

        LinearLayout row1 = new LinearLayout(this);
        row1.setOrientation(LinearLayout.HORIZONTAL);

        Button startBtn = new Button(this);
        startBtn.setText("Start");
        startBtn.setAllCaps(false);
        startBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startServer();
            }
        });
        LinearLayout.LayoutParams w1 = new LinearLayout.LayoutParams(0, WRAP_CONTENT);
        w1.weight = 1f;
        row1.addView(startBtn, w1);

        Button stopBtn = new Button(this);
        stopBtn.setText("Stop");
        stopBtn.setAllCaps(false);
        stopBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                stopServer();
            }
        });
        LinearLayout.LayoutParams w2 = new LinearLayout.LayoutParams(0, WRAP_CONTENT);
        w2.weight = 1f;
        row1.addView(stopBtn, w2);
        col.addView(row1, lp(WRAP_CONTENT, 0f));

        LinearLayout row2 = new LinearLayout(this);
        row2.setOrientation(LinearLayout.HORIZONTAL);

        Button previewBtn = new Button(this);
        previewBtn.setText("Preview");
        previewBtn.setAllCaps(false);
        previewBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openPreview();
            }
        });
        LinearLayout.LayoutParams w3 = new LinearLayout.LayoutParams(0, WRAP_CONTENT);
        w3.weight = 1f;
        row2.addView(previewBtn, w3);

        Button browserBtn = new Button(this);
        browserBtn.setText("Open in browser");
        browserBtn.setAllCaps(false);
        browserBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openExternal();
            }
        });
        LinearLayout.LayoutParams w4 = new LinearLayout.LayoutParams(0, WRAP_CONTENT);
        w4.weight = 1f;
        row2.addView(browserBtn, w4);
        col.addView(row2, lp(WRAP_CONTENT, 0f));

        Button bundleSampleBtn = new Button(this);
        bundleSampleBtn.setText("Load offline bundle sample");
        bundleSampleBtn.setAllCaps(false);
        bundleSampleBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                loadSample("sample-bundle");
            }
        });
        col.addView(bundleSampleBtn, lp(WRAP_CONTENT, 0f));

        Button testBtn = new Button(this);
        testBtn.setText("Self test (bundler)");
        testBtn.setAllCaps(false);
        testBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                runSelfTest();
            }
        });
        col.addView(testBtn, lp(WRAP_CONTENT, 0f));

        TextView logTitle = new TextView(this);
        logTitle.setText("Console");
        logTitle.setTextSize(13f);
        logTitle.setTypeface(Typeface.DEFAULT_BOLD);
        logTitle.setPadding(0, dp(10), 0, dp(2));
        col.addView(logTitle);

        ScrollView logScroll = new ScrollView(this);
        logView = new TextView(this);
        logView.setTextSize(11f);
        logView.setTypeface(Typeface.MONOSPACE);
        logView.setTextIsSelectable(true);
        logScroll.addView(logView);
        LinearLayout.LayoutParams logLp = new LinearLayout.LayoutParams(MATCH_PARENT, 0);
        logLp.weight = 1f;
        logScroll.setLayoutParams(logLp);
        col.addView(logScroll, logLp);

        rootLayout.addView(col, new FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT));
        setContentView(rootLayout);
    }

    private void log(final String line) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    log(line);
                }
            });
            return;
        }
        if (logView == null) {
            return;
        }
        String text = logView.getText().toString();
        if (text.length() > 40000) {
            text = text.substring(text.length() - 20000);
        }
        logView.setText(text + line + "\n");
        final ScrollView scroll = (ScrollView) logView.getParent();
        if (scroll != null) {
            scroll.post(new Runnable() {
                @Override
                public void run() {
                    scroll.fullScroll(View.FOCUS_DOWN);
                }
            });
        }
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    private boolean isCdnAllowed() {
        return getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(PREF_CDN, false);
    }

    private void refreshStatus() {
        countFiles();
        boolean running = server != null && server.isRunning();
        String state = running ? "RUNNING on port " + server.getPort() : "STOPPED";
        String mode = running && server.isBundleMode() ? "bundle (node_modules)" : "transform";
        statusView.setText(state
                + "\nproject files: " + fileCount
                + "\nmode: " + mode + "  |  cdn: " + (isCdnAllowed() ? "on" : "off")
                + "\nengine: " + transpiler.getState()
                + "\n" + wwwDir.getAbsolutePath());
    }

    // -------------------------------------------------------------- server

    private void startServer() {
        if (server != null && server.isRunning()) {
            toast("Server already running");
            return;
        }
        int port;
        try {
            port = Integer.parseInt(portView.getText().toString().trim());
        } catch (NumberFormatException e) {
            toast("Port number galat hai");
            return;
        }
        if (port < 1024 || port > 65535) {
            toast("Port 1024 - 65535 ke beech rakho");
            return;
        }

        String config = ProjectConfig.build(wwwDir, isCdnAllowed());
        LocalServer s = new LocalServer(wwwDir, port, transpiler, getAssets(), config);
        s.setListener(new LocalServer.Listener() {
            @Override
            public void onLog(String line) {
                log(line);
            }
        });
        try {
            s.start();
            server = s;
            lastPort = port;
            log("Server started: http://127.0.0.1:" + port);
            log("Bundler loading (esbuild.wasm) ...");
            transpiler.load(port);
            String ip = LocalServer.localIp();
            if (ip != null) {
                log("Same WiFi se: http://" + ip + ":" + port);
            }
            refreshStatus();
        } catch (Exception e) {
            log("Start failed: " + e);
            toast("Start failed: " + e.getMessage());
            s.stop();
        }
    }

    private void stopServer() {
        if (server == null) {
            toast("Server already stopped");
            return;
        }
        server.stop();
        server = null;
        log("Server stopped.");
        refreshStatus();
    }

    private String currentUrl() {
        int port = lastPort;
        if (server != null && server.isRunning()) {
            port = server.getPort();
        }
        return "http://127.0.0.1:" + port + "/";
    }

    private void openPreview() {
        Intent intent = new Intent(this, PreviewActivity.class);
        intent.putExtra(PreviewActivity.EXTRA_URL, currentUrl());
        startActivity(intent);
    }

    private void openExternal() {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(currentUrl()));
            startActivity(intent);
        } catch (Exception e) {
            toast("Koi browser nahi mila");
        }
    }

    // ---------------------------------------------------------------- zip

    private void pickZip() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                "application/zip",
                "application/x-zip-compressed",
                "application/octet-stream"
        });
        try {
            startActivityForResult(intent, REQ_ZIP);
        } catch (Exception e) {
            toast("File picker nahi khula");
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_ZIP && resultCode == RESULT_OK && data != null && data.getData() != null) {
            importZip(data.getData());
        }
    }

    private void importZip(final Uri uri) {
        log("Importing zip ...");
        refreshStatus();
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final int count = ZipImporter.extract(MainActivity.this, uri, wwwDir);
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            refreshStatus();
                            log("Imported " + count + " files.");
                            if (server != null) {
                                server.setConfig(ProjectConfig.build(wwwDir, isCdnAllowed()));
                                log("Project config reloaded.");
                            }
                            toast("Project loaded (" + count + " files)");
                        }
                    });
                } catch (final Exception e) {
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            log("Import failed: " + e);
                            toast("Import failed");
                        }
                    });
                }
            }
        }).start();
    }

    private void loadSample(final String sampleName) {
        log("Loading sample: " + sampleName + " ...");
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    ZipImporter.deleteRecursive(wwwDir);
                    //noinspection ResultOfMethodCallIgnored
                    wwwDir.mkdirs();
                    final int files = AssetLoader.copyDir(getAssets(), sampleName, wwwDir);
                    File fixtureModules = new File(wwwDir, "modules");
                    if (fixtureModules.isDirectory()) {
                        //noinspection ResultOfMethodCallIgnored
                        fixtureModules.renameTo(new File(wwwDir, "node_modules"));
                    }
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            if (server != null) {
                                server.setConfig(ProjectConfig.build(wwwDir, isCdnAllowed()));
                            }
                            refreshStatus();
                            log("Sample loaded: " + sampleName + " (" + files + " files)");
                            toast("Sample loaded");
                        }
                    });
                } catch (final Exception e) {
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            log("Sample load failed: " + e);
                        }
                    });
                }
            }
        }).start();
    }

    // ---------------------------------------------------------- self test

    private void runSelfTest() {
        log("--- self test ---");
        log("engine: " + transpiler.getState());
        final String cfg = ProjectConfig.build(wwwDir, isCdnAllowed());
        log("config: " + (cfg.length() > 240 ? cfg.substring(0, 240) + "..." : cfg));
        final String sample = "const count: number = 41;\n"
                + "export default <div className=\"x\">{count + 1}</div>;\n";
        new Thread(new Runnable() {
            @Override
            public void run() {
                Transpiler.Result result = transpiler.transpile(sample, "/__selftest.tsx", cfg);
                if (result == null || result.unavailable()) {
                    log("FAIL: engine unavailable (files will be served untransformed)");
                } else if (result.failed()) {
                    log("FAIL: " + result.error);
                } else {
                    log("OK: transform works\n" + result.code.trim());
                }
            }
        }).start();
    }

    // ------------------------------------------------------------- sample

    private void ensureSampleProject() {
        File[] files = wwwDir.listFiles();
        if (files != null && files.length > 0) {
            return;
        }
        try {
            copyAssetDir("sample", wwwDir);
            log("Sample project ready.");
        } catch (Exception e) {
            log("Sample copy failed: " + e);
        }
    }

    private void copyAssetDir(String assetPath, File dest) throws IOException {
        String[] list = getAssets().list(assetPath);
        if (list == null) {
            return;
        }
        if (list.length == 0) {
            File parent = dest.getParentFile();
            if (parent != null && !parent.exists()) {
                //noinspection ResultOfMethodCallIgnored
                parent.mkdirs();
            }
            InputStream in = getAssets().open(assetPath);
            try {
                OutputStream out = new FileOutputStream(dest);
                try {
                    byte[] buf = new byte[8192];
                    int read;
                    while ((read = in.read(buf)) > 0) {
                        out.write(buf, 0, read);
                    }
                    out.flush();
                } finally {
                    out.close();
                }
            } finally {
                in.close();
            }
            return;
        }
        if (!dest.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dest.mkdirs();
        }
        for (String name : list) {
            copyAssetDir(assetPath + "/" + name, new File(dest, name));
        }
    }

    private void countFiles() {
        fileCount = countIn(wwwDir);
    }

    private int countIn(File dir) {
        File[] files = dir.listFiles();
        if (files == null) {
            return 0;
        }
        int total = 0;
        for (File f : files) {
            if (f.isDirectory()) {
                total += countIn(f);
            } else {
                total++;
            }
        }
        return total;
    }

    // ------------------------------------------------------------ lifecycle

    @Override
    protected void onDestroy() {
        if (server != null) {
            server.stop();
            server = null;
        }
        if (transpiler != null) {
            transpiler.destroy();
            transpiler = null;
        }
        super.onDestroy();
    }
}
