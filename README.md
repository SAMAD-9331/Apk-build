# 3d-viewer (Android APK) — simple offline 3D model viewer

Phone me GLB / GLTF / OBJ / STL model kholo, ghumao, zoom karo — **koi internet nahi**.

**Download:** `https://github.com/SAMAD-9331/Apk-build/releases/download/latest-apk/viewer.apk`

- `Open model` → system file picker → `.glb` / `.gltf` / `.obj` / `.stl`
- drag = ghumao · pinch = zoom · 2 finger = move
- buttons: `Reset`, `Wire` (wireframe), `Grid` (grid + shadow on/off)
- HUD me file ka naam, size aur triangle count
- GLB sabse best (self-contained). GLTF me agar alag `.bin`/texture files hain to wo load nahi hongi.
- Draco compressed models support nahi (export karte waqt Draco off rakho)
- Shuru me ek demo torus knot dikhta hai, taaki app khali na lage

Ye APK repo ke **dusre module** se banti hai:

```
viewer/                                  # android module (com.viewer.app, label "3d-viewer")
├── src/main/java/com/viewer/app/ViewerActivity.java
└── src/main/assets/viewer/
    ├── index.html                       # full screen UI
    └── viewer.js                        # built: three.js + loaders + app (offline, ~586 kB)
tools/viewer/
├── src/app.js                           # source (three + OrbitControls + GLTF/OBJ/STL loaders)
├── build-viewer.mjs                     # esbuild -> assets/viewer/viewer.js
└── test.mjs                             # bundle sanity checks
```

```bash
cd tools/viewer && npm install && npm run build && npm test
gradle :viewer:assembleDebug      # viewer/build/outputs/apk/debug/viewer-debug.apk
```

---

# Dev Server (Android APK) — offline

Phone ke andar chalne wala **dev server**, **bina internet ke**. `.zip` project import karo,
`Start` dabao, aur `http://127.0.0.1:8080` par project chalne lagega.

TS/TSX/JSX → JS, npm packages, CSS/JSON/SVG imports — sab phone par, koi server/CDN nahi chahiye.

---

## Download / Install

**Direct APK (hamesha latest build):**

```
https://github.com/SAMAD-9331/Apk-build/releases/download/latest-apk/server.apk
```

1. Phone par link kholo → `server.apk` download (~6 MB).
2. "Install unknown apps" allow karo → install karo.
3. **Dev Server** app kholo — server khud start ho jata hai (sample project ke saath).

Har push par naya APK banta hai: **Actions** tab → latest run → artifact `server-apk`.

---

## Offline kaise kaam karta hai

| Aapka project | Kya hota hai |
|---|---|
| zip me **`node_modules`** hai | poora project **ek bundle** ban jata hai (esbuild.wasm) — koi bhi package, CSS extract, zero internet |
| `node_modules` nahi hai | `react`, `react-dom`, `react-dom/client`, `react/jsx-runtime` aur **`lucide-react` icons** APK ke andar pre-bundled hain — normal Vite React app chalti hai |
| koi package dono me nahi | **page crash nahi hota**: us package ki jagah placeholder module aata hai (icons ki jagah dashed box, functions `undefined`), neeche ek dismissible bar batati hai ki zip me `node_modules` daalo ya CDN on karo |

**esm.sh / internet sirf tab** jab app me `Allow CDN (internet) for missing packages` tick karo.
Default **off** hai aur preference save rehti hai.

### Vite + React + TS chalane ke steps

1. Project zip banao.
   - Sirf React/ReactDOM use ho raha hai → **`node_modules` ki zarurat nahi** (app me bundled hai).
   - Koi doosra package (`lucide-react`, `framer-motion`, `zod`, ...) → zip me `node_modules` **daal do**
     (zip bada hoga par phir bilkul offline chalega).
2. App me **Import project (.zip)** → `Start` → `Preview`.
3. Same WiFi par laptop se: console me jo `http://192.168.x.x:8080` dikhe, wo kholo.

### Code ke andar kya handle hota hai

| Aapka code | Dev Server |
|---|---|
| `import App from "./App"` | `App.tsx` / `.ts` / `.jsx` / `App/index.html` resolve |
| `import { useState } from "react"` | node_modules se, warna APK ka bundled react |
| `import { X } from "some-lib"` | `node_modules/some-lib` (package.json `exports`/`module`/`main`/`browser`) |
| `import { Check } from "lucide-react"` | APK ka bundled icon set (7562 exports, ~1.2 MB) — poora icon library offline |
| JSX / TSX | esbuild.wasm → `react/jsx-runtime` |
| `import "./index.css"` | transform mode: `<link>` inject · bundle mode: CSS extract |
| `import data from "./data.json"` | `export default {...}` |
| `import logo from "./logo.svg"` | URL string / data URL (png, jpg, webp, woff2, ...) |
| `import txt from "./x.txt?raw"` | text as string |
| `import.meta.env.VITE_X` | `.env` / `.env.example` se (`MODE/DEV/PROD/BASE_URL` bhi) |
| `process.env.NODE_ENV` | `"development"` |
| `@/components/x` (tsconfig `paths`, vite alias) | `/src/components/x` |
| unknown route | SPA fallback → `index.html` |

Fail hone par **page ke neeche laal box** me file + line + reason dikhta hai (tap karke band karo).
Aur agar page **bilkul khali (white screen)** reh jaye, to 3.5s baad app khud report dikhata hai:
kaun sa module 404 hai, kaun se package APK me nahi hain, aur console ke aakhri errors.
Benign browser noise (`ResizeObserver loop`, `Script error`, aborted requests) ignore hota hai.

---

## App ke buttons

- **Import project (.zip)** — zip-slip safe extract, single top folder auto-flatten
- **Start / Stop** — server on/off (launch par auto-start)
- **Preview / Open in browser** — in-app preview **full screen** hota hai (koi title bar nahi),
  corner me 3 chhote chips: `↻` reload, `⛶` full screen on/off, `✕` close
- Error overlay benign browser noise (`ResizeObserver loop`, `Script error`) ignore karta hai;
  asli error par page ke neeche laal bar aati hai — tap karke band karo
- **Load offline bundle sample** — `node_modules` wala demo project (bundle mode dekho)
- **Self test (bundler)** — esbuild se ek TSX snippet transform karke result dikhata hai
- Status line: `mode: bundle|transform`, `cdn: on|off`, `engine: ready: esbuild 0.24.2`

### Debug endpoints

```
/__devserver/health             engine, mode, entry, parsed config
/__devserver/config?reload=1    package.json/.env/tsconfig dobara parse
/__devserver/sample?name=sample-bundle   demo project load
/__devserver/bundle.js|bundle.css        bundle mode output
/__devserver/vendor/react.js    APK ke andar ke pre-bundled modules
/__raw?p=/src/x.css             bina transform file bytes
```

---

## Limits (honest list)

- Bundled React **18.3.1** hai. React 19 chahiye to zip me `node_modules` daalo (bundle mode).
- **HMR nahi** — code badla to zip dobara import karo (bundle 5s me rebuild hota hai).
- `?worker`, `?react` (SVGR), `.module.css` abhi handle nahi.
- Big binaries (>.5 MB images) data URL nahi bante, `/__raw` URL milta hai.
- Server app band hone par ruk jata hai (foreground service nahi).
- Debug key se signed — personal use; Play Store ke liye apna keystore.

---

## Verification (ye APK test kiya gaya hai)

CI ke 3 jobs green hone par hi APK release hota hai:

1. **node tests** (`tools/bundler-test`) — 92 checks:
   transform mode (offline + CDN), real `node_modules` bundle mode, exports-map packages,
   css extraction, svg data url, helpful offline errors, path helpers.
2. **APK build** — JDK 17 + SDK 34 + Gradle 8.7, phir APK ke andar assets verify
   (`esbuild.wasm`, vendor bundles, samples, engines).
3. **vendor runtime test** (`tools/vendor/runtime-test.mjs`) — 23 checks: shipped React files
   are copied, their vendor URLs rewritten and a component is **really rendered in jsdom**
   (createRoot + jsx-runtime + `useState` click), a real `lucide-react` icon becomes an `<svg>`,
   and a missing package renders a placeholder instead of blanking the page.
4. **Emulator smoke test** (Android 13, real APK) — 41 checks:
   server up, esbuild.wasm ready, types stripped, vendored react served, **zero `esm.sh`**,
   `sample-bundle` load → `/__devserver/bundle.js` me node_modules code + vendor react-dom +
   extracted CSS, overlay, no crash, aur vendor files me koi `Dynamic require` nahi.

```bash
cd tools/bundler-test && npm install && npm test          # 92 checks
cd tools/vendor && npm install && npm run build && npm test  # vendor modules + 23 render checks
```

---

## Build

`.github/workflows/android.yml`:

1. JDK 17 + Android SDK 34 + Gradle 8.7
2. npm se engines fetch: `esbuild-wasm@0.24.2` (`esm/browser.min.js` + `esbuild.wasm`),
   `typescript@5.6.3` fallback — repo me commit nahi hote (`.gitignore`)
3. `gradle assembleDebug` → `dist/server.apk`
4. artifact + rolling release `latest-apk`

Vendor modules (`app/src/main/assets/devserver/vendor/*`) committed hain — `tools/vendor/build-vendor.mjs`
se dobara generate hote hain (CI check karta hai ki commit kiya hua output stale na ho).

---

## Structure

```
app/src/main/java/com/devserver/app/
├── MainActivity.java      UI: import/start/preview/samples/self test, auto-start, CDN toggle
├── LocalServer.java       HTTP server: static, /__devserver/*, /__raw (exact), bundle, overlay
├── Transpiler.java        hidden 1x1 WebView host + JS bridge (transform + bundle, timeouts)
├── ProjectConfig.java     deps, .env, aliases, entry detection, node_modules/cdn flags
├── AssetLoader.java       sample projects from assets -> project folder
├── ZipImporter.java       zip-slip safe extract + single-root flatten
└── PreviewActivity.java   in-app browser
app/src/main/assets/
├── devserver/bundler.html|bundler.js   browser side: esbuild load, resolve, rewrite, bundle
├── devserver/vendor/*.js               pre-bundled react/react-dom (offline)
├── ts/typescript.js                    fallback engine (build ke waqt aata hai)
├── sample/                             transform-mode demo (main.ts, hello.tsx, vite-style.tsx)
└── sample-bundle/                      bundle-mode demo (node_modules/tiny-lib ke saath)
tools/
├── bundler-test/       node tests (transform + bundle)
├── vendor/             vendor bundle builder (react, react-dom, jsx runtimes)
└── smoke/smoke.sh      emulator end-to-end test
```

Zero third-party Android dependencies — sirf Android framework (koi AndroidX nahi).

---

## License

Code: MIT. `esbuild.wasm` (MIT), `typescript.js` (Apache-2.0), `react`/`react-dom` (MIT) —
licenses APK me shamil hain, sab build ke waqt ya repo ke through aate hain.
