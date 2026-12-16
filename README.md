# Dev Server (Android APK)

Phone ke andar chalne wala **dev server**. `.zip` project import karo, `Start` dabao, aur
`http://127.0.0.1:8080` par tumhara project chalne lagega.

Everything runs on the phone: static server + **esbuild.wasm** bundler (TS/TSX/JSX → JS),
npm imports (esm.sh), CSS/JSON/SVG imports, `import.meta.env`, aur Vite-style aliases.

---

## Download / Install

**Direct APK (hamesha latest build):**

```
https://github.com/SAMAD-9331/Apk-build/releases/download/latest-apk/server.apk
```

1. Phone par link kholo → `server.apk` download (~6 MB).
2. "Install unknown apps" allow karo, install karo.
3. **Dev Server** app kholo — server khud start ho jata hai (sample project ke saath).

Har push par naya APK banta hai: **Actions** tab → latest run → artifact `server-apk`,
ya Release page se seedha download.

---

## Vite + React + TS project kaise chalaye

1. Project zip banao — **`node_modules` ki zarurat nahi hai**.
2. App me **Import project (.zip)** → zip select karo.
3. **Start** → **Preview** (ya `Open in browser`).
4. Same WiFi par laptop se: console me jo `http://192.168.x.x:8080` dikhe, wo kholo.

### Andar kya hota hai

| Aapka code | Dev Server kya karta hai |
|---|---|
| `import App from "./App"` | `App.tsx` / `App.ts` / `App.jsx` / `App/index.html` resolve karta hai |
| `import { useState } from "react"` | `https://esm.sh/react@18` (version `package.json` se) |
| `import { createRoot } from "react-dom/client"` | `https://esm.sh/react-dom@18/client` |
| JSX / TSX | esbuild.wasm → `react/jsx-runtime` → esm.sh |
| `import "./index.css"` | `<link>` inject karne wala chhota module |
| `import data from "./data.json"` | `export default {...}` module |
| `import logo from "./logo.svg"` | URL string export (png/jpg/gif/webp/avif/woff2...) |
| `import txt from "./x.txt?raw"` | file ka text as string |
| `import.meta.env.VITE_X` | `.env` / `.env.example` se, `MODE/DEV/PROD/BASE_URL` ke saath |
| `process.env.NODE_ENV` | `"development"` |
| `@/components/x` (tsconfig `paths`) | `/src/components/x` (vite.config alias bhi padhta hai) |
| unknown route (`/about`) | SPA fallback → `index.html` |
| `.ts/.tsx/.jsx/.js` | request par transpile (cache ke saath) |

Agar kuch fail ho (syntax error, missing file, esm.sh reachable nahi) to **page ke neeche laal
box** me exact file + reason dikhta hai, aur app ke Console me bhi. Silent white screen nahi.

---

## App ke buttons

- **Import project (.zip)** — project load (zip-slip safe, single top folder auto-flatten)
- **Start / Stop** — server on/off (launch par auto-start)
- **Preview** — in-app WebView, **Open in browser** — Chrome
- **Self test (bundler)** — esbuild se ek TSX snippet transform karke result dikhata hai.
  Engine kaam kar raha hai ya nahi, yahin pata chal jayega. Status line me `engine: ...` bhi dikhta hai.

### Debug endpoints

```
/__devserver/health            engine state + parsed config
/__devserver/config?reload=1   package.json/.env/tsconfig dobara parse karo
/__raw?p=/src/x.css            bina transform file bytes
```

---

## Limits (honest list)

- **Internet chahiye** jab npm packages use ho — wo esm.sh se aate hain. Pure local
  (`node_modules` wala) bundling abhi nahi hai; `node_modules` zip me daalne ki zarurat nahi.
- Ye **bundler hai, HMR nahi** — file badalne par page reload karna padega (zip dobara import).
- `?worker`, `?react` (SVGR), CSS modules (`.module.css`) abhi handle nahi hote.
- Server app band hone par ruk jata hai (foreground service nahi).
- Debug key se signed APK — personal use ke liye. Play Store ke liye apna keystore.
- TS type-checking nahi hoti (esbuild types strip karta hai, check nahi karta) — wahi Vite jaisa.

---

## Verification (ye APK test kiya gaya hai)

CI me 3 jobs chalte hain, teeno green hone par hi APK release hota hai:

1. **Bundler logic tests (node)** — `tools/bundler-test`: 42 checks. TS/TSX transform, esm.sh
   rewriting, css/json/svg/`?raw` modules, `import.meta.env`, `NODE_ENV`, alias, path helpers.
2. **Assemble debug APK** — JDK 17 + SDK 34 + Gradle 8.7, phir APK ke andar assets verify
   (`bundler.js`, `esbuild.wasm`, `typescript.js`, sample...).
3. **Emulator smoke test** — real Android 13 emulator par APK install karke:
   server up → `esbuild.wasm` ready → `main.ts` me types strip → `vite-style.tsx` me
   `esm.sh/react@18`, `react-dom/client`, `jsx-runtime`, css/json/svg modules, `@` alias,
   overlay injected, wasm 11.9 MB served, app crash nahi hui.

```
# local
cd tools/bundler-test && npm install && npm test
```

---

## Build

`.github/workflows/android.yml`:

1. JDK 17 + Android SDK 34 + Gradle 8.7
2. npm se engines fetch: `esbuild-wasm@0.24.2` (`esm/browser.min.js` + `esbuild.wasm`) aur
   `typescript@5.6.3` (fallback) — repo me commit nahi hote (`.gitignore`)
3. `gradle assembleDebug` → `dist/server.apk`
4. artifact + rolling release `latest-apk`

Local build:

```bash
npm pack esbuild-wasm@0.24.2 --pack-destination /tmp && mkdir -p /tmp/esb && tar -xzf /tmp/esbuild-wasm-0.24.2.tgz -C /tmp/esb
mkdir -p app/src/main/assets/devserver app/src/main/assets/ts
cp /tmp/esb/package/esm/browser.min.js app/src/main/assets/devserver/esbuild.js
cp /tmp/esb/package/esbuild.wasm     app/src/main/assets/devserver/esbuild.wasm
curl -fsSL https://registry.npmjs.org/typescript/-/typescript-5.6.3.tgz | tar -xz -O package/lib/typescript.js > app/src/main/assets/ts/typescript.js
gradle assembleDebug
```

---

## Structure

```
app/src/main/java/com/devserver/app/
├── MainActivity.java    UI: import/start/stop/preview, console, self test, auto-start
├── LocalServer.java     HTTP server: static, /__devserver/*, /__raw, overlay injection
├── Transpiler.java      hidden 1x1 WebView host + JS bridge (timeouts, cache)
├── ProjectConfig.java   package.json deps, .env vars, tsconfig/vite aliases -> JSON
├── ZipImporter.java     zip-slip safe extract + single-root flatten
└── PreviewActivity.java in-app browser
app/src/main/assets/
├── devserver/bundler.html|bundler.js   browser side: esbuild load + rewrite logic
├── ts/typescript.js                    fallback engine (build ke waqt aata hai)
└── sample/                             demo: main.ts, hello.tsx, vite-style.tsx, package.json
tools/
├── bundler-test/       node tests for app/src/main/assets/devserver/bundler.js
└── smoke/smoke.sh      emulator end-to-end test
```

Zero third-party Android dependencies — sirf Android framework (koi AndroidX nahi),
isliye build fast hai aur library resolution kabhi fail nahi hota.

---

## License

Code: MIT. `esbuild.wasm` (MIT) aur `typescript.js` (Apache-2.0) build ke waqt npm se aate hain,
APK me unke license files shamil hain.
