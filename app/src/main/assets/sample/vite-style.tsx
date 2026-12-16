// Vite-style file: exactly the kind of code a Vite + React + TS project has.
// Everything here is handled by the on-device bundler:
//   react / react-dom/client  -> pre-bundled inside the APK (offline)
//   ./style.css               -> <link> injection module
//   ./data.json               -> export default {...}
//   ./logo.svg                -> URL string
//   import.meta.env.*         -> from .env (Vite style)
//   lucide-react              -> bundled icon set inside the APK (offline)

import { useMemo, useState } from "react";
import { Check, Play } from "lucide-react";
import { createRoot } from "react-dom/client";
import "./style.css";
import data from "./data.json";
import logo from "./logo.svg";
import { sum, helperLabel } from "@/lib/helper";

interface Stat {
  label: string;
  detail: string;
}

const stats: Stat[] = [
  { label: "npm import", detail: "react -> vendored" },
  { label: "react-dom/client", detail: "createRoot" },
  { label: "css import", detail: "./style.css" },
  { label: "json import", detail: "./data.json" },
  { label: "svg import", detail: "./logo.svg" },
  { label: "import.meta.env", detail: String(import.meta.env.MODE) },
  { label: helperLabel, detail: "sum = " + sum([1, 2, 3]).total },
];

function Demo() {
  const [clicks, setClicks] = useState(0);
  const title = useMemo(() => data.title + " (" + imports.length + " imports)", []);

  return (
    <div className="card" style={{ margin: 0, background: "#0e1728" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "8px" }}>
        <img src={logo} alt="logo" width="28" height="28" />
        <strong>{title}</strong>
      </div>
      {stats.map((stat) => (
        <div className="row" key={stat.label}>
          <span className="name">{stat.label}</span>
          <span className="badge ok">{stat.detail}</span>
        </div>
      ))}
      <p className="muted" style={{ marginTop: "10px", display: "flex", alignItems: "center", gap: "8px" }}>
        <button className="badge ok" onClick={() => setClicks(clicks + 1)}>
          clicked {clicks}
        </button>
        <span style={{ display: "inline-flex", gap: "4px", color: "#22d3ee" }} title="lucide-react icons">
          <Check size={18} /> <Play size={18} />
        </span>
      </p>
    </div>
  );
}

// no-op marker used by the smoke test to prove nothing was rewritten wrongly
const imports: string[] = ["react", "react-dom/client", "lucide-react", "css", "json", "svg"];

const mount = document.getElementById("vite-mount");
if (mount) {
  mount.innerHTML = "";
  createRoot(mount).render(<Demo />);
}

console.log("vite-style.tsx executed, imports:", imports.length);
