// Tiny React-compatible createElement, so that .tsx can run without any bundler.
// (JSX becomes React.createElement(...) after the TypeScript transform.)
(function () {
  function flatten(value, out) {
    if (value === null || value === undefined || value === false || value === true) return out;
    if (Array.isArray(value)) {
      value.forEach(function (item) { flatten(item, out); });
      return out;
    }
    out.push(value);
    return out;
  }

  function createElement(type, props) {
    var children = flatten(Array.prototype.slice.call(arguments, 2), []).map(function (c) {
      return typeof c === "object" ? c : document.createTextNode(String(c));
    });

    if (typeof type === "function") {
      var merged = Object.assign({}, props || {}, { children: children });
      return type(merged);
    }

    var el = document.createElement(type);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var val = props[key];
        if (key === "children" || val === null || val === undefined) return;
        if (key === "className") el.className = val;
        else if (key === "style" && typeof val === "object") Object.assign(el.style, val);
        else if (/^on[A-Z]/.test(key) && typeof val === "function") {
          el.addEventListener(key.slice(2).toLowerCase(), val);
        } else el.setAttribute(key, String(val));
      });
    }
    children.forEach(function (c) { el.appendChild(c); });
    return el;
  }

  window.React = { createElement: createElement };
})();
