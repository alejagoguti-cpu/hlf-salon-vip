import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

const $ = (id) => document.getElementById(id);
const EYE = 1.6;
// Perfil de rendimiento: móvil / equipos modestos usan un pipeline más liviano
const MOBILE = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || new URLSearchParams(location.search).has('movil');
const PERF = MOBILE
  ? { dpr: Math.min(devicePixelRatio, 1.5), shadow: 1024, ao: false, bloom: false, detail: false, pool: 6, aniso: 4 }
  : { dpr: Math.min(devicePixelRatio, 2), shadow: 4096, ao: true, bloom: true, detail: false, pool: 14, aniso: 16 };

/* ---------- renderer ---------- */
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !MOBILE, powerPreference: 'high-performance' });
renderer.setPixelRatio(PERF.dpr);
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(56, innerWidth / innerHeight, 0.05, 400);
camera.rotation.order = 'YXZ';

const pmrem = new THREE.PMREMGenerator(renderer);
let envSky = null, envInterior = null;

const sun = new THREE.DirectionalLight(0xfff1dc, 3.2);
sun.castShadow = true;
sun.shadow.mapSize.set(PERF.shadow, PERF.shadow);
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 0.02;
const sc = sun.shadow.camera; sc.left = -22; sc.right = 22; sc.top = 22; sc.bottom = -22; sc.near = 1; sc.far = 120;
scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight(0xdfe8f5, 0x5a4636, 0.35);
scene.add(hemi);

/* ---------- post ---------- */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
let aoPass = null;
if (PERF.ao) try {
  const { N8AOPass } = await import('https://cdn.jsdelivr.net/npm/n8ao@1.9.4/dist/N8AO.js');
  aoPass = new N8AOPass(scene, camera, innerWidth, innerHeight);
  aoPass.setDisplayMode && aoPass.setDisplayMode('Combined');
  aoPass.configuration.aoRadius = 0.6;
  aoPass.configuration.distanceFalloff = 0.5;
  aoPass.configuration.intensity = 2.2;
  aoPass.configuration.halfRes = true;
  composer.addPass(aoPass);
} catch (e) { console.warn('AO no disponible', e); }
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.25, 0.6, 0.92);
bloom.enabled = PERF.bloom;
composer.addPass(bloom);
composer.addPass(new OutputPass());

/* ---------- data ---------- */
const [views, renders, library, fixtures] = await Promise.all([
  fetch('data/views.json').then(r => r.json()),
  fetch('data/renders.json').then(r => r.json()).catch(() => []),
  fetch('data/library.json').then(r => r.json()),
  fetch('data/lights.json').then(r => r.json()).catch(() => ({ ceiling: [], lamps: [], exterior: [] })),
]);

/* ---------- environment ---------- */
const rgbe = new RGBELoader();
const loadHDR = (url) => new Promise((res, rej) => rgbe.load(url, (t) => { t.mapping = THREE.EquirectangularReflectionMapping; res(t); }, undefined, rej));
const [skyTex, intTex, nightTex] = await Promise.all([loadHDR('lib/sky.hdr'), loadHDR('lib/interior.hdr'), loadHDR('lib/night.hdr')]);
envSky = pmrem.fromEquirectangular(skyTex).texture;
envInterior = pmrem.fromEquirectangular(intTex).texture;
const envNight = pmrem.fromEquirectangular(nightTex).texture;
scene.background = skyTex;
scene.backgroundIntensity = 1.0;
scene.environment = envSky;

/* ---------- model ---------- */
const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
const model = await new Promise((res, rej) => loader.load('model/salon.glb', (g) => res(g.scene), (e) => {
  if (e.total) { const p = e.loaded / e.total; $('loadbar').style.width = (p * 100).toFixed(0) + '%'; $('loadtxt').textContent = `Cargando modelo… ${(p * 100).toFixed(0)}%`; }
}, rej));
scene.add(model);

const pickables = [];
const lampMats = new Set();
const originals = new Map(); // mesh -> {material, uv}
model.traverse((o) => {
  if (!o.isMesh) return;
  o.castShadow = true; o.receiveShadow = true;
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  for (const m of mats) {
    if (m.map) m.map.anisotropy = renderer.capabilities.getMaxAnisotropy();
    if (m.transparent && m.opacity > 0.95 && !m.alphaMap) m.transparent = false;
    if (/vidrio|glass/i.test(m.name)) { m.transparent = true; m.opacity = 0.18; m.roughness = 0.02; m.metalness = 0; m.envMapIntensity = 1.5; o.castShadow = false; }
    if (/luz/i.test(m.name) && !/corte/i.test(m.name)) { m.emissive = new THREE.Color(0xffd4a0); m.emissiveIntensity = 2; m.userData.isLamp = true; lampMats.add(m); o.castShadow = false; }
    if (/corte_luces/i.test(m.name)) { o.visible = false; }
    if (/arbol_hojas|leaves/i.test(m.name)) { m.alphaTest = 0.5; m.transparent = false; m.side = THREE.DoubleSide; }
  }
  originals.set(o, { material: o.material, uv: o.geometry.attributes.uv ? o.geometry.attributes.uv.clone() : null });
  pickables.push(o);
});

// Árboles reales (Poly Haven island_tree_02) en las 40 materas de la terraza: geometría compartida
try {
  const [tree, spots] = await Promise.all([
    new Promise((res, rej) => loader.load('model/arbol.glb', (g) => res(g.scene), undefined, rej)),
    fetch('data/trees.json').then((r) => r.json()),
  ]);
  tree.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true; o.receiveShadow = true;
    const m = o.material;
    if (m.map || m.alphaMap) { m.alphaTest = 0.45; m.transparent = false; }
    m.side = THREE.DoubleSide;
  });
  spots.forEach((t, i) => {
    const g = new THREE.Group();
    g.add(tree.clone(true));
    g.position.set(...t.p);
    g.scale.set(Math.abs(t.s[0]), Math.abs(t.s[1]), Math.abs(t.s[2]));
    g.rotation.y = (i * 2.399963) % (Math.PI * 2); // giro variado, siempre vertical
    scene.add(g);
  });
} catch (e) { console.warn('Árboles no cargados', e); }

const box = new THREE.Box3().setFromObject(model);
sun.position.set(box.min.x - 15, 28, box.max.z + 18);
sun.target.position.copy(box.getCenter(new THREE.Vector3()));

$('loader').classList.add('done');

/* ---------- look / move controller ---------- */
let yaw = 0, pitch = 0, yawT = 0, pitchT = 0;
const keys = new Set();
let mode = 'tour';
let dragging = false, dragMoved = 0, lastX = 0, lastY = 0;

const hoverRay = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let floorHit = null, hoverT = 0;
function castAt(cx, cy) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
  hoverRay.setFromCamera(ndc, camera);
  return hoverRay.intersectObjects(pickables, false).find((h) => h.object.visible && !/vidrio|glass/i.test(h.object.material.name));
}
function isFloor(h) {
  if (!h || !h.face) return false;
  const n = h.face.normal.clone().transformDirection(h.object.matrixWorld);
  return n.y > 0.8 && h.point.y < camera.position.y - 0.6 && h.distance < 25;
}
function updateRing(cx, cy) {
  const h = castAt(cx, cy);
  const ring = $('ring');
  if (isFloor(h) && mode !== 'edit') {
    floorHit = h.point.clone();
    const s = THREE.MathUtils.clamp(3.2 / h.distance, 0.35, 1.6);
    ring.style.transform = `translate(${cx}px, ${cy}px) scale(${s}, ${s * 0.45})`;
    ring.classList.add('on'); canvas.style.cursor = 'none';
  } else {
    floorHit = null; ring.classList.remove('on');
    canvas.style.cursor = h ? 'pointer' : 'grab';
  }
}
canvas.addEventListener('pointerdown', (e) => { dragging = true; dragMoved = 0; lastX = e.clientX; lastY = e.clientY; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) {
    const now = performance.now();
    if (now - hoverT > 40) { hoverT = now; updateRing(e.clientX, e.clientY); }
    return;
  }
  const dx = e.clientX - lastX, dy = e.clientY - lastY; lastX = e.clientX; lastY = e.clientY;
  dragMoved += Math.abs(dx) + Math.abs(dy);
  yawT -= dx * 0.0032; pitchT -= dy * 0.0032;
  pitchT = Math.max(-1.2, Math.min(1.2, pitchT));
  tween = null;
  $('ring').classList.remove('on');
});
canvas.addEventListener('pointerup', (e) => {
  dragging = false;
  if (dragMoved >= 6) return;
  const h = castAt(e.clientX, e.clientY);
  if (isFloor(h) && mode !== 'edit') walkTo(h.point);
  else if (h) pick(e);
});
function walkTo(p) {
  const to = new THREE.Vector3(p.x, p.y + EYE, p.z);
  tween = { t: 0, from: camera.position.clone(), to, y0: yaw, y1: yaw, p0: pitch, p1: pitch, dur: Math.min(2.2, 0.5 + camera.position.distanceTo(to) / 3) };
  updateEnvByPosition(to);
}
addEventListener('keydown', (e) => { keys.add(e.code); if (mode === 'tour') { if (e.code === 'ArrowRight') go(cur + 1); if (e.code === 'ArrowLeft') go(cur - 1); } });
addEventListener('keyup', (e) => keys.delete(e.code));

/* ---------- tour ---------- */
let cur = 0, tween = null;
function lookAngles(pos, target) {
  const d = new THREE.Vector3().subVectors(target, pos).normalize();
  return { yaw: Math.atan2(-d.x, -d.z), pitch: Math.asin(d.y) };
}
function shortest(a, b) { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return a + d; }
function go(i, instant = false) {
  cur = (i + views.length) % views.length;
  const v = views[cur];
  const pos = new THREE.Vector3(...v.pos), tgt = new THREE.Vector3(...v.target);
  const a = lookAngles(pos, tgt);
  if (instant) { camera.position.copy(pos); yaw = yawT = a.yaw; pitch = pitchT = a.pitch; }
  else tween = { t: 0, from: camera.position.clone(), to: pos, y0: yaw, y1: shortest(yaw, a.yaw), p0: pitch, p1: a.pitch };
  $('spaceName').textContent = v.name;
  [...$('dots').children].forEach((b, k) => b.classList.toggle('on', k === cur));
  setEnv(v.interior);
}
/* ---------- día / noche ---------- */
let isNight = false, isInterior = false;
const nightPool = [];
for (let i = 0; i < 14; i++) {
  const l = new THREE.PointLight(0xffc98a, 0, 7, 2);
  l.castShadow = false; scene.add(l); nightPool.push(l);
}
const fixturePts = [...fixtures.ceiling, ...fixtures.lamps].map((p) => new THREE.Vector3(...p));
const extPts = fixtures.exterior.map((p) => new THREE.Vector3(...p));
let lastPoolPos = new THREE.Vector3(1e9, 0, 0);
function updateNightPool(force) {
  if (!isNight) { nightPool.forEach((l) => (l.intensity = 0)); return; }
  if (!force && lastPoolPos.distanceTo(camera.position) < 1.2) return;
  lastPoolPos.copy(camera.position);
  const pts = (isInterior ? fixturePts : extPts.concat(fixturePts)).slice().sort((a, b) => a.distanceToSquared(camera.position) - b.distanceToSquared(camera.position));
  nightPool.forEach((l, i) => {
    const p = pts[i];
    if (!p) { l.intensity = 0; return; }
    l.position.copy(p); l.position.y -= 0.12;
    l.intensity = isInterior ? 2.2 : 1.6;
  });
}
function setEnv(interior) {
  isInterior = interior;
  if (isNight) {
    scene.background = nightTex; scene.backgroundIntensity = 0.6;
    scene.environment = interior ? envInterior : envNight;
    scene.environmentIntensity = interior ? 0.18 : 0.35;
    sun.intensity = 0; hemi.intensity = 0.04;
    renderer.toneMappingExposure = interior ? 0.95 : 1.2;
    lampMats.forEach((m) => (m.emissiveIntensity = 3.5));
    bloom.strength = 0.3;
  } else {
    scene.background = skyTex; scene.backgroundIntensity = 1.0;
    scene.environment = interior ? envInterior : envSky;
    scene.environmentIntensity = interior ? 0.9 : 1.0;
    sun.intensity = 3.2; hemi.intensity = 0.35;
    renderer.toneMappingExposure = interior ? 1.25 : 1.0;
    lampMats.forEach((m) => (m.emissiveIntensity = 2));
    bloom.strength = 0.25;
  }
  updateNightPool(true);
}
function updateEnvByPosition(p) {
  // interior = bajo el cielo del salón (z negativo en el modelo, y < 2.45 m)
  const inside = p.z < -0.15 && p.y < 2.45;
  if (inside !== isInterior) setEnv(inside);
}
function setNight(n) {
  isNight = n;
  $('dayBtn').classList.toggle('on', !n); $('nightBtn').classList.toggle('on', n);
  setEnv(isInterior);
}
$('dayBtn').onclick = () => setNight(false);
$('nightBtn').onclick = () => setNight(true);
views.forEach((v, k) => {
  const b = document.createElement('button');
  b.innerHTML = `${k + 1}<span class="lbl"> · ${v.short}</span>`;
  b.onclick = () => { setMode('tour'); go(k); };
  $('dots').appendChild(b);
});
$('prev').onclick = () => { setMode('tour'); go(cur - 1); };
$('next').onclick = () => { setMode('tour'); go(cur + 1); };
const qs = new URLSearchParams(location.search);
go(Math.max(0, (+qs.get('v') || 1) - 1), true);
if (qs.has('noche')) setNight(true);

/* ---------- modes ---------- */
function setMode(m) {
  mode = m;
  ['modeTour', 'modeWalk', 'modeEdit'].forEach((id) => $(id).classList.toggle('on', id === 'mode' + m[0].toUpperCase() + m.slice(1)));
  $('walkHelp').innerHTML = m === 'walk'
    ? '<b>W A S D</b> o flechas para caminar · <b>Shift</b> más rápido · Arrastra para mirar'
    : m === 'edit' ? 'Clic en una superficie para elegir su material'
    : 'Clic en el <b>círculo</b> del piso para caminar · Arrastra para mirar · Clic en una superficie para cambiar su material';
  if (m === 'edit') $('panel').hidden = !selected;
  canvas.style.cursor = m === 'edit' ? 'crosshair' : 'grab';
}
$('modeTour').onclick = () => setMode('tour');
$('modeWalk').onclick = () => { setMode('walk'); camera.position.y = Math.max(camera.position.y, box.min.y + EYE); };
$('modeEdit').onclick = () => setMode('edit');

/* ---------- material editor ---------- */
const ray = new THREE.Raycaster();
let selected = null; // { mesh, material }
let flash = null;
function pick(e) {
  const r = canvas.getBoundingClientRect();
  const p = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(p, camera);
  const hit = ray.intersectObjects(pickables, false).find((h) => h.object.visible && !(/vidrio|glass/i.test(h.object.material.name)));
  if (!hit) return;
  const mesh = hit.object;
  selected = { mesh, material: mesh.material };
  $('matName').textContent = prettify(mesh.material.name || 'Material');
  $('matInfo').textContent = `${countUsers(mesh.material)} objeto(s) con este material`;
  $('rough').value = mesh.material.roughness ?? 0.5;
  $('metal').value = mesh.material.metalness ?? 0;
  $('tint').value = '#' + (mesh.material.color ? mesh.material.color.getHexString() : 'ffffff');
  [...$('library').children].forEach((b) => b.classList.toggle('sel', b.dataset.id === mesh.material.userData.libId));
  $('panel').hidden = false;
  doFlash(mesh);
}
function prettify(n) { return n.replace(/_/g, ' ').replace(/\s+\d+$/, '').trim(); }
function countUsers(mat) { let n = 0; for (const o of pickables) if (o.material === mat) n++; return n; }
function targets() {
  if (!selected) return [];
  if ($('onlyThis').checked) return [selected.mesh];
  return pickables.filter((o) => o.material === selected.material);
}
function doFlash(mesh) {
  if (flash) clearTimeout(flash.t);
  const m = mesh.material; if (!m.emissive) return;
  const prev = m.emissive.clone(), pi = m.emissiveIntensity;
  m.emissive.set(0xc9a46a); m.emissiveIntensity = 0.6;
  flash = { t: setTimeout(() => { m.emissive.copy(prev); m.emissiveIntensity = pi; }, 450) };
}
// Real-world box UVs (meters) so library textures keep true scale on any surface
function boxUV(mesh) {
  const g = mesh.geometry, pos = g.attributes.position, nor = g.attributes.normal;
  if (!nor) g.computeVertexNormals();
  const n = g.attributes.normal, uv = new Float32Array(pos.count * 2);
  const v = new THREE.Vector3(), nn = new THREE.Vector3();
  const nm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    nn.fromBufferAttribute(n, i).applyMatrix3(nm);
    const ax = Math.abs(nn.x), ay = Math.abs(nn.y), az = Math.abs(nn.z);
    if (ay >= ax && ay >= az) { uv[i * 2] = v.x; uv[i * 2 + 1] = v.z; }
    else if (ax >= az) { uv[i * 2] = v.z; uv[i * 2 + 1] = v.y; }
    else { uv[i * 2] = v.x; uv[i * 2 + 1] = v.y; }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}
const texLoader = new THREE.TextureLoader();
const texCache = new Map();
function tex(url, srgb) {
  if (texCache.has(url)) return texCache.get(url);
  const t = texLoader.load(url); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  texCache.set(url, t); return t;
}
function libMaterial(item) {
  const m = new THREE.MeshPhysicalMaterial({
    name: item.name,
    map: tex(`lib/${item.id}/diff.jpg`, true),
    normalMap: tex(`lib/${item.id}/nor.jpg`),
    roughnessMap: tex(`lib/${item.id}/rough.jpg`),
    roughness: 1, metalness: item.metal || 0,
    clearcoat: item.coat || 0, clearcoatRoughness: 0.15,
    sheen: item.sheen || 0, sheenRoughness: 0.5,
  });
  m.userData.libId = item.id; m.userData.tile = item.tile || 1;
  setTile(m, m.userData.tile);
  return m;
}
function setTile(m, meters) {
  for (const k of ['map', 'normalMap', 'roughnessMap']) if (m[k]) { m[k] = m[k].clone(); m[k].needsUpdate = true; m[k].repeat.set(1 / meters, 1 / meters); }
}
library.forEach((item) => {
  const b = document.createElement('button');
  b.dataset.id = item.id; b.title = item.name;
  b.innerHTML = `<img loading="lazy" src="lib/${item.id}/diff.jpg" alt=""><span>${item.name}</span>`;
  b.onclick = () => {
    const list = targets(); if (!list.length) return;
    const m = libMaterial(item);
    for (const o of list) { boxUV(o); o.material = m; }
    selected.material = m;
    $('tile').value = m.userData.tile; $('rough').value = 1; $('metal').value = m.metalness; $('tint').value = '#ffffff';
    $('matName').textContent = item.name;
    [...$('library').children].forEach((x) => x.classList.toggle('sel', x === b));
    $('matInfo').textContent = `${list.length} objeto(s) · PBR ${item.id}`;
  };
  $('library').appendChild(b);
});
$('rough').oninput = (e) => { if (selected) selected.material.roughness = +e.target.value; };
$('metal').oninput = (e) => { if (selected) selected.material.metalness = +e.target.value; };
$('tint').oninput = (e) => { if (selected) selected.material.color.set(e.target.value); };
$('tile').oninput = (e) => { if (selected && selected.material.userData.libId) { selected.material.userData.tile = +e.target.value; setTile(selected.material, +e.target.value); } };
function restore(o) { const r = originals.get(o); o.material = r.material; if (r.uv) o.geometry.setAttribute('uv', r.uv.clone()); }
$('resetMat').onclick = () => { if (!selected) return; const list = targets(); list.forEach(restore); selected.material = selected.mesh.material; $('matName').textContent = prettify(selected.material.name); };
$('resetAll').onclick = () => { pickables.forEach(restore); if (selected) selected.material = selected.mesh.material; };
$('closePanel').onclick = () => { $('panel').hidden = true; selected = null; };

/* ---------- UVs a escala real + micro-detalle PBR (Poly Haven) sobre las texturas de diseño ---------- */
function boxUVInto(mesh, attr, tile) {
  const g = mesh.geometry, pos = g.attributes.position;
  if (!g.attributes.normal) g.computeVertexNormals();
  const n = g.attributes.normal, uv = new Float32Array(pos.count * 2);
  const v = new THREE.Vector3(), nn = new THREE.Vector3();
  mesh.updateWorldMatrix(true, false);
  const nm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    nn.fromBufferAttribute(n, i).applyMatrix3(nm);
    const ax = Math.abs(nn.x), ay = Math.abs(nn.y), az = Math.abs(nn.z);
    let a, b;
    if (ay >= ax && ay >= az) { a = v.x; b = v.z; } else if (ax >= az) { a = v.z; b = v.y; } else { a = v.x; b = v.y; }
    uv[i * 2] = a / tile; uv[i * 2 + 1] = b / tile;
  }
  g.setAttribute(attr, new THREE.BufferAttribute(uv, 2));
}
const DETAIL = [
  { re: /walnut|madera|wood|veneer|wenge|oak|roble|piso|floor|cc___vertical|material__7s/i, set: 'wood_floor', tile: 1.4, n: 0.35, rough: [0.35, 0.65] },
  { re: /leather|couro|cuero/i, set: 'brown_leather', tile: 0.45, n: 0.7, rough: [0.35, 0.6] },
  { re: /fabric|tela|cortina|tapete|carpet|chenille|jacquard|stripe|lona|plain_(green|grey|orange|natural)/i, set: 'fabric_pattern_05', tile: 0.22, n: 0.55, rough: [0.8, 1.0], sheen: true },
  { re: /pintura|paint|plaster|papel|brick_white|frontcolor|plain_white/i, set: 'painted_plaster_wall', tile: 1.6, n: 0.12, rough: [0.7, 0.95] },
  { re: /concrete|concreto|soil/i, set: 'concrete_floor_02', tile: 2.0, n: 0.6, rough: [0.75, 0.95] },
  { re: /calacatta|marmol|travertino|neolith|marble|porcelain|laminam/i, set: 'marble_01', tile: 1.0, n: 0.0, rough: [0.06, 0.22] },
];
function applyDetails() {
  const done = new Map();
  for (const o of pickables) {
    const m = o.material;
    // 1) piezas texturizadas sin UV: mapeo en caja con el tamaño real que dice el nombre (p. ej. _300cm)
    if (m.map && !o.geometry.attributes.uv) {
      const cm = /(\d{2,3})\s*cm/i.exec(m.name);
      boxUVInto(o, 'uv', cm ? +cm[1] / 100 : 1);
    }
    if (!PERF.detail) continue;
    const isMetal = (m.metalness ?? 0) > 0.5;
    const rule = isMetal ? { set: 'metal_plate', tile: 0.6, n: 0.0, rough: [m.roughness * 0.7, Math.min(0.8, m.roughness * 1.6 + 0.05)] } : DETAIL.find((r) => r.re.test(m.name));
    if (!rule || /vidrio|glass|luz/i.test(m.name)) continue;
    boxUVInto(o, 'uv2', 1);
    if (done.has(m)) continue;
    done.set(m, true);
    const nor = tex(`lib/${rule.set}/nor.jpg`), rgh = tex(`lib/${rule.set}/rough.jpg`);
    const nT = nor.clone(), rT = rgh.clone();
    for (const t of [nT, rT]) { t.channel = 2; t.repeat.set(1 / rule.tile, 1 / rule.tile); }
    if (rule.n > 0) { m.normalMap = nT; m.normalScale = new THREE.Vector2(rule.n, rule.n); }
    m.roughnessMap = rT; m.roughness = Math.max(rule.rough[1], 0.05);
    if (rule.sheen && m.isMeshPhysicalMaterial) { m.sheen = 0.6; m.sheenRoughness = 0.5; m.sheenColor = new THREE.Color(0xffffff); }
    m.needsUpdate = true;
  }
}
applyDetails();

/* ---------- gallery ---------- */
renders.forEach((r) => {
  const f = document.createElement('figure');
  f.innerHTML = `<img loading="lazy" src="${r.src}" alt="${r.name}"><figcaption>${r.name} · Arnold</figcaption>`;
  $('galleryGrid').appendChild(f);
});
$('openGallery').onclick = () => { $('gallery').hidden = false; };
$('closeGallery').onclick = () => { $('gallery').hidden = true; };
if (!renders.length) $('openGallery').hidden = true;

/* ---------- loop ---------- */
const clock = new THREE.Clock();
const fwd = new THREE.Vector3(), right = new THREE.Vector3();
function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (tween) {
    tween.t = Math.min(1, tween.t + dt / (tween.dur || 1.6));
    const k = ease(tween.t);
    camera.position.lerpVectors(tween.from, tween.to, k);
    yaw = THREE.MathUtils.lerp(tween.y0, tween.y1, k);
    pitch = THREE.MathUtils.lerp(tween.p0, tween.p1, k);
    if (tween.t >= 1) tween = null;
  }
  if (mode === 'walk') {
    const sp = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 4 : 1.6) * dt;
    fwd.set(-Math.sin(yaw), 0, -Math.cos(yaw)); right.set(Math.cos(yaw), 0, -Math.sin(yaw));
    if (keys.has('KeyW') || keys.has('ArrowUp')) camera.position.addScaledVector(fwd, sp);
    if (keys.has('KeyS') || keys.has('ArrowDown')) camera.position.addScaledVector(fwd, -sp);
    if (keys.has('KeyD') || keys.has('ArrowRight')) camera.position.addScaledVector(right, sp);
    if (keys.has('KeyA') || keys.has('ArrowLeft')) camera.position.addScaledVector(right, -sp);
    updateEnvByPosition(camera.position);
  }
  updateNightPool(false);
  if (tween) { yawT = yaw; pitchT = pitch; } else { const k = 1 - Math.exp(-dt * 9); yaw += (yawT - yaw) * k; pitch += (pitchT - pitch) * k; }
  camera.rotation.set(pitch, yaw, 0);
  composer.render();
});
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight);
  if (aoPass) aoPass.setSize(innerWidth, innerHeight);
});
