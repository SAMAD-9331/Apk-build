#!/usr/bin/env bash
# End to end smoke test: installs the APK on a booted emulator, lets the app
# auto-start its server, then drives the real HTTP endpoints and asserts that
# esbuild.wasm transpiled the sample project correctly.
set -uo pipefail

# keep a local copy so CI can publish it when something fails
exec > >(tee smoke.log) 2>&1

APK="${APK:-dist/server.apk}"
PKG=com.devserver.app
BASE=http://127.0.0.1:8080
fails=0
checks=0

pass() { checks=$((checks + 1)); echo "PASS  $1"; }
dbg() { echo "dbg $*"; }
fail() { checks=$((checks + 1)); fails=$((fails + 1)); echo "FAIL  $1"; }

# check a body we already fetched (avoids a second request racing a reload)
check_body() { # label body needle
  if printf '%s' "$2" | grep -qF -- "$3"; then
    pass "$1"
  else
    fail "$1 (missing: $3)"
  fi
}

dump_diagnostics() {
  echo
  echo "=============== DIAGNOSTICS ==============="
  echo "--- health ---"
  curl -s -m 5 "$BASE/__devserver/health" || true
  echo
  echo "--- process ---"
  adb shell pidof "$PKG" || true
  echo "--- logcat (app + chromium) ---"
  adb logcat -d -t 400 2>/dev/null | grep -iE "devserver|transpiler|bundler|chromium|esbuild|AndroidRuntime" | tail -120 || true
  echo "==========================================="
}

echo "== installing $APK =="
adb install -r -t "$APK" || { echo "install failed"; exit 1; }

echo "== clearing logcat and launching =="
adb logcat -c || true
adb shell am start -W -n "$PKG/.MainActivity" || true

echo "== forwarding tcp:8080 =="
adb forward tcp:8080 tcp:8080

wait_for() { # url needle tries label
  local url=$1 needle=$2 tries=${3:-75} label=${4:-value}
  local body=""
  for _ in $(seq 1 "$tries"); do
    body=$(curl -s -m 4 "$url" 2>/dev/null || true)
    if printf '%s' "$body" | grep -q -- "$needle"; then
      return 0
    fi
    sleep 2
  done
  return 1
}

echo "== waiting for the server =="
if ! wait_for "$BASE/__devserver/health" "engine" 60; then
  echo "server never came up"
  dump_diagnostics
  exit 1
fi
pass "server is up"

echo "== health =="
curl -s -m 10 "$BASE/__devserver/health"; echo

echo "== waiting for the transpiler engine (esbuild.wasm) =="
if wait_for "$BASE/__devserver/health" "esbuild" 90; then
  pass "esbuild.wasm engine ready"
else
  fail "esbuild.wasm engine did not become ready"
fi
curl -s -m 10 "$BASE/__devserver/health"; echo

# The emulator sometimes kills the app (low memory) or restarts the WebView
# engine mid run; every section calls this so a single restart cannot fail the
# whole suite with empty responses.
ensure_server() {
  local body
  body=$(curl -s -m 10 "$BASE/__devserver/health" 2>/dev/null || true)
  if printf '%s' "$body" | grep -q '"engine"'; then
    :
  else
    dbg "server down before a section - relaunching app"
    adb shell am start -W -n "$PKG/.MainActivity" >/dev/null 2>&1 || true
    sleep 5
  fi
  local tries=0
  while [ "$tries" -lt 60 ]; do
    body=$(curl -s -m 10 "$BASE/__devserver/health" 2>/dev/null || true)
    if printf '%s' "$body" | grep -q '"engine":"ready'; then
      return 0
    fi
    sleep 2
    tries=$((tries + 1))
  done
  dbg "engine not ready after relaunch: $body"
  return 1
}

check() { # label url needle
  local body
  body=$(curl -s -m 25 "$2" 2>/dev/null || true)
  if printf '%s' "$body" | grep -q -- "$3"; then
    pass "$1"
  else
    fail "$1 (missing: $3)"
    printf '%s\n' "$body" | head -15
  fi
}

check_absent() { # label url needle
  local body
  body=$(curl -s -m 25 "$2" 2>/dev/null || true)
  if printf '%s' "$body" | grep -q -- "$3"; then
    fail "$1 (unexpected: $3)"
    printf '%s\n' "$body" | head -15
  else
    pass "$1"
  fi
}

ensure_server || dbg "engine unavailable for this section"
echo "== project config from package.json =="
check "package.json deps read" "$BASE/__devserver/config" '"react"'
check "tsconfig paths alias read" "$BASE/__devserver/config" '"@","/src"'

ensure_server || dbg "engine unavailable for this section"
echo "== static + overlay =="
check "index.html served" "$BASE/" "<!doctype html"
check "error overlay injected" "$BASE/" "/__devserver/overlay.js"
overlay_body=$(curl -s -m 20 "$BASE/__devserver/overlay.js" 2>/dev/null || true)
check_body "overlay reports missing packages" "$overlay_body" "__devServerMissing"
check_body "overlay has the white screen watchdog" "$overlay_body" "watchdog"
check_body "overlay ignores ResizeObserver noise" "$overlay_body" "ResizeObserver loop"

ensure_server || dbg "engine unavailable for this section"
echo "== TypeScript =="
check "main.ts transpiled" "$BASE/main.ts" "console.log"
check_absent "types stripped from main.ts" "$BASE/main.ts" "interface BuildInfo"
check_absent "annotations stripped from main.ts" "$BASE/main.ts" "private items: BuildInfo"

ensure_server || dbg "engine unavailable for this section"
echo "== TSX / Vite-style imports =="
check "tsx -> vendored jsx runtime" "$BASE/hello.tsx" "/__devserver/vendor/jsx-runtime.js"
check "react -> vendored module (offline)" "$BASE/vite-style.tsx" "/__devserver/vendor/react.js"
check "react-dom/client -> vendored module" "$BASE/vite-style.tsx" "/__devserver/vendor/react-dom-client.js"
check "css import module" "$BASE/vite-style.tsx" "css.js?p=%2Fstyle.css"
check "json import module" "$BASE/vite-style.tsx" "json.js?p=%2Fdata.json"
check "svg import module" "$BASE/vite-style.tsx" "asset.js?p=%2Flogo.svg"
check "tsconfig alias @ resolved" "$BASE/vite-style.tsx" '"/src/lib/helper"'
check "import.meta.env inlined" "$BASE/vite-style.tsx" 'development'
check_absent "no bare react import left" "$BASE/vite-style.tsx" "from \"react\""

check "lucide icons -> vendored icon set" "$BASE/vite-style.tsx" "/__devserver/vendor/lucide-react.js"
missing_out=$(curl -s -m 20 "$BASE/missing-pkg.tsx" 2>/dev/null || true)
dbg "missing-pkg body: $(printf '%s' "$missing_out" | head -c 200 | tr '\n' ' ')"
check_body "missing package -> placeholder module" "$missing_out" "missing.js?spec=not-a-real-pkg"
check_body "missing named import is destructured" "$missing_out" "const { MagicIcon }"
if printf '%s' "$missing_out" | grep -qE 'import[[:space:]]*\{[^}]*\}[[:space:]]*from[^\n]*missing\.js'; then
  fail "named import left on the placeholder module"
else
  pass "no named import left on the placeholder module"
fi

ensure_server || dbg "engine unavailable for this section"
echo "== generated modules =="
check "css.js injects a link tag" "$BASE/__devserver/css.js?p=%2Fstyle.css" "createElement('link')"
check "json.js exports an object" "$BASE/__devserver/json.js?p=%2Fdata.json" "export default"
check "asset.js exports a url" "$BASE/__devserver/asset.js?p=%2Flogo.svg" "/__raw?p="
check "raw asset bytes" "$BASE/__raw?p=%2Flogo.svg" "<svg"
ts_len=$(curl -s -m 30 -I "$BASE/__devserver/typescript.js" | tr -d '\r' | awk 'tolower($1)=="content-length:"{print $2}')
if [ "${ts_len:-0}" -gt 1000000 ]; then
  pass "typescript fallback asset served ($ts_len bytes)"
else
  fail "typescript fallback asset missing (content-length: ${ts_len:-none})"
fi

ensure_server || dbg "engine unavailable for this section"
echo "== offline guarantees =="
for asset in /vite-style.tsx /hello.tsx /main.ts; do
  check_absent "no esm.sh in $asset" "$BASE$asset" "esm.sh"
done
vd_len=$(curl -s -m 30 -I "$BASE/__devserver/vendor/react-dom.js" | tr -d '\r' | awk 'tolower($1)=="content-length:"{print $2}')
if [ "${vd_len:-0}" -gt 100000 ]; then
  pass "vendored react-dom served ($vd_len bytes)"
else
  fail "vendored react-dom missing (content-length: ${vd_len:-none})"
fi
check "health shows transform mode" "$BASE/__devserver/health" '"mode":"transform"'

# the vendored files must use static ESM imports (a CommonJS require shim threw
# "Dynamic require of ... is not supported" in the browser)
vendor_client_len=$(curl -s -m 30 "$BASE/__devserver/vendor/react-dom-client.js" | wc -c)
vendor_dom_len=$(curl -s -m 90 "$BASE/__devserver/vendor/react-dom.js" | wc -c)
dbg "vendor sizes: client=$vendor_client_len dom=$vendor_dom_len"
if [ "$(curl -s -m 30 "$BASE/__devserver/vendor/react-dom-client.js" | grep -c "Dynamic require of")" -eq 0 ]; then
  pass "vendor react-dom-client has no dynamic require"
else
  fail "vendor react-dom-client has a dynamic require"
fi
if [ "$(curl -s -m 30 "$BASE/__devserver/vendor/react-dom-client.js" | grep -c "/__devserver/vendor/react-dom.js")" -gt 0 ]; then
  pass "vendor react-dom-client imports react-dom statically"
else
  fail "vendor react-dom-client does not import react-dom statically"
fi
if [ "$(curl -s -m 90 "$BASE/__devserver/vendor/react-dom.js" | grep -c "/__devserver/vendor/react.js")" -gt 0 ]; then
  pass "vendor react-dom imports react statically"
else
  fail "vendor react-dom does not import react statically ($vendor_dom_len bytes)"
fi

lucide_len=$(curl -s -m 60 -I "$BASE/__devserver/vendor/lucide-react.js" | tr -d '\r' | awk 'tolower($1)=="content-length:"{print $2}')
if [ "${lucide_len:-0}" -gt 500000 ]; then
  pass "vendored lucide-react served ($lucide_len bytes)"
else
  fail "vendored lucide-react missing (content-length: ${lucide_len:-none})"
fi
if [ "$(curl -s -m 20 "$BASE/__devserver/missing.js?spec=whatever" | grep -c "Proxy")" -gt 0 ]; then
  pass "missing module is a permissive proxy stub"
else
  fail "missing module is not a proxy stub"
fi

echo "== wasm size =="
wasm=$(curl -s -m 60 -o /dev/null -w '%{size_download}' "$BASE/__devserver/esbuild.wasm" 2>/dev/null || echo 0)
if [ "${wasm:-0}" -gt 1000000 ]; then
  pass "esbuild.wasm served ($wasm bytes)"
else
  fail "esbuild.wasm too small ($wasm bytes)"
fi

echo "== offline bundle mode (node_modules from the project) =="
sample_result=$(curl -s -m 90 "$BASE/__devserver/sample?name=sample-bundle" 2>/dev/null || true)
dbg "sample endpoint: $sample_result"
health_body=""
for attempt in 1 2 3 4 5; do
  health_body=$(curl -s -m 10 "$BASE/__devserver/health" 2>/dev/null || true)
  case "$health_body" in
    *'"mode":"bundle"'*) break ;;
  esac
  dbg "health retry $attempt: $health_body"
  sleep 2
done
dbg "health: $health_body"
index_code=$(curl -s -o /tmp/smoke-index.out -w '%{http_code}' -m 40 "$BASE/" 2>/dev/null || echo curl-failed)
dbg "index status=$index_code size=$(wc -c < /tmp/smoke-index.out 2>/dev/null || echo 0)"
bundle_code=$(curl -s -o /tmp/smoke-bundle.out -w '%{http_code}' -m 180 "$BASE/__devserver/bundle.js" 2>/dev/null || echo curl-failed)
dbg "bundle status=$bundle_code size=$(wc -c < /tmp/smoke-bundle.out 2>/dev/null || echo 0)"
dbg "app log: $(adb logcat -d -t 300 2>/dev/null | grep -iE "devserver|request error|bundle|transpiler" | tail -8 | tr '\n' ' ')"
check_body "health shows bundle mode" "$health_body" '"mode":"bundle"'
check_body "health detected the entry" "$health_body" '/src/main.tsx'
check "index.html rewritten to the bundle" "$BASE/" "/__devserver/bundle.js"

bundle_body=$(curl -s -m 180 "$BASE/__devserver/bundle.js" 2>/dev/null || true)
bundle_size=${#bundle_body}
if [ "$bundle_size" -gt 500 ]; then
  pass "bundle.js produced ($bundle_size bytes)"
else
  fail "bundle.js too small ($bundle_size bytes)"
  dbg "bundle body: $(printf '%s' "$bundle_body" | head -c 600 | tr '\n' ' ')"
fi
if printf '%s' "$bundle_body" | grep -q "MARKER_FROM_NODE_MODULES"; then
  pass "node_modules code is inside the bundle"
else
  fail "node_modules code missing from the bundle"
fi
if printf '%s' "$bundle_body" | grep -q "/__devserver/vendor/react-dom-client.js"; then
  pass "react-dom served from the app (offline)"
else
  fail "react-dom not taken from the app vendor bundle"
fi
if printf '%s' "$bundle_body" | grep -q "esm.sh"; then
  fail "offline bundle points at esm.sh"
else
  pass "offline bundle has no CDN url"
fi
css_body=$(curl -s -m 60 "$BASE/__devserver/bundle.css" 2>/dev/null || true)
if printf '%s' "$css_body" | grep -q "\.app"; then
  pass "css extracted to bundle.css"
else
  fail "bundle.css missing the project styles"
fi

echo "== 3d-viewer app =="
if [ -f dist/viewer.apk ]; then
  if adb install -r -t dist/viewer.apk >/dev/null 2>&1; then
    pass "viewer apk installed"
  else
    fail "viewer apk install failed"
  fi
  adb shell am force-stop com.viewer.app >/dev/null 2>&1 || true
  adb logcat -c >/dev/null 2>&1 || true
  adb shell am start -W -n com.viewer.app/.ViewerActivity >/dev/null 2>&1 || true
  if adb shell pidof com.viewer.app >/dev/null 2>&1; then
    pass "viewer app is running"
  else
    fail "viewer app is not running"
  fi
  viewer_log=""
  for attempt in 1 2 3 4 5 6 7 8 9 10 11 12; do
    sleep 4
    viewer_log=$(adb logcat -d -t 1500 2>/dev/null | grep -i "3d-viewer" | tail -6 | tr '\n' ' ')
    case "$viewer_log" in
      *ready*) break ;;
    esac
    dbg "viewer attempt $attempt: $viewer_log"
  done
  dbg "viewer log: $viewer_log"
  if printf '%s' "$viewer_log" | grep -q "ready"; then
    pass "viewer WebGL page reported ready"
  else
    fail "viewer page did not report ready"
  fi
  if printf '%s' "$viewer_log" | grep -q "demo model"; then
    pass "viewer rendered the demo model"
  else
    fail "viewer did not render the demo model"
  fi
  if adb logcat -d -t 800 2>/dev/null | grep -q "FATAL EXCEPTION"; then
    fail "viewer app crashed"
  else
    pass "viewer did not crash"
  fi
else
  fail "dist/viewer.apk missing"
fi

echo "== app still alive =="
if adb shell pidof "$PKG" > /dev/null 2>&1; then
  pass "app process alive (no crash)"
else
  fail "app process is gone (crash?)"
fi

echo "== transformed output of /vite-style.tsx (first 45 lines) =="
curl -s -m 25 "$BASE/vite-style.tsx" | head -45 || true
echo "== transformed output of /main.ts (first 20 lines) =="
curl -s -m 25 "$BASE/main.ts" | head -20 || true

echo
if [ "$fails" -ne 0 ]; then
  echo "$fails of $checks checks FAILED"
  dump_diagnostics
  exit 1
fi
echo "all $checks checks passed"
