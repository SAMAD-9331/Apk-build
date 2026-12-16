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
fail() { checks=$((checks + 1)); fails=$((fails + 1)); echo "FAIL  $1"; }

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

echo "== project config from package.json =="
check "package.json deps read" "$BASE/__devserver/config" '"react"'
check "tsconfig paths alias read" "$BASE/__devserver/config" '"@","/src"'

echo "== static + overlay =="
check "index.html served" "$BASE/" "<!doctype html"
check "error overlay injected" "$BASE/" "__devServerError"

echo "== TypeScript =="
check "main.ts transpiled" "$BASE/main.ts" "console.log"
check_absent "types stripped from main.ts" "$BASE/main.ts" "interface BuildInfo"
check_absent "annotations stripped from main.ts" "$BASE/main.ts" "private items: BuildInfo"

echo "== TSX / Vite-style imports =="
check "tsx -> esm.sh jsx runtime" "$BASE/hello.tsx" "esm.sh/react"
check "react import -> esm.sh (versioned)" "$BASE/vite-style.tsx" "esm.sh/react@18"
check "react-dom/client -> esm.sh" "$BASE/vite-style.tsx" "esm.sh/react-dom@18/client"
check "css import module" "$BASE/vite-style.tsx" "css.js?p=%2Fstyle.css"
check "json import module" "$BASE/vite-style.tsx" "json.js?p=%2Fdata.json"
check "svg import module" "$BASE/vite-style.tsx" "asset.js?p=%2Flogo.svg"
check "tsconfig alias @ resolved" "$BASE/vite-style.tsx" '"/src/lib/helper"'
check "import.meta.env inlined" "$BASE/vite-style.tsx" 'development'
check_absent "no bare react import left" "$BASE/vite-style.tsx" "from \"react\""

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

echo "== wasm size =="
wasm=$(curl -s -m 60 -o /dev/null -w '%{size_download}' "$BASE/__devserver/esbuild.wasm" 2>/dev/null || echo 0)
if [ "${wasm:-0}" -gt 1000000 ]; then
  pass "esbuild.wasm served ($wasm bytes)"
else
  fail "esbuild.wasm too small ($wasm bytes)"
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
