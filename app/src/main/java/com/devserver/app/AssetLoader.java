package com.devserver.app;

import android.content.res.AssetManager;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Copies a folder from the APK assets into the project folder. Used for the
 * built in sample projects (one for transform mode, one that ships a
 * node_modules folder to demo offline bundling).
 */
public final class AssetLoader {

    private AssetLoader() {
    }

    public static int copyDir(AssetManager assets, String assetDir, File dest) throws IOException {
        return copyInto(assets, assetDir, dest, 0);
    }

    private static int copyInto(AssetManager assets, String assetPath, File dest, int count)
            throws IOException {
        String[] children = assets.list(assetPath);
        if (children == null) {
            return count;
        }
        if (children.length == 0) {
            return copyFile(assets, assetPath, dest) ? count + 1 : count;
        }
        if (!dest.exists() && !dest.mkdirs()) {
            throw new IOException("Folder ban nahi paaya: " + dest);
        }
        for (String child : children) {
            count = copyInto(assets, assetPath + "/" + child, new File(dest, child), count);
        }
        return count;
    }

    private static boolean copyFile(AssetManager assets, String assetPath, File dest) {
        InputStream in = null;
        OutputStream out = null;
        try {
            File parent = dest.getParentFile();
            if (parent != null && !parent.exists()) {
                //noinspection ResultOfMethodCallIgnored
                parent.mkdirs();
            }
            in = assets.open(assetPath);
            out = new FileOutputStream(dest);
            byte[] buffer = new byte[16384];
            int read;
            while ((read = in.read(buffer)) > 0) {
                out.write(buffer, 0, read);
            }
            out.flush();
            return true;
        } catch (Exception e) {
            return false;
        } finally {
            closeQuietly(in);
            closeQuietly(out);
        }
    }

    private static void closeQuietly(java.io.Closeable closeable) {
        if (closeable != null) {
            try {
                closeable.close();
            } catch (IOException ignored) {
                // nothing
            }
        }
    }

    /** Reads a small text asset, or null. */
    public static String readText(AssetManager assets, String assetPath) {
        InputStream in = null;
        try {
            in = assets.open(assetPath);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) > 0) {
                out.write(buffer, 0, read);
            }
            return new String(out.toByteArray(), "UTF-8");
        } catch (Exception e) {
            return null;
        } finally {
            closeQuietly(in);
        }
    }
}
