package com.devserver.app;

import android.content.Context;
import android.net.Uri;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Extracts a user picked .zip into the project folder.
 *
 * - protects against zip-slip (entries outside the destination)
 * - clears the previous project first
 * - if the zip has a single top level folder (very common for GitHub / npm
 *   downloads) its contents are moved up so index.html sits at the root
 */
public final class ZipImporter {

    private ZipImporter() {
    }

    public static int extract(Context context, Uri uri, File destDir) throws IOException {
        if (!destDir.exists() && !destDir.mkdirs()) {
            throw new IOException("Project folder ban nahi paaya");
        }
        deleteRecursive(destDir);
        if (!destDir.mkdirs() && !destDir.exists()) {
            throw new IOException("Project folder ban nahi paaya");
        }

        String rootPath = destDir.getCanonicalPath();
        int count = 0;

        InputStream input = context.getContentResolver().openInputStream(uri);
        if (input == null) {
            throw new IOException("Zip file khul nahi rahi");
        }
        ZipInputStream zip = new ZipInputStream(input);
        try {
            ZipEntry entry;
            byte[] buffer = new byte[16384];
            while ((entry = zip.getNextEntry()) != null) {
                String name = entry.getName();
                if (name == null || name.isEmpty()) {
                    continue;
                }
                File target = new File(destDir, name).getCanonicalFile();
                String targetPath = target.getPath();
                if (!targetPath.equals(rootPath)
                        && !targetPath.startsWith(rootPath + File.separator)) {
                    continue; // zip-slip attempt, skip
                }
                if (entry.isDirectory()) {
                    //noinspection ResultOfMethodCallIgnored
                    target.mkdirs();
                    continue;
                }
                File parent = target.getParentFile();
                if (parent != null && !parent.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    parent.mkdirs();
                }
                OutputStream out = new FileOutputStream(target);
                try {
                    int read;
                    while ((read = zip.read(buffer)) > 0) {
                        out.write(buffer, 0, read);
                    }
                    out.flush();
                } finally {
                    out.close();
                }
                count++;
            }
        } finally {
            try {
                zip.close();
            } catch (IOException ignored) {
                // nothing to do
            }
        }

        if (count == 0) {
            throw new IOException("Zip ke andar koi file nahi mili");
        }

        flattenSingleRoot(destDir);
        return count;
    }

    private static void flattenSingleRoot(File dir) {
        File[] children = dir.listFiles();
        if (children == null || children.length != 1 || !children[0].isDirectory()) {
            return;
        }
        File only = children[0];
        File[] inner = only.listFiles();
        if (inner == null || inner.length == 0) {
            return;
        }
        for (File item : inner) {
            File target = new File(dir, item.getName());
            if (!item.renameTo(target)) {
                return;
            }
        }
        //noinspection ResultOfMethodCallIgnored
        only.delete();
    }

    public static void deleteRecursive(File file) {
        if (file == null || !file.exists()) {
            return;
        }
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursive(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }
}
