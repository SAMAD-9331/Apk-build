// Checks the committed viewer bundle: it must exist, be a real three.js build
// and contain the app handshake the emulator smoke test looks for.
import { readFile, access } from 'node:fs/promises';
import path from 'node:path';

const ASSETS = path.resolve('../../viewer/src/main/assets/viewer');
let checks = 0;
let failures = 0;

function ok(condition, label, detail) {
  checks++;
  if (!condition) {
    failures++;
    console.error('  FAIL  ' + label + (detail ? ' -> ' + detail : ''));
  }
}

const jsPath = path.join(ASSETS, 'viewer.js');
await access(jsPath).then(() => ok(true, 'viewer.js exists'), () => ok(false, 'viewer.js exists'));
const code = await readFile(jsPath, 'utf8');

ok(code.length > 300000, 'bundle contains three.js (' + Math.round(code.length / 1024) + ' kB)');
ok(code.includes('__viewerReady'), 'app handshake marker is present');
ok(code.includes('KHR_draco_mesh_compression'), 'GLTF loader is inside the bundle');
ok(code.includes('OrbitControls'), 'OrbitControls is inside the bundle');
ok(/WebGLRenderer/.test(code), 'WebGL renderer is referenced');
const remoteUrls = (code.match(/https?:\/\/[^"'`\s)]+/g) || [])
  .filter((url) => !/^https?:\/\/www\.w3\.org\//.test(url) && !/threejs\.org/.test(url));
ok(remoteUrls.length === 0, 'no remote resources are fetched', remoteUrls.slice(0, 3).join(', '));

const html = await readFile(path.join(ASSETS, 'index.html'), 'utf8');
ok(/<script src="viewer\.js"><\/script>/.test(html), 'index.html loads the bundle');
ok(/id="open"/.test(html) && /id="file"/.test(html), 'open button + file input exist');
const appSource = await readFile(path.resolve('src/app.js'), 'utf8');
const boundIds = [...appSource.matchAll(/bindButton\("([a-z]+)"/g)].map((m) => m[1]);
const missingButtons = boundIds.filter((id) => !new RegExp('id="' + id + '"').test(html));
ok(missingButtons.length === 0, 'every button the script binds exists in the html', missingButtons.join(', '));
for (const required of ['stage', 'name', 'stats', 'toast', 'busy', 'file']) {
  ok(new RegExp('id="' + required + '"').test(html), 'html has #' + required);
}
ok(/viewport-fit=cover/.test(html), 'viewport is safe-area aware');
ok(!/https?:\/\//.test(html), 'index.html has no remote assets');

console.log('');
if (failures) {
  console.error(failures + ' of ' + checks + ' checks FAILED');
  process.exit(1);
}
console.log('all ' + checks + ' viewer checks passed');
