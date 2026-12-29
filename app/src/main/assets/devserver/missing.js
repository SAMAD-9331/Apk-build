// Placeholder for a package the project imports but the APK does not have
// (offline, and the zip has no node_modules entry for it).
//
// Why this file exists: the old behaviour was to import a module that threw on
// load, which turned the whole page into
//   "Uncaught SyntaxError: ... does not provide an export named 'Check'"
// and left a blank screen. Instead this module is a permissive Proxy:
//
//   import { Check } from "lucide-react"   ->  Check is a placeholder component
//   import { format } from "date-fns"      ->  format() returns undefined
//   import whatever from "some-lib"        ->  whatever is a harmless function
//
// Nothing throws, the app keeps rendering, and a dismissible bar explains how
// to get the real package (node_modules in the zip, or the CDN toggle).
import * as React from "/__devserver/vendor/react.js";

var spec = "?";
try {
  var url = String(import.meta.url || "");
  var match = url.match(/[?&]spec=([^&]*)/);
  if (match) {
    spec = decodeURIComponent(match[1]);
  }
} catch (ignored) {
  spec = "?";
}

/** PascalCase exports become components that draw a dashed placeholder box. */
function Placeholder(props) {
  var title = spec + " offline me nahi mila";
  return React.createElement("span", {
    "data-missing-package": spec,
    title: title,
    style: {
      display: "inline-block",
      minWidth: "1em",
      minHeight: "1em",
      border: "1px dashed currentColor",
      borderRadius: "3px",
      verticalAlign: "-0.15em",
      opacity: 0.5
    }
  });
}

var members = Object.create(null);
function member(name) {
  if (members[name]) {
    return members[name];
  }
  var value;
  if (/^[A-Z]/.test(name)) {
    value = Placeholder;
  } else if (name === "then" || name === "catch" || name === "finally") {
    value = undefined; // never look like a promise
  } else {
    value = function () {
      return undefined;
    };
  }
  members[name] = value;
  return value;
}

var stub = new Proxy(function () { return undefined; }, {
  get: function (target, prop) {
    if (prop === "__esModule") {
      return true;
    }
    if (prop === "default") {
      return stub;
    }
    if (prop === "toString" || prop === "valueOf") {
      return function () {
        return "[dev-server missing package: " + spec + "]";
      };
    }
    if (typeof prop === "symbol") {
      return undefined;
    }
    return member(String(prop));
  },
  apply: function () {
    return undefined;
  },
  construct: function () {
    return {};
  }
});

function warnOnce() {
  if (typeof globalThis === "undefined") {
    return;
  }
  var seen = globalThis.__devServerMissing = globalThis.__devServerMissing || {};
  if (seen[spec]) {
    return;
  }
  seen[spec] = true;
  try {
    console.warn("Dev Server: '" + spec + "' APK me nahi hai - placeholder use ho raha hai. "
      + "Zip me node_modules daalo ya app me CDN on karo.");
  } catch (ignored) {
    // console not available
  }
  if (typeof document === "undefined" || !document.body) {
    return;
  }
  try {
    var bar = document.createElement("div");
    bar.id = "__devserver_missing_pkg";
    bar.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:2147483646;"
      + "padding:10px 12px;background:rgba(120,53,15,.95);color:#fff;"
      + "font:12px ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;"
      + "border-top:2px solid #fbbf24";
    bar.textContent = "Package '" + spec + "' APK me nahi hai (offline). "
      + "Icon/components placeholder dikha rahe hain.\n"
      + "Fix: zip me node_modules daalo, ya app me \"Allow CDN (internet)\" on karo.\n"
      + "(tap to hide)";
    bar.addEventListener("click", function () {
      bar.remove();
    });
    document.body.appendChild(bar);
  } catch (ignored) {
    // no dom
  }
}

warnOnce();

export var missingPackage = spec;
export default stub;
