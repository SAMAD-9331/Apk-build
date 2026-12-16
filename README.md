# Dev Server (Android APK)

Ek chhota **on-device development server** — phone ke andar hi ek `.zip` project ko serve karta hai
aur `.ts` / `.tsx` / `.jsx` files ko request par JavaScript me convert karta hai.

APK GitHub Actions par automatically build hota hai (yahan Android SDK / JDK nahi chahiye).

---

## Download / Install

**Direct APK link (always latest build):**

```
https://github.com/SAMAD-9331/Apk-build/releases/download/latest-apk/server.apk
```

Steps:
1. Phone par link kholo → `server.apk` download karo.
2. "Install unknown apps" / "Is source se install" allow karo.
3. APK install karke **Dev Server** app kholo.

Har push par naya APK banta hai — **Actions** tab → latest run → artifact `server-apk`
(ya Release page se seedha download).

---

## App kaise use kare

1. **Import project (.zip)** — apna project zip select karo. Zip root me `index.html`
   hona chahiye (agar zip ke andar ek hi top folder hai to app khud usko flatten kar deta hai).
2. **Start** — server `http://127.0.0.1:8080` par chalu ho jata hai (port badal sakte ho).
3. **Preview** — app ke andar hi khul jayega, ya **Open in browser** se Chrome me.
4. Same WiFi par doosre device se: console me jo `http://192.168.x.x:8080` link dikhe, wo kholo.

Pehli baar app khulte hi ek **sample project** load hota hai jo dikhata hai ki
`.ts` aur `.tsx` dono chal rahe hain.

---

## Kya support karta hai

| Feature | Detail |
|---|---|
| Static files | `html`, `css`, `js`, `json`, images, fonts, `wasm`, media |
| TypeScript | `.ts` → JS (types strip) on the fly |
| TSX / JSX | `.tsx` / `.jsx` → `React.createElement(...)` |
| Import resolve | `./foo` → `foo.ts`, `foo.tsx`, `foo.js`, `foo.jsx`, `foo/index.html` |
| SPA routing | unknown path → `index.html` fallback |
| Headers | `Access-Control-Allow-Origin: *`, `Cache-Control: no-store` |
| LAN | `0.0.0.0` par bind — same WiFi se access |
| Logs | har request app ke console me |

### Limits (honest list)

- Ye **bundler nahi hai**. `import React from "react"` jaise bare imports resolve nahi honge —
  ES modules + relative paths ya import map use karo.
- JSX ke liye `React.createElement` global chahiye (sample me `react-lite.js` hai).
- Server app band/`Stop` karne par ruk jata hai (background service nahi hai).
- Debug key se signed APK hai — personal use ke liye; Play Store ke liye apna keystore chahiye.
- TS/TSX transpile phone ke **Android System WebView** me chalta hai, to usko updated rakho.
  Agar WebView bahut purana ho to app file ko jaisa hai waisa hi serve kar deta hai (server band nahi hota).

---

## Build (GitHub Actions)

`.github/workflows/android.yml`:

1. JDK 17 + Android SDK 34 + Gradle 8.7
2. `typescript.js` npm se download hoke `app/src/main/assets/ts/` me daala jata hai
   (repo me commit nahi hota — `.gitignore` me hai)
3. `gradle assembleDebug` → `dist/server.apk`
4. Artifact + rolling **Release** (`latest-apk` tag) me upload

Local build chahiye to:

```bash
# JDK 17 + Android SDK 34 hona chahiye
curl -fsSL https://registry.npmjs.org/typescript/-/typescript-5.6.3.tgz | tar -xz -O package/lib/typescript.js > app/src/main/assets/ts/typescript.js
gradle assembleDebug
# output: app/build/outputs/apk/debug/app-debug.apk
```

---

## Structure

```
app/src/main/java/com/devserver/app/
├── MainActivity.java      # UI: import zip, start/stop, preview, console
├── LocalServer.java       # socket based HTTP server + MIME + SPA fallback
├── Transpiler.java        # TypeScript compiler inside a hidden 1x1 WebView
├── ZipImporter.java       # zip-slip safe extraction + single-root flatten
└── PreviewActivity.java   # in-app browser
app/src/main/assets/
├── sample/                # demo project (html + ts + tsx)
└── ts/transpiler.html     # JS side of the transpiler
```

Zero third-party dependencies — sirf Android framework. Isliye build fast aur reliable hai.

---

## License

Code: MIT. `typescript.js` build ke waqt download hota hai aur Apache-2.0 (Microsoft) ke under hai.
