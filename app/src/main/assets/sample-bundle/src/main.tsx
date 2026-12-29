import { createRoot } from "react-dom/client";
import { bundleMarker, bundleAdd } from "tiny-lib";
import { App } from "./App";
import "./styles.css";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<App title={bundleMarker + " " + bundleAdd(20, 22)} />);
}
console.log("offline-bundle-fixture booted:", bundleMarker, bundleAdd(20, 22));
