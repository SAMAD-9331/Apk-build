// 3d-viewer — the whole app logic. Bundled by tools/viewer/build-viewer.mjs
// into viewer/src/main/assets/viewer/viewer.js (three.js included, offline).
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";

var stage = document.getElementById("stage");
var nameLabel = document.getElementById("name");
var statsLabel = document.getElementById("stats");
var toastEl = document.getElementById("toast");
var busyEl = document.getElementById("busy");
var fileInput = document.getElementById("file");

var renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
} catch (error) {
  showToast("WebGL is device par available nahi hai", true);
  throw error;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
stage.appendChild(renderer.domElement);

var scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b1220);

var camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.01, 5000);
camera.position.set(3.2, 2.4, 4.2);

var controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.rotateSpeed = 0.9;
controls.panSpeed = 0.8;
controls.minDistance = 0.05;
controls.maxDistance = 2000;
controls.autoRotateSpeed = 1.6;

scene.add(new THREE.HemisphereLight(0xa9c9ff, 0x0b1220, 0.75));

var key = new THREE.DirectionalLight(0xffffff, 2.2);
key.position.set(4, 7, 5);
key.castShadow = true;
key.shadow.mapSize.set(1024, 1024);
key.shadow.bias = -0.0005;
scene.add(key);

var fill = new THREE.DirectionalLight(0x8fb6ff, 0.55);
fill.position.set(-5, 3, -4);
scene.add(fill);

var grid = new THREE.GridHelper(40, 40, 0x1e4b73, 0x14293d);
grid.material.transparent = true;
grid.material.opacity = 0.65;
scene.add(grid);

var ground = new THREE.Mesh(
  new THREE.PlaneGeometry(400, 400),
  new THREE.ShadowMaterial({ opacity: 0.28 })
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

var model = null;
var wireframe = false;
var toastTimer = null;

function showToast(message, isError) {
  toastEl.textContent = message;
  toastEl.className = "show" + (isError ? " error" : "");
  if (toastTimer) {
    clearTimeout(toastTimer);
  }
  toastTimer = setTimeout(function () {
    toastEl.className = "";
  }, isError ? 6000 : 2600);
}

function busy(on) {
  busyEl.className = on ? "show" : "";
}

function disposeModel() {
  if (!model) {
    return;
  }
  scene.remove(model);
  model.traverse(function (child) {
    if (child.geometry) {
      child.geometry.dispose();
    }
    if (child.material) {
      var materials = Array.isArray(child.material) ? child.material : [child.material];
      materials.forEach(function (material) {
        Object.keys(material).forEach(function (key) {
          var value = material[key];
          if (value && value.isTexture) {
            value.dispose();
          }
        });
        material.dispose();
      });
    }
  });
  model = null;
}

function countTriangles(object) {
  var total = 0;
  object.traverse(function (child) {
    if (child.isMesh && child.geometry) {
      var geometry = child.geometry;
      if (geometry.index) {
        total += geometry.index.count / 3;
      } else if (geometry.attributes.position) {
        total += geometry.attributes.position.count / 3;
      }
    }
  });
  return Math.round(total);
}

/** Center the object, drop it on the grid and frame the camera around it. */
function fit(object) {
  var box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) {
    throw new Error("Model me koi geometry nahi mili");
  }
  var size = new THREE.Vector3();
  var center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  object.position.x -= center.x;
  object.position.z -= center.z;
  object.position.y -= box.min.y;

  var radius = Math.max(size.length() / 2, 0.05);
  var fov = (camera.fov * Math.PI) / 180;
  var distance = (radius / Math.sin(fov / 2)) * 1.45;

  var targetY = size.y / 2;
  controls.target.set(0, targetY, 0);
  camera.position.set(distance * 0.62, targetY + distance * 0.42, distance * 0.78);
  camera.near = Math.max(distance / 2000, 0.001);
  camera.far = distance * 40;
  camera.updateProjectionMatrix();
  controls.minDistance = radius * 0.15;
  controls.maxDistance = radius * 25;
  controls.update();

  var shadowSize = radius * 1.6;
  key.position.set(shadowSize * 2, shadowSize * 3.4, shadowSize * 2.4);
  key.shadow.camera.left = -shadowSize * 2;
  key.shadow.camera.right = shadowSize * 2;
  key.shadow.camera.top = shadowSize * 2;
  key.shadow.camera.bottom = -shadowSize * 2;
  key.shadow.camera.near = 0.1;
  key.shadow.camera.far = shadowSize * 12;
  key.shadow.camera.updateProjectionMatrix();

  grid.position.y = 0;
  ground.position.y = -radius * 0.002;

  object.traverse(function (child) {
    if (child.isMesh) {
      child.castShadow = true;
      child.receiveShadow = true;
      if (child.material && child.material.isMeshStandardMaterial) {
        child.material.envMapIntensity = 0.8;
      }
    }
  });
}

function setModel(object, label, note) {
  disposeModel();
  model = object;
  scene.add(model);
  fit(model);
  applyWireframe();
  nameLabel.textContent = label;
  var triangles = countTriangles(model);
  statsLabel.textContent = triangles.toLocaleString() + " triangle" + (note ? " · " + note : "");
  window.__viewerTriangles = triangles;
}

function applyWireframe() {
  if (!model) {
    return;
  }
  model.traverse(function (child) {
    if (!child.isMesh || !child.material) {
      return;
    }
    var materials = Array.isArray(child.material) ? child.material : [child.material];
    materials.forEach(function (material) {
      material.wireframe = wireframe;
      material.needsUpdate = true;
    });
  });
}

function demoTorus() {
  var geometry = new THREE.TorusKnotGeometry(1, 0.33, 256, 40);
  var material = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    metalness: 0.45,
    roughness: 0.22
  });
  var mesh = new THREE.Mesh(geometry, material);
  setModel(mesh, "demo · torus knot", "Open model se apna file chuno");
}

function extensionOf(name) {
  var dot = String(name).lastIndexOf(".");
  return dot < 0 ? "" : String(name).slice(dot + 1).toLowerCase();
}

function friendlyError(error, ext) {
  var text = String((error && error.message) || error || "unknown error");
  if (/draco|KHR_draco/i.test(text)) {
    return "Ye model Draco compressed hai (loader support nahi karta). Export karte waqt \"Draco compression\" off rakho.";
  }
  if (/Unexpected token|JSON/i.test(text) && ext === "gltf") {
    return "GLTF parse nahi hua. Self-contained .glb use karo (alag .bin/texture files is app me nahi aati).";
  }
  if (/THREE.WebGLRenderer|WebGL/i.test(text)) {
    return "WebGL error: " + text;
  }
  return "Load fail (" + ext + "): " + text;
}

function readAsText(buffer) {
  return new TextDecoder("utf-8").decode(new Uint8Array(buffer));
}

async function loadFile(file) {
  var ext = extensionOf(file.name);
  var label = file.name + " · " + (file.size / 1024 / 1024).toFixed(2) + " MB";
  busy(true);
  try {
    var buffer = await file.arrayBuffer();
    if (!buffer || buffer.byteLength === 0) {
      throw new Error("File khali hai");
    }

    if (ext === "glb" || ext === "gltf") {
      var loader = new GLTFLoader();
      var data = ext === "glb" ? buffer : readAsText(buffer);
      await new Promise(function (resolve, reject) {
        loader.parse(data, "", function (gltf) {
          var note = gltf.animations && gltf.animations.length
            ? gltf.animations.length + " animation (static)"
            : "";
          setModel(gltf.scene, label, note);
          resolve();
        }, reject);
      });
    } else if (ext === "obj") {
      var obj = new OBJLoader().parse(readAsText(buffer));
      if (!obj.children.length) {
        throw new Error("OBJ me koi mesh nahi mila");
      }
      obj.traverse(function (child) {
        if (child.isMesh) {
          child.material = new THREE.MeshStandardMaterial({
            color: 0xcbd5e1,
            metalness: 0.15,
            roughness: 0.6
          });
        }
      });
      setModel(obj, label);
    } else if (ext === "stl") {
      var geometry = new STLLoader().parse(buffer);
      geometry.computeVertexNormals();
      var mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
        color: 0xf1f5f9,
        metalness: 0.1,
        roughness: 0.55
      }));
      setModel(mesh, label);
    } else {
      throw new Error("Sirf .glb, .gltf, .obj, .stl support hain (mila: ." + ext + ")");
    }
    showToast("Loaded: " + file.name);
    window.__viewerLoaded = file.name;
  } catch (error) {
    showToast(friendlyError(error, ext), true);
  } finally {
    busy(false);
  }
}

fileInput.addEventListener("change", function () {
  var file = fileInput.files && fileInput.files[0];
  if (file) {
    loadFile(file);
  }
  fileInput.value = "";
});

function bindButton(id, handler) {
  var element = document.getElementById(id);
  if (element) {
    element.addEventListener("click", handler);
  }
}

bindButton("open", function () {
  fileInput.click();
});
bindButton("reset", function () {
  if (model) {
    fit(model);
    showToast("View reset");
  }
});
bindButton("spin", function (event) {
  controls.autoRotate = !controls.autoRotate;
  event.currentTarget.classList.toggle("on", controls.autoRotate);
});
bindButton("wire", function (event) {
  wireframe = !wireframe;
  applyWireframe();
  event.currentTarget.classList.toggle("on", wireframe);
});
bindButton("grid", function (event) {
  grid.visible = !grid.visible;
  ground.visible = grid.visible;
  event.currentTarget.classList.toggle("on", grid.visible);
});

window.addEventListener("resize", function () {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

var spinButton = document.getElementById("spin");
if (spinButton) {
  spinButton.classList.add("on");
  controls.autoRotate = true;
}

demoTorus();

renderer.setAnimationLoop(function () {
  controls.update();
  renderer.render(scene, camera);
});

// handshake markers used by the build/smoke tests
window.__viewerReady = "3d-viewer 1";
console.log("3d-viewer ready", THREE.REVISION, renderer.capabilities.isWebGL2 ? "webgl2" : "webgl1");
console.log("3d-viewer demo model", window.__viewerTriangles, "triangles");
window.__viewer = { load: loadFile, reset: function () { if (model) { fit(model); } } };
