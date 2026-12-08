import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const $ = (id) => document.getElementById(id);
// Por ahora solo el interior del salón (?todo muestra también patio, terraza y entorno del hotel)
const SOLO_INTERIOR = !new URLSearchParams(location.search).has('todo');
// Gemelo digital 1:1 (por zonas, se va completando): ?gemelo
const GEMELO = new URLSearchParams(location.search).has('gemelo');
const EYE = 1.6;
// Perfil de rendimiento: móvil / equipos modestos usan un pipeline más liviano
const MOBILE = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || new URLSearchParams(location.search).has('movil');
const PERF = MOBILE
  ? { dpr: Math.min(window.devicePixelRatio || 1, 1.35), shadow: 512, ao: false, bloom: false, detail: false, pool: 4, aniso: 2 }
  : { dpr: Math.min(window.devicePixelRatio || 1, 1.5), shadow: 2048, ao: true, bloom: true, detail: false, pool: 14, aniso: 16 };
if (new URLSearchParams(location.search).has('gemelo')) { PERF.ao = !MOBILE; PERF.shadow = 256; PERF.dpr = Math.min(PERF.dpr, 1.25); PERF.aniso = Math.min(PERF.aniso, 8); }

/* ---------- renderer ---------- */
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: !MOBILE,
  powerPreference: 'high-performance',
  logarithmicDepthBuffer: false // con buffer lineal (plano cercano 0.2 m) el desplazamiento de profundidad de los acabados sí funciona
});
renderer.setPixelRatio(PERF.dpr);
// si el navegador se queda sin memoria de video, no quedar en negro: recargar en el mismo punto del recorrido
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  const q = new URLSearchParams(location.search); q.set('v', String((typeof cur === 'number' ? cur : 0) + 1));
  try { sessionStorage.setItem('hlf-recuperado', '1'); } catch {}
  setTimeout(() => location.replace(location.pathname + '?' + q.toString()), 300);
}, false);
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = !MOBILE;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(56, innerWidth / innerHeight, 0.2, GEMELO ? 60 : 250); // lejano corto = más precisión de profundidad (menos parpadeo)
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
const hemi = new THREE.HemisphereLight(0xfff1e0, 0x1c1814, 0.35);
scene.add(hemi);

/* ---------- post ---------- */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
let aoPass = null;
if (PERF.ao) try {
  const { N8AOPass } = await import('https://cdn.jsdelivr.net/npm/n8ao@1.9.4/dist/N8AO.js');
  aoPass = new N8AOPass(scene, camera, innerWidth, innerHeight);
  aoPass.setDisplayMode && aoPass.setDisplayMode('Combined');
  aoPass.configuration.aoRadius = GEMELO ? 0.35 : 0.6;
  aoPass.configuration.distanceFalloff = 0.5;
  aoPass.configuration.intensity = 2.2;
  aoPass.configuration.halfRes = true;
  aoPass.configuration.gammaCorrection = false; // el OutputPass ya corrige gamma (si no, la imagen se lava)
  composer.addPass(aoPass);
} catch (e) { console.warn('AO no disponible', e); }
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.25, 0.6, 0.92);
bloom.enabled = PERF.bloom;
composer.addPass(bloom);
composer.addPass(new OutputPass());
// Etalonaje tipo render de arquitectura (look Bear): blancos limpios y cálidos, sombras levantadas,
// contraste suave en S, saturación contenida, nitidez y viñeta sutil. Se aplica sobre la imagen final.
const grade = new ShaderPass({
  uniforms: {
    tDiffuse: { value: null },
    uRes: { value: new THREE.Vector2(innerWidth, innerHeight) },
    uWarm: { value: 0.035 }, uLift: { value: 0.035 }, uGain: { value: 1.06 },
    uContrast: { value: 0.12 }, uSat: { value: 0.92 }, uSharp: { value: 0.0 }, uVig: { value: 0.18 },
  },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform vec2 uRes; varying vec2 vUv;
    uniform float uWarm, uLift, uGain, uContrast, uSat, uSharp, uVig;
    void main(){
      vec2 px = 1.0 / uRes;
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      vec3 b = (texture2D(tDiffuse, vUv + vec2(px.x, 0.0)).rgb + texture2D(tDiffuse, vUv - vec2(px.x, 0.0)).rgb
              + texture2D(tDiffuse, vUv + vec2(0.0, px.y)).rgb + texture2D(tDiffuse, vUv - vec2(0.0, px.y)).rgb) * 0.25;
      c += (c - b) * uSharp;
      c = c * (uGain - uLift) + uLift;
      c *= vec3(1.0 + uWarm, 1.0 + uWarm * 0.35, 1.0 - uWarm);
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, uSat);
      c = clamp(c, 0.0, 1.0);
      c = mix(c, c * c * (3.0 - 2.0 * c), uContrast);
      float d = distance(vUv, vec2(0.5));
      c *= 1.0 - uVig * smoothstep(0.35, 0.85, d);
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
});
composer.addPass(grade);

/* ---------- data ---------- */
const [allViews, renders, library, fixtures] = await Promise.all([
  fetch('data/views.json').then(r => r.json()),
  fetch('data/renders.json').then(r => r.json()).catch(() => []),
  fetch('data/library.json').then(r => r.json()),
  fetch('data/lights.json').then(r => r.json()).catch(() => ({ ceiling: [], lamps: [], exterior: [] })),
]);
const views = SOLO_INTERIOR ? allViews.filter((v) => v.interior || (GEMELO && v.name === 'Terraza')) : allViews;

/* ---------- environment ---------- */
const rgbe = new RGBELoader();
const loadHDR = (url) => new Promise((res, rej) => rgbe.load(url, (t) => { t.mapping = THREE.EquirectangularReflectionMapping; res(t); }, undefined, rej));

let nightTex = null, envNight = null;
let envNightPromise = null;
function ensureNightEnv() {
  if (envNight) return Promise.resolve(envNight);
  if (!envNightPromise) {
    envNightPromise = loadHDR('lib/night.hdr').then((t) => {
      nightTex = t;
      envNight = pmrem.fromEquirectangular(nightTex).texture;
      return envNight;
    }).catch((e) => {
      console.warn('Error cargando night.hdr', e);
      return envSky;
    });
  }
  return envNightPromise;
}

const [skyTex, intTex] = await Promise.all([loadHDR('lib/sky.hdr'), loadHDR('lib/interior.hdr')]);
envSky = pmrem.fromEquirectangular(skyTex).texture;
envInterior = pmrem.fromEquirectangular(intTex).texture;
scene.background = skyTex;
scene.backgroundIntensity = 1.0;
scene.environment = envSky;

/* ---------- model ---------- */
const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
// Gemelo digital 1:1: el modelo puede venir en varios archivos (una zona por archivo, data/modelo.json)
const modelFiles = !GEMELO ? ['model/salon.glb'] : await fetch('data/modelo.json').then((r) => (r.ok ? r.json() : null)).then((j) => (j && j.files) || ['model/salon.glb']).catch(() => ['model/salon.glb']);
const model = new THREE.Group();
{
  const prog = modelFiles.map(() => ({ l: 0, t: 1 }));
  const upd = () => { const l = prog.reduce((s, p) => s + p.l, 0), t = prog.reduce((s, p) => s + p.t, 0); const p = Math.min(1, l / t); $('loadbar').style.width = (p * 100).toFixed(0) + '%'; $('loadtxt').textContent = `Cargando modelo… ${(p * 100).toFixed(0)}%`; };
  const parts = await Promise.all(modelFiles.map((f, i) => new Promise((res, rej) => loader.load(f, (g) => res(g.scene), (e) => { if (e.total) { prog[i] = { l: e.loaded, t: e.total }; upd(); } }, rej))));
  // zonas sin luz natural (solo downlights): más intensidad en su luz horneada (factor lineal)
  const REFUERZO = {}; // luz real horneada (balas Corte_Luces + muebles): sin refuerzos
  parts.forEach((p, i) => {
    const k = Object.entries(REFUERZO).find(([n]) => modelFiles[i].includes(n));
    if (k) {
      const g = Math.pow(k[1], 1 / 2.2);
      p.traverse((o) => {
        if (!o.isMesh) return;
        for (const name of ['color', 'color_1']) {
          const a = o.geometry.attributes[name]; if (!a) continue;
          for (let j = 0; j < a.count; j++) { a.setX(j, Math.min(1, a.getX(j) * g)); a.setY(j, Math.min(1, a.getY(j) * g)); a.setZ(j, Math.min(1, a.getZ(j) * g)); }
          a.needsUpdate = true;
        }
      });
    }
    if (/terraza/i.test(modelFiles[i])) p.traverse((o) => {
      if (!o.isMesh) return;
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
        if (m.userData.solWeb) return; m.userData.solWeb = true; m.side = THREE.DoubleSide;
        if (/^(frontcolor|backcolor)$/i.test(m.name || "")) { m.visible = false; return; } // árboles/arbustos de bola sin material (SketchUp por defecto)
        m.onBeforeCompile = (sh) => {
          sh.uniforms.uSolT = solTerraza.sol; sh.uniforms.uAmbT = solTerraza.amb; sh.uniforms.uSolDir = solTerraza.dir;
          sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uSolT; uniform float uAmbT; uniform vec3 uSolDir;')
            .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n{ vec3 wn = inverseTransformDirection(normal, viewMatrix); float d = max(dot(wn, normalize(uSolDir)), 0.0); float sky = 0.6 + 0.4 * wn.y; totalEmissiveRadiance += diffuseColor.rgb * (uAmbT * sky + uSolT * d); }')
            .replace('vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;', 'vec3 totalDiffuse = vec3(0.0);');
        };
        m.customProgramCacheKey = () => 'solTerraza'; m.needsUpdate = true;
      });
    });
    model.add(p);
  });
}
scene.add(model);

/* ---------- luz horneada (Cycles) en colores de vértice: COLOR_0 = día, COLOR_1 = noche ----------
   La parte difusa (sol, cielo, luminarias, rebotes y sombras suaves) viene del horneado y se multiplica por el
   color/textura del material; los reflejos (especular) siguen en tiempo real. Al cambiar un material la luz se conserva. */
let BAKED = null;
const ceilU = { value: 1.0 };
const telaK = { value: 0.3 }; // luz propia de las poltronas
const solTerraza = { sol: { value: 0.75 }, amb: { value: 0.38 }, dir: { value: new THREE.Vector3(-0.45, 0.8, 0.4) } }; // terraza: sol y cielo calculados // luz web sobre el cielo raso (sin hornear)
const bakeK = { value: 1 };
try {
  const meta = await fetch(GEMELO ? 'data/luz_zonas.json' : 'data/luz.json').then((r) => (r.ok ? r.json() : null));
  if (meta) {
    BAKED = { meta, meshes: [], mats: new Set() };
    model.traverse((o) => {
      const g = o.isMesh && o.geometry;
      if (!g || !g.attributes.color) return;
      o.userData.bakeDay = g.attributes.color;
      o.userData.bakeNight = g.attributes.color_1 || null; // zonas horneadas solo de día: de noche usan la luz de día atenuada
      if (g.attributes.color_1) g.deleteAttribute('color_1');
      o.castShadow = false; o.receiveShadow = false;
      BAKED.meshes.push(o);
    });
    if (!BAKED.meshes.length) BAKED = null;
  }
} catch (e) { console.warn('Sin luz horneada', e); BAKED = null; }
function bakeify(m) {
  if (!BAKED || m.userData.baked || /vidrio|glass/i.test(m.name)) return m;
  m.userData.baked = true;
  m.vertexColors = true;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uBakeK = bakeK; sh.uniforms.uCeil = ceilU;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uBakeK;\nuniform float uCeil;')
      .replace('#include <color_fragment>', '')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n#ifdef USE_COLOR\n  totalEmissiveRadiance += diffuseColor.rgb * pow(vColor.rgb, vec3(2.2)) * uBakeK;\n#endif\n  totalEmissiveRadiance += diffuseColor.rgb * uCeil * smoothstep(0.4, 0.9, -inverseTransformDirection(normal, viewMatrix).y);')
      .replace('vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;', 'vec3 totalDiffuse = vec3(0.0);');
  };
  const nubes = /sobre[_ ]?las[_ ]?nubes/i.test(m.name); // pintura del cielo raso: luz pareja (sin triángulos oscuros alrededor de los huecos)
  const ladrillo = /brick|ladrillo/i.test(m.name) && !/sin[_ ]?traba/i.test(m.name); // su horneado salió negro (caras duplicadas se taparon): luz pareja
  const tela = /plain_green_texture_2271437/i.test(m.name); // poltronas: horneado en triángulos (caras dobles) → luz pareja
  const soft = /sin[_ ]?traba|stripe/i.test(m.name) ? 0.55 : ladrillo ? 0.3 : tela ? 0.85 : nubes ? 0.35 : 0.0;
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => { prev(sh, r); if (nubes) sh.fragmentShader = sh.fragmentShader.replace('smoothstep(0.4, 0.9, -inverseTransformDirection(normal, viewMatrix).y)', 'smoothstep(0.15, 0.45, abs(inverseTransformDirection(normal, viewMatrix).y))'); sh.fragmentShader = sh.fragmentShader.replace('pow(vColor.rgb, vec3(2.2))', 'mix(pow(vColor.rgb, vec3(2.2)), vec3(dot(pow(vColor.rgb, vec3(2.2)), vec3(0.333))) * 0.0 + vec3(' + (tela ? '0.15' : '0.32') + '), ' + soft.toFixed(2) + ')'); };
  m.customProgramCacheKey = () => 'baked' + soft + nubes;
  m.needsUpdate = true;
  BAKED.mats.add(m);
  return m;
}
if (BAKED) for (const o of BAKED.meshes) {
  if (Array.isArray(o.material)) o.material.forEach(bakeify); else bakeify(o.material);
}
function applyBake(night) {
  ceilU.value = night ? 0.7 : 1.0;
  solTerraza.sol.value = night ? 0 : 0.75; solTerraza.amb.value = night ? 0.06 : 0.38;
  if (!BAKED) return;
  // de día el sol por los ventanales lavaba el piso: tono más contenido, como el diseño oscuro del SketchUp
  bakeK.value = (night ? 1.6 : 2.6) / (night ? (BAKED.meta.night || BAKED.meta.day) : BAKED.meta.day);
  for (const o of BAKED.meshes) o.geometry.setAttribute('color', night && o.userData.bakeNight ? o.userData.bakeNight : o.userData.bakeDay);
}

// Árboles de bola blanca del SketchUp (placeholder): se ocultan; en su lugar van los árboles reales (trees.json)
try {
  const spots = await fetch('data/trees.json').then((r) => r.json());
  const bb = new THREE.Box3(), c = new THREE.Vector3(), s = new THREE.Vector3();
  let ocultos = 0;
  model.updateMatrixWorld(true);
  model.traverse((o) => {
    if (!o.isMesh) return;
    const name = (o.material && o.material.name) || '';
    if (!/frontcolor|^_?$|^_1$|backcolor/i.test(name)) return;
    bb.setFromObject(o); bb.getCenter(c); bb.getSize(s);
    if (s.y < 1.8 || s.y > 3.6 || s.x > 2.6 || s.z > 2.6) return;
    if (spots.some((t) => Math.hypot(t.p[0] - c.x, t.p[2] - c.z) < 1.2)) { o.visible = false; ocultos++; }
  });
  console.log('bolas blancas ocultas', ocultos);
} catch (e) { console.warn(e); }

const pickables = [];
const lampMats = new Set();
const originals = new Map(); // mesh -> {material, uv}
model.traverse((o) => {
  if (!o.isMesh) return;
  o.castShadow = true; o.receiveShadow = true;
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  for (const m of mats) {
    if (m.map) m.map.anisotropy = Math.min(PERF.aniso, renderer.capabilities.getMaxAnisotropy());
    if (m.normalMap && m.normalScale && !/brick|ladrillo/i.test(m.name)) { m.normalScale.multiplyScalar(0.3); if (m.roughness < 0.35) m.roughness = 0.35; } // relieve suave: sin destellos que titilan al moverse
    m.side = THREE.DoubleSide;
    // piedras pulidas: superficie lisa (el relieve generado las hacía ver martilladas) y reflejo controlado
    if (/marmol|calacatta|neolith|travertino|granit|dekton|porcelain/i.test(m.name)) { if (m.normalScale) m.normalScale.set(0.08, 0.08); m.envMapIntensity = 0.6; }
    m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = /sin[_ ]?traba|stripe/i.test(m.name) ? -6 : /brick|ladrillo/i.test(m.name) ? 10 : /pintura|plain_white|concrete|frontcolor|backcolor/i.test(m.name) ? 4 : -2; if (/brick|ladrillo/i.test(m.name) && !/sin[_ ]?traba/i.test(m.name)) m.polygonOffsetFactor = 2; // ladrillo (obra) siempre detrás de pintura y acabados // pañete detrás, acabados delante // SketchUp dibuja las caras por ambos lados (muros de una sola cara)
    m.shadowSide = THREE.DoubleSide;
    if (m.transparent && m.opacity > 0.95 && !m.alphaMap) m.transparent = false;
    if (/vidrio|glass/i.test(m.name)) {
      o.castShadow = false; m.metalness = 0; m.roughness = 0.14; m.envMapIntensity = 0.35; m.normalMap = null; m.roughnessMap = null; m.bumpMap = null; // sin relieve en vidrio: evitaba destellos que parpadean
      if (false && m.isMeshPhysicalMaterial) { m.transmission = 1; m.ior = 1.52; m.thickness = 0.008; m.transparent = false; m.opacity = 1; m.specularIntensity = 1; m.color.set(0xf2f6f5); }
      else { m.transparent = true; m.opacity = 0.14; m.depthWrite = false; if (m.isMeshPhysicalMaterial) { m.transmission = 0; m.clearcoat = 1; m.clearcoatRoughness = 0.02; } }
    }
    // telas con UV rotas desde SketchUp (poltronas del lounge): proyección triplanar en coordenadas de mundo al tamaño real de la textura
    const TRIPLANAR = { 'plain_green_texture_2271437_14cm': 0.14 };
    const triKey = Object.keys(TRIPLANAR).find((k) => (m.name || '').toLowerCase().startsWith(k));
    if (triKey && m.map && !m.userData.triplanar) {
      m.userData.triplanar = true; const esc = TRIPLANAR[triKey];
      if (m.isMeshPhysicalMaterial) { m.sheen = 0; m.clearcoat = 0; m.specularIntensity = 0.15; } m.roughness = 1; m.envMapIntensity = 0.25;
      m.map.wrapS = m.map.wrapT = THREE.RepeatWrapping; m.map.needsUpdate = true;
      const p0 = m.onBeforeCompile; const k0 = m.customProgramCacheKey;
      m.onBeforeCompile = (sh, r) => {
        if (p0) p0(sh, r);
        // sin la luz horneada (salió en triángulos): luz propia según la forma (luz cenital + relleno del salón)
        sh.fragmentShader = sh.fragmentShader.replace('#ifdef USE_COLOR\n  totalEmissiveRadiance +=', '#ifdef USE_COLOR_NO\n  totalEmissiveRadiance +=')
          .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n{ vec3 wn = normalize(vTriN); float key = max(dot(wn, normalize(vec3(0.35, 0.85, 0.4))), 0.0); float hemi = 0.55 + 0.45 * wn.y; float rim = pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 2.0); totalEmissiveRadiance += diffuseColor.rgb * uTelaK * (0.9 * hemi + 1.6 * key + 0.25 * rim); }')
          .replace('#include <common>', '#include <common>\nuniform float uTelaK;');
        sh.uniforms.uTelaK = telaK;
        sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vTriP; varying vec3 vTriN;')
          .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvTriP = (modelMatrix * vec4(transformed, 1.0)).xyz; vTriN = normalize(mat3(modelMatrix) * objectNormal);');
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vTriP; varying vec3 vTriN;')
          .replace('#include <map_fragment>', '#ifdef USE_MAP\n{ vec3 bw = pow(abs(normalize(vTriN)), vec3(4.0)); bw /= (bw.x + bw.y + bw.z); vec3 tp = vTriP / ' + esc.toFixed(3) + ';\n  vec4 tx = texture2D(map, tp.zy) * bw.x + texture2D(map, tp.xz) * bw.y + texture2D(map, tp.xy) * bw.z; diffuseColor *= tx; }\n#endif');
      };
      m.customProgramCacheKey = () => (k0 ? k0.call(m) : '') + '|tri' + esc;
      m.needsUpdate = true;
    }
    // ladrillo interior: en el diseño es BLANCO (pintado). Se blanquea la textura conservando el dibujo y el relieve
    if (/brick|ladrillo/i.test(m.name) && !/sin[_ ]?traba/i.test(m.name) && m.map && !m.userData.ladrilloBlanco) {
      m.userData.ladrilloBlanco = true;
      const src = m.map, img = src.image;
      if (img && img.width) {
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height), px = d.data; const W = c.width, H = c.height;
        // luminancia normalizada de TU textura (dibujo de ladrillo y junta)
        const L = new Float32Array(W * H); let mn = 1e9, mx = -1e9;
        for (let i = 0; i < W * H; i++) { const v = (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3; L[i] = v; if (v < mn) mn = v; if (v > mx) mx = v; }
        for (let i = 0; i < W * H; i++) L[i] = (L[i] - mn) / Math.max(1, mx - mn);
        // ¿la junta es clara u oscura en la textura? (la junta ocupa menos área)
        let claros = 0; for (let i = 0; i < W * H; i++) if (L[i] > 0.5) claros++;
        const juntaClara = claros < W * H * 0.5;
        const H_ = new Float32Array(W * H); for (let i = 0; i < W * H; i++) H_[i] = juntaClara ? 1 - L[i] : L[i]; // altura: ladrillo arriba, junta abajo
        const hash = (x, y) => { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n); };
        const nrm = document.createElement('canvas'); nrm.width = W; nrm.height = H; const gn = nrm.getContext('2d'); const nd = gn.createImageData(W, H);
        const at = (x, y) => H_[((y + H) % H) * W + ((x + W) % W)];
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = y * W + x, h = H_[i];
          const gx = at(x + 1, y) - at(x - 1, y), gy = at(x, y + 1) - at(x, y - 1);
          // pintura blanca con leve variación por zona (ladrillo a ladrillo) y grano fino
          const zona = hash(Math.floor(x / (W / 4)), Math.floor(y / (H / 8))) * 0.06 - 0.03, grano = (hash(x, y) - 0.5) * 0.05;
          const sombra = Math.max(0, gy) * 0.9; // borde inferior del ladrillo proyecta sombra sobre la junta (luz desde arriba)
          let k = (h > 0.5 ? 0.97 : 0.8) + zona + grano - sombra * 0.35 - (1 - h) * 0.08;
          k = Math.max(0.45, Math.min(1.02, k));
          px[i * 4] = 238 * k; px[i * 4 + 1] = 234 * k; px[i * 4 + 2] = 226 * k;
          const nx = -gx * 2.2, ny = -gy * 2.2, nz = 1; const ln = Math.hypot(nx, ny, nz);
          nd.data[i * 4] = (nx / ln * 0.5 + 0.5) * 255; nd.data[i * 4 + 1] = (ny / ln * 0.5 + 0.5) * 255; nd.data[i * 4 + 2] = (nz / ln * 0.5 + 0.5) * 255; nd.data[i * 4 + 3] = 255;
        }
        gn.putImageData(nd, 0, 0);
        const nt = new THREE.CanvasTexture(nrm); nt.colorSpace = THREE.NoColorSpace; nt.wrapS = src.wrapS; nt.wrapT = src.wrapT; nt.repeat.copy(src.repeat); nt.offset.copy(src.offset); nt.flipY = src.flipY; nt.channel = src.channel; nt.anisotropy = src.anisotropy;
        m.normalMap = nt; m.normalScale = new THREE.Vector2(1.6, 1.6); m.roughness = 0.82; m.metalness = 0; if (m.isMeshPhysicalMaterial) { m.sheen = 0; m.clearcoat = 0; }
        m.envMapIntensity = 1.2;
        g.putImageData(d, 0, 0);
        const t = new THREE.CanvasTexture(c); t.colorSpace = src.colorSpace; t.wrapS = src.wrapS; t.wrapT = src.wrapT; t.repeat.copy(src.repeat); t.offset.copy(src.offset); t.flipY = src.flipY; t.anisotropy = src.anisotropy; t.channel = src.channel;
        m.map = t; m.color = new THREE.Color(1, 1, 1); m.needsUpdate = true;
      }
    }
    if (/corte[_ ]?luces/i.test(m.name)) { m.color = new THREE.Color(0xd8d4cc); m.map = null; m.emissive = new THREE.Color(0x8a857c); m.emissiveIntensity = 1; m.needsUpdate = true; }
    if (/luz/i.test(m.name) && !/corte/i.test(m.name)) { m.emissive = new THREE.Color(0xffd4a0); m.emissiveIntensity = 2; m.userData.isLamp = true; lampMats.add(m); o.castShadow = false; }
    if (/corte[_ ]luces/i.test(m.name)) { o.visible = false; }
    if (/arbol_hojas|leaves/i.test(m.name)) { m.alphaTest = 0.5; m.transparent = false; m.side = THREE.DoubleSide; }
  }
  originals.set(o, { material: o.material, uv: o.geometry.attributes.uv ? o.geometry.attributes.uv.clone() : null });
  pickables.push(o);
});

// Entorno real: el salón está en la planta baja del ala oeste del Hotel La Fontana, abierto al patio interior.
// Modelo del hotel en ENU (m) del visor HLF (fachadas, cubiertas con foto aérea, plazoleta) llevado al marco del salón.
// Se carga en segundo plano para no retrasar la entrada al salón.
const place = new THREE.Matrix4().compose(
  new THREE.Vector3(-253.85, -0.3, -332.79),
  new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(102.6)),
  new THREE.Vector3(1, 1, 1));
const clipUniform = { value: new THREE.Vector4(-0.3, 27.5, -9.9, 0.25) }; // recorte del hotel dentro del volumen del salón
function clipMat(m) {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uSalonBox = clipUniform;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSalonP;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvSalonP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSalonP;\nuniform vec4 uSalonBox;')
      .replace('void main() {', 'void main() {\n  if (vSalonP.x > uSalonBox.x && vSalonP.x < uSalonBox.y && vSalonP.z > uSalonBox.z && vSalonP.z < uSalonBox.w && vSalonP.y < 8.3) discard;');
  };
  m.needsUpdate = true;
}
const patio = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), new THREE.MeshStandardMaterial({ color: 0x9a948c, roughness: 0.92 }));
patio.rotation.x = -Math.PI / 2; patio.position.set(13, -0.33, 20); patio.receiveShadow = true;
if (!SOLO_INTERIOR) scene.add(patio);
(SOLO_INTERIOR ? [] : ['env/hotel_fachadas.glb', 'env/hotel_cubiertas.glb', 'env/hotel_plazoleta.glb']).forEach((f) => {
  loader.load(f, (g) => {
    const root = g.scene;
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.material = o.material.clone(); clipMat(o.material);
      o.castShadow = o.receiveShadow = true;
    });
    root.applyMatrix4(place.clone().invert());
    scene.add(root);
  }, undefined, (e) => console.warn('No cargó', f, e));
});

$('loadtxt').textContent = 'Cargando árboles…';
// Árboles reales (Poly Haven island_tree_02) en las 40 materas de la terraza: geometría compartida
// árboles reales con viento (también en el gemelo: se ven por los ventanales)
const windU = { value: 0 };
function addWind(m) {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uWind = windU;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uWind;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float hW = max(transformed.y - 0.6, 0.0);
        vec4 wp = modelMatrix * vec4(transformed, 1.0);
        float ph = wp.x * 0.35 + wp.z * 0.27;
        float sway = sin(uWind * 1.3 + ph) * 0.045 + sin(uWind * 2.9 + ph * 2.1) * 0.02;
        float flut = sin(uWind * 7.0 + wp.x * 3.1 + wp.y * 2.3 + wp.z * 2.7) * 0.012;
        transformed.x += (sway + flut) * hW;
        transformed.z += (sway * 0.6 - flut) * hW;
        transformed.y += flut * 0.4 * hW;`);
  };
  m.customProgramCacheKey = () => 'viento';
}
if (!SOLO_INTERIOR || GEMELO) try {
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
    addWind(m);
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

// ---------- AMBIENTACIÓN (capa encendible): comida de la carta Plaza Café, bebidas, QR, oficina en juntas, barra ----------
const deco = new THREE.Group(); deco.name = 'ambientacion';
if (GEMELO) try {
  const mesas = await fetch('data/mesas.json').then((r) => r.json());
  scene.add(deco);
  scene.add(new THREE.HemisphereLight(0xfff3e4, 0x7a6552, 2.2)); // solo afecta la ambientación: el resto usa luz horneada
  // sombra de contacto
  const sc = document.createElement('canvas'); sc.width = sc.height = 128; const sg = sc.getContext('2d');
  const gr = sg.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(0,0,0,0.75)'); gr.addColorStop(0.45, 'rgba(0,0,0,0.35)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  sg.fillStyle = gr; sg.fillRect(0, 0, 128, 128);
  const shMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8, toneMapped: false });
  const shGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const lathe = (pts, seg = 36) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);
  const std = (color, rough = 0.6, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, ...extra });
  const M = {
    porc: new THREE.MeshPhysicalMaterial({ color: 0xf6f3ee, roughness: 0.18, clearcoat: 0.6, clearcoatRoughness: 0.1, side: THREE.DoubleSide }),
    steel: std(0xd8d8d8, 0.22, { metalness: 1 }), iron: std(0x1b1b1c, 0.5, { metalness: 0.6 }),
    linen: std(0xe9e2d6, 0.9), coffee: std(0x3a2315, 0.15), milk: std(0xc9a27a, 0.3),
    glass: new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.03, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false }),
    water: new THREE.MeshPhysicalMaterial({ color: 0xdfeff2, roughness: 0.05, transparent: true, opacity: 0.35, depthWrite: false }),
    oj: std(0xf29a1d, 0.25, { transparent: true, opacity: 0.92 }), lulo: std(0xc9c24a, 0.3, { transparent: true, opacity: 0.9 }), fresa: std(0xd2414f, 0.3, { transparent: true, opacity: 0.92 }),
    yolk: std(0xf6a600, 0.25), white: std(0xfbf8f0, 0.35), bread: std(0xc98b45, 0.75), crust: std(0x9b5a22, 0.7), cheese: std(0xf0d27a, 0.5),
    ham: std(0xd88a8a, 0.55), lettuce: std(0x5f9a35, 0.6), tomato: std(0xc8331f, 0.4), hogao: std(0xb8401c, 0.5),
    yog: std(0xf5f1e6, 0.4), granola: std(0xa8743c, 0.85), berry: std(0x8e1430, 0.3), mango: std(0xf2b12a, 0.4), kiwi: std(0x7dae2a, 0.45), papaya: std(0xf07a2a, 0.45),
    cake: std(0xe8d3a8, 0.7), cream: std(0xfdf7ec, 0.5), choco: std(0x4a2a17, 0.45), wicker: std(0x8a6236, 0.9),
    fries: std(0xe7b74c, 0.6), qr: null,
  };
  // QR (patrón) con marca Plaza Café
  const qc = document.createElement('canvas'); qc.width = 128; qc.height = 160; const q = qc.getContext('2d');
  q.fillStyle = '#fff'; q.fillRect(0, 0, 128, 160); q.fillStyle = '#111';
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 25; i++) for (let j = 0; j < 25; j++) if (rnd() > 0.52) q.fillRect(14 + i * 4, 14 + j * 4, 4, 4);
  for (const [x, y] of [[14, 14], [86, 14], [14, 86]]) { q.fillStyle = '#111'; q.fillRect(x, y, 28, 28); q.fillStyle = '#fff'; q.fillRect(x + 4, y + 4, 20, 20); q.fillStyle = '#111'; q.fillRect(x + 8, y + 8, 12, 12); }
  q.font = 'bold 15px sans-serif'; q.textAlign = 'center'; q.fillText('Plaza Café', 64, 138); q.font = '10px sans-serif'; q.fillText('Escanea la carta', 64, 152);
  const qrTex = new THREE.CanvasTexture(qc); qrTex.colorSpace = THREE.SRGBColorSpace; M.qr = new THREE.MeshStandardMaterial({ map: qrTex, roughness: 0.4 });

  const G = {
    plate: lathe([[0, 0], [0.085, 0], [0.09, 0.004], [0.128, 0.017], [0.132, 0.02], [0.128, 0.02], [0.088, 0.008], [0, 0.006]]),
    bowl: lathe([[0, 0], [0.04, 0], [0.065, 0.03], [0.072, 0.055], [0.068, 0.055], [0.06, 0.032], [0.036, 0.006], [0, 0.006]]),
    saucer: lathe([[0, 0], [0.05, 0], [0.055, 0.003], [0.075, 0.012], [0.078, 0.014], [0.074, 0.014], [0.052, 0.006], [0, 0.005]]),
    cup: lathe([[0, 0.004], [0.025, 0.004], [0.034, 0.014], [0.041, 0.062], [0.043, 0.066], [0.039, 0.066], [0.036, 0.018], [0.022, 0.011], [0, 0.011]]),
    disc36: new THREE.CircleGeometry(0.036, 28).rotateX(-Math.PI / 2),
    handle: new THREE.TorusGeometry(0.016, 0.0045, 8, 20, Math.PI * 1.1),
    tall: lathe([[0, 0], [0.03, 0], [0.034, 0.15], [0.031, 0.15], [0.027, 0.006], [0, 0.006]], 28),
    fork: new THREE.BoxGeometry(0.012, 0.004, 0.185), knife: new THREE.BoxGeometry(0.016, 0.003, 0.2),
    napkin: new THREE.BoxGeometry(0.11, 0.006, 0.19),
    pan: lathe([[0, 0], [0.07, 0], [0.078, 0.03], [0.074, 0.03], [0.066, 0.006], [0, 0.006]]),
    sphere: new THREE.SphereGeometry(1, 16, 12), box: new THREE.BoxGeometry(1, 1, 1),
    wedge: (() => { const s = new THREE.Shape(); s.moveTo(0, 0); s.lineTo(0.11, 0); s.lineTo(0, 0.11); s.lineTo(0, 0); return new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false }).rotateX(-Math.PI / 2); })(),
    cylinder: new THREE.CylinderGeometry(1, 1, 1, 24),
  };
  const add = (geo, mat, x, y, z, ry = 0, parent = deco) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.y = ry; parent.add(m); return m; };
  const shadow = (x, y, z, sx, sz, op = 1, parent = deco) => { const m = add(shGeo, shMat, x, y + 0.0015, z, 0, parent); m.scale.set(sx, 1, sz); m.renderOrder = 2; if (op !== 1) { m.material = shMat.clone(); m.material.opacity = op; } return m; };
  const blob = (g, mat, x, y, z, sx, sy, sz) => { const m = add(G.sphere, mat, x, y, z, 0, g); m.scale.set(sx, sy, sz); return m; };
  const cube = (g, mat, x, y, z, sx, sy, sz, ry = 0) => { const m = add(G.box, mat, x, y, z, ry, g); m.scale.set(sx, sy, sz); return m; };

  // --- platos de la carta (en coordenadas locales del plato; y=0 = mesa) ---
  const FOOD = {
    huevos: (g) => { add(G.pan, M.iron, 0, 0.002, 0, 0, g); const h = add(new THREE.CylinderGeometry(0.004, 0.004, 0.1, 8).rotateZ(Math.PI / 2), M.iron, 0.12, 0.026, 0, 0, g);
      for (const [x, z] of [[-0.025, 0.012], [0.028, -0.012]]) { blob(g, M.white, x, 0.012, z, 0.038, 0.006, 0.032); blob(g, M.yolk, x + 0.004, 0.017, z, 0.014, 0.009, 0.014); }
      for (let i = 0; i < 7; i++) blob(g, M.hogao, Math.cos(i * 2.4) * 0.05, 0.012, Math.sin(i * 2.4) * 0.05, 0.008, 0.005, 0.008); },
    sandwich: (g) => { add(G.plate, M.porc, 0, 0, 0, 0, g);
      for (const [x, r] of [[-0.035, 0.3], [0.03, -0.5]]) { const s = new THREE.Group(); s.position.set(x, 0.02, -0.01); s.rotation.y = r; g.add(s);
        const b1 = add(G.wedge, M.bread, -0.04, 0, -0.04, 0, s); b1.scale.set(0.9, 0.012, 0.9);
        const l = add(G.wedge, M.lettuce, -0.042, 0.012, -0.042, 0, s); l.scale.set(0.95, 0.006, 0.95);
        const hm = add(G.wedge, M.ham, -0.04, 0.018, -0.04, 0, s); hm.scale.set(0.9, 0.01, 0.9);
        const b2 = add(G.wedge, M.bread, -0.04, 0.028, -0.04, 0, s); b2.scale.set(0.9, 0.012, 0.9); }
      for (let i = 0; i < 9; i++) cube(g, M.fries, 0.02 + (i % 3) * 0.012, 0.026 + Math.floor(i / 3) * 0.006, 0.06 + ((i * 7) % 5) * 0.006, 0.07, 0.009, 0.009, i * 0.7); },
    parfait: (g) => { add(G.plate, M.porc, 0, 0, 0, 0, g);
      const gl = add(lathe([[0, 0.02], [0.036, 0.02], [0.042, 0.11], [0.039, 0.11], [0.033, 0.026], [0, 0.026]], 24), M.glass, 0, 0, 0, 0, g);
      const lay = (y, h, mat, r) => { const c = add(G.cylinder, mat, 0, y + h / 2, 0, 0, g); c.scale.set(r, h, r); };
      lay(0.026, 0.028, M.yog, 0.034); lay(0.054, 0.016, M.granola, 0.036); lay(0.07, 0.026, M.yog, 0.038);
      for (let i = 0; i < 8; i++) blob(g, i % 3 ? M.berry : M.mango, Math.cos(i * 0.8) * 0.022, 0.1, Math.sin(i * 0.8) * 0.022, 0.009, 0.009, 0.009); },
    frutas: (g) => { add(G.plate, M.porc, 0, 0, 0, 0, g); add(G.bowl, M.porc, 0, 0.006, 0, 0, g);
      const mats = [M.mango, M.papaya, M.kiwi, M.berry, M.tomato];
      for (let i = 0; i < 22; i++) { const a = i * 2.39, r = 0.012 + (i % 5) * 0.009; cube(g, mats[i % mats.length], Math.cos(a) * r, 0.04 + (i % 3) * 0.008, Math.sin(a) * r, 0.016, 0.014, 0.016, a); } },
    panes: (g) => { const b = add(lathe([[0, 0], [0.07, 0], [0.085, 0.045], [0.08, 0.045], [0.066, 0.006], [0, 0.006]], 20), M.wicker, 0, 0, 0, 0, g);
      add(new THREE.CircleGeometry(0.075, 20).rotateX(-Math.PI / 2), M.linen, 0, 0.02, 0, 0, g);
      for (const [x, z] of [[-0.03, -0.02], [0.025, -0.025], [0.0, 0.03], [-0.035, 0.03], [0.04, 0.025]]) blob(g, M.bread, x, 0.04, z, 0.024, 0.019, 0.024);
      const cr = add(new THREE.TorusGeometry(0.03, 0.013, 10, 16, Math.PI * 0.9), M.crust, 0, 0.058, 0, 0.5, g); cr.rotation.x = -Math.PI / 2; },
    postre: (g) => { add(G.plate, M.porc, 0, 0, 0, 0, g);
      const s = new THREE.Group(); s.position.set(-0.03, 0.017, 0.03); g.add(s);
      const l1 = add(G.wedge, M.cake, 0, 0, 0, 0, s); l1.scale.set(0.8, 0.022, 0.8);
      const l2 = add(G.wedge, M.choco, 0, 0.022, 0, 0, s); l2.scale.set(0.8, 0.01, 0.8);
      const l3 = add(G.wedge, M.cake, 0, 0.032, 0, 0, s); l3.scale.set(0.8, 0.022, 0.8);
      const l4 = add(G.wedge, M.cream, 0, 0.054, 0, 0, s); l4.scale.set(0.8, 0.008, 0.8);
      blob(g, M.tomato, -0.005, 0.085, 0.005, 0.011, 0.013, 0.011);
      for (let i = 0; i < 5; i++) blob(g, M.choco, 0.05 - i * 0.012, 0.02, -0.05 + i * 0.006, 0.004, 0.002, 0.004); },
  };
  const FOODS = ['huevos', 'sandwich', 'parfait', 'frutas', 'panes', 'postre'];
  const DRINKS = ['cafe', 'jugo_naranja', 'cafe', 'jugo_fresa', 'agua', 'jugo_lulo'];
  const drink = (kind, x, y, z, ry) => {
    if (kind === 'cafe') { shadow(x, y, z, 0.22, 0.22); add(G.saucer, M.porc, x, y, z); add(G.cup, M.porc, x, y + 0.004, z); add(G.disc36, Math.random() > 0.5 ? M.coffee : M.milk, x, y + 0.058, z);
      const h = add(G.handle, M.porc, x + Math.cos(ry) * 0.043, y + 0.042, z - Math.sin(ry) * 0.043, ry); h.rotation.z = -Math.PI / 2; return; }
    shadow(x, y, z, 0.13, 0.13, 0.6);
    const liq = { jugo_naranja: M.oj, jugo_fresa: M.fresa, jugo_lulo: M.lulo, agua: M.water }[kind];
    const l = add(G.cylinder, liq, x, y + 0.055, z); l.scale.set(0.029, 0.1, 0.029);
    add(G.tall, M.glass, x, y, z);
  };
  let nFood = 0;
  const plateWithFood = (x, y, z, ry) => { const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; deco.add(g); shadow(x, y, z, 0.36, 0.36); FOOD[FOODS[nFood++ % FOODS.length]](g); };
  // un puesto: plato con comida frente a la persona, cubiertos a los lados, servilleta, bebida a la derecha (vista de quien se sienta)
  const setting = (t, along, side, axisX, edge) => {
    const off = edge; const sg2 = side; // espejo: la derecha de quien se sienta enfrente es al otro lado
    const P = (a, s) => (axisX ? [t.x + a, t.z + s] : [t.x + s, t.z + a]);
    const face = axisX ? (side > 0 ? 0 : Math.PI) : (side > 0 ? Math.PI / 2 : -Math.PI / 2);
    const y = t.y + 0.002; const rotCut = axisX ? 0 : Math.PI / 2;
    let [x, z] = P(along, side * off); plateWithFood(x, y, z, face);
    [x, z] = P(along - sg2 * 0.16, side * off); add(G.fork, M.steel, x, y + 0.003, z, rotCut);
    [x, z] = P(along + sg2 * 0.15, side * off); add(G.knife, M.steel, x, y + 0.002, z, rotCut);
    [x, z] = P(along - sg2 * 0.23, side * off); shadow(x, y, z, 0.16, 0.24, 0.5); add(G.napkin, M.linen, x, y + 0.003, z, rotCut);
    [x, z] = P(along + sg2 * 0.245, side * (off - 0.08)); drink(DRINKS[nFood % DRINKS.length], x, y, z, face);
  };
  const qrStand = (x, y, z, ry) => { shadow(x, y, z, 0.12, 0.08, 0.6); const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; deco.add(g);
    add(new THREE.BoxGeometry(0.075, 0.012, 0.035), M.iron, 0, 0.006, 0, 0, g);
    const p = add(new THREE.PlaneGeometry(0.068, 0.085), M.qr, 0, 0.055, 0, 0, g); p.rotation.x = -0.12;
    const back = add(new THREE.PlaneGeometry(0.068, 0.085), M.qr, 0, 0.055, -0.002, Math.PI, g); back.rotation.x = 0.12; };
  let nMesa = 0;
  const menuTex = new THREE.TextureLoader().load('brand/menu_plaza_cafe.jpg'); menuTex.colorSpace = THREE.SRGBColorSpace; menuTex.anisotropy = 8;
  const menuMat = new THREE.MeshStandardMaterial({ map: menuTex, roughness: 0.55 });
  const tent = (x, y, z, ry) => { shadow(x, y, z, 0.16, 0.12, 0.7); const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; deco.add(g);
    for (const sd of [1, -1]) { const p = add(new THREE.PlaneGeometry(0.1, 0.17), menuMat, 0, 0.082, sd * 0.022, sd < 0 ? Math.PI : 0, g); p.rotation.x = -sd * 0.27; } };
  const glassSet = (x, y, z) => drink('agua', x, y, z, 0);
  // ---- sala de juntas: portátiles, iPads, libretas, bolígrafos y vasos de agua ----
  // pantallas: escritorio realista (ventana con gráficas de una presentación)
  const scr = (dark) => { const W = 1024, H = 640; const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
    const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, dark ? '#1b2a3c' : '#2c4f73'); bg.addColorStop(1, dark ? '#3c2e44' : '#a7774d'); g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(20,20,22,0.55)'; g.fillRect(0, 0, W, 22); g.fillStyle = '#ddd'; g.font = '14px sans-serif'; g.fillText('  Archivo   Editar   Ver   Presentación', 10, 16); g.fillText('10:42', W - 60, 16);
    g.fillStyle = '#f7f7f5'; g.beginPath(); g.roundRect(70, 60, W - 140, H - 140, 10); g.fill();
    g.fillStyle = '#e9e9ec'; g.fillRect(70, 60, W - 140, 34);
    ['#ff5f57', '#febc2e', '#28c840'].forEach((col, i) => { g.fillStyle = col; g.beginPath(); g.arc(92 + i * 22, 77, 7, 0, 7); g.fill(); });
    g.fillStyle = '#1f2a37'; g.font = 'bold 30px sans-serif'; g.fillText(dark ? 'Ocupación Q3 · Hotel La Fontana' : 'Plan de ventas · Salón VIP', 110, 150);
    g.fillStyle = '#6b7280'; g.font = '18px sans-serif'; g.fillText('Resumen ejecutivo · reunión de junta', 110, 182);
    [0.45, 0.6, 0.52, 0.78, 0.7, 0.9].forEach((b, i) => { g.fillStyle = i === 5 ? '#c8a165' : '#2f5d8a'; g.fillRect(130 + i * 70, 470 - b * 230, 44, b * 230); });
    g.strokeStyle = '#c8a165'; g.lineWidth = 4; g.beginPath(); [0.3, 0.42, 0.4, 0.58, 0.66, 0.8].forEach((v, i) => (i ? g.lineTo(600 + i * 50, 470 - v * 230) : g.moveTo(600, 470 - v * 230))); g.stroke();
    g.fillStyle = '#374151'; g.font = '17px sans-serif'; ['Ingresos +18 %', 'RevPAR $412.000', 'Eventos: 24'].forEach((s, i) => g.fillText('• ' + s, 600 + i * 0, 505 + i * 0 + i * 1));
    g.fillStyle = 'rgba(30,30,34,0.6)'; g.beginPath(); g.roundRect(W / 2 - 220, H - 52, 440, 44, 12); g.fill();
    ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#0ea5e9', '#f97316'].forEach((col, i) => { g.fillStyle = col; g.beginPath(); g.roundRect(W / 2 - 200 + i * 58, H - 46, 32, 32, 8); g.fill(); });
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
  const kb = (() => { const c = document.createElement('canvas'); c.width = 512; c.height = 200; const g = c.getContext('2d'); g.fillStyle = '#9fa3a8'; g.fillRect(0, 0, 512, 200);
    g.fillStyle = '#1c1d20'; [[14, 0], [14, 0], [13, 10], [12, 18], [11, 26]].forEach(([n, o], r) => { for (let i = 0; i < n; i++) { g.beginPath(); g.roundRect(8 + o + i * 35.5, 6 + r * 37, 31, 31, 4); g.fill(); } });
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; })();
  const screenMat = (dark) => new THREE.MeshPhysicalMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: scr(dark), emissiveIntensity: 0.9, roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.03 });
  const screenA = screenMat(false), screenB = screenMat(true);
  const alu = new THREE.MeshPhysicalMaterial({ color: 0xc9ccd1, metalness: 1, roughness: 0.28, clearcoat: 0.2 });
  const spaceGrey = new THREE.MeshPhysicalMaterial({ color: 0x5d6168, metalness: 1, roughness: 0.3 });
  const bezel = new THREE.MeshPhysicalMaterial({ color: 0x050506, roughness: 0.08, clearcoat: 1 });
  const kbMat = new THREE.MeshStandardMaterial({ map: kb, roughness: 0.6, metalness: 0.3 });
  const pad = new THREE.MeshStandardMaterial({ color: 0xb4b8bd, roughness: 0.18, metalness: 0.6 });
  const cover = new THREE.MeshStandardMaterial({ color: 0x2b2522, roughness: 0.75 });
  const paper = new THREE.MeshStandardMaterial({ color: 0xf2efe8, roughness: 0.95 });
  const penMat = new THREE.MeshPhysicalMaterial({ color: 0x15171c, metalness: 0.8, roughness: 0.25, clearcoat: 1 });
  const RB = (w, h, d, r) => new RoundedBoxGeometry(w, h, d, 4, r);
  const laptop = (x, y, z, ry, grey) => {
    const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; deco.add(g);
    shadow(x, y, z, 0.44, 0.36);
    const body = grey ? spaceGrey : alu;
    add(RB(0.304, 0.0115, 0.213, 0.0045), body, 0, 0.0058, 0, 0, g);
    add(new THREE.PlaneGeometry(0.27, 0.1).rotateX(-Math.PI / 2), kbMat, 0, 0.0117, -0.035, 0, g);
    add(RB(0.12, 0.0006, 0.072, 0.0002), pad, 0, 0.0118, 0.06, 0, g);
    const lid = new THREE.Group(); lid.position.set(0, 0.011, -0.104); lid.rotation.x = -0.3; g.add(lid);
    add(RB(0.304, 0.207, 0.005, 0.002), body, 0, 0.1035, -0.0026, 0, lid);
    add(new THREE.PlaneGeometry(0.298, 0.2), bezel, 0, 0.1035, 0.0001, 0, lid);
    add(new THREE.PlaneGeometry(0.284, 0.178), grey ? screenB : screenA, 0, 0.106, 0.0003, 0, lid);
  };
  const ipad = (x, y, z, ry) => {
    shadow(x, y, z, 0.3, 0.24, 0.7);
    const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; deco.add(g);
    add(RB(0.179, 0.0064, 0.248, 0.003), spaceGrey, 0, 0.0032, 0, 0, g);
    add(new THREE.PlaneGeometry(0.172, 0.241).rotateX(-Math.PI / 2), bezel, 0, 0.00645, 0, 0, g);
    add(new THREE.PlaneGeometry(0.16, 0.228).rotateX(-Math.PI / 2), screenB, 0, 0.0065, 0, 0, g);
  };
  const notebook = (x, y, z, ry) => {
    shadow(x, y, z, 0.22, 0.28, 0.6);
    const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; deco.add(g);
    add(new THREE.BoxGeometry(0.148, 0.004, 0.21), cover, 0, 0.002, 0, 0, g);
    add(new THREE.BoxGeometry(0.142, 0.008, 0.204), paper, 0.002, 0.008, 0, 0, g);
    add(new THREE.BoxGeometry(0.148, 0.004, 0.21), cover, 0, 0.014, 0, 0, g);
    const pen = add(new THREE.CylinderGeometry(0.0045, 0.0045, 0.14, 12).rotateZ(Math.PI / 2), penMat, 0.1, 0.0045, 0.03, 0.35, g);
  };
  const juntas = (t) => {
    const y = t.y + 0.002; const axisZ = t.d >= t.w; const L = Math.max(t.w, t.d); const half = Math.min(t.w, t.d) / 2;
    const n = Math.max(2, Math.round(L / 0.8));
    for (let i = 0; i < n; i++) {
      const a = (i + 0.5) * (L / n) - L / 2;
      for (const s of [1, -1]) {
        const k = i * 2 + (s > 0 ? 0 : 1);
        const P = (along, toCenter) => (axisZ ? [t.x + s * (half - toCenter), t.z + along] : [t.x + along, t.z + s * (half - toCenter)]);
        const ry = axisZ ? (s > 0 ? Math.PI / 2 : -Math.PI / 2) : (s > 0 ? 0 : Math.PI); // frente hacia la persona
        let [x, z] = P(a, 0.22);
        if (k % 3 === 1) ipad(x, y, z, ry + 0.12); else laptop(x, y, z, ry, k % 2 === 1);
        [x, z] = P(a + 0.25, 0.16); notebook(x, y, z, ry - 0.15);
        [x, z] = P(a - 0.24, 0.12); glassSet(x, y, z);
      }
    }
  };

  for (const t of mesas) {
    if (t.juntas) { juntas(t); continue; }
    if (t.barra) continue;
    const y = t.y + 0.002;
    if (/calacatta|marm|mármol/i.test(t.mat) && !t.round) {
      const axisX = t.w >= t.d; const L = Math.max(t.w, t.d), S = Math.min(t.w, t.d);
      const n = Math.max(1, Math.round(L / 0.62)); const edge = S / 2 - 0.15;
      for (let i = 0; i < n; i++) { const a = (i + 0.5) * (L / n) - L / 2; setting(t, a, 1, axisX, edge); setting(t, a, -1, axisX, edge); }
      const conCarta = (nMesa++ % 2 === 0);
      if (L >= 1.1) (conCarta ? tent : qrStand)(axisX ? t.x + L / 2 - 0.06 : t.x, y, axisX ? t.z : t.z + L / 2 - 0.06, axisX ? -Math.PI / 2 : Math.PI);
      else (conCarta ? tent : qrStand)(axisX ? t.x + L / 2 - 0.05 : t.x + S / 2 - 0.05, y, axisX ? t.z + S / 2 - 0.05 : t.z + L / 2 - 0.05, 0.6);
    } else if (t.round && t.w > 0.8) {
      setting(t, 0, 1, true, t.d / 2 - 0.15); setting(t, 0, -1, true, t.d / 2 - 0.15);
    } else { // mesitas de lounge / sala: café y un postre
      drink('cafe', t.x + 0.1, y, t.z + 0.08, 0.4);
      const g = new THREE.Group(); g.position.set(t.x - 0.07, y, t.z - 0.05); deco.add(g); shadow(t.x - 0.07, y, t.z - 0.05, 0.3, 0.3); g.scale.setScalar(0.8); FOOD.postre(g);
    }
  }
  // barra: tres puestos del lado de las sillas altas + exhibición en el mesón de atrás
  for (const b of mesas.filter((m) => m.barra)) {
    const y = b.y + 0.002;
    if (b.isla) { for (let i = 0; i < 3; i++) { const z = b.z - b.d / 2 + (i + 0.5) * (b.d / 3); plateWithFood(b.x - b.w / 2 + 0.17, y, z, -Math.PI / 2); drink(DRINKS[i * 2 + 1], b.x - b.w / 2 + 0.3, y, z + 0.2, -Math.PI / 2); }
      const g = new THREE.Group(); g.position.set(b.x + 0.15, y, b.z); deco.add(g); shadow(b.x + 0.15, y, b.z, 0.3, 0.3); FOOD.frutas(g); qrStand(b.x + 0.2, y, b.z + 0.5, Math.PI / 2); }
    else { for (let i = 0; i < Math.floor(b.d / 0.35); i++) { const z = b.z - b.d / 2 + 0.2 + i * 0.35; const g = new THREE.Group(); g.position.set(b.x, y, z); deco.add(g); shadow(b.x, y, z, 0.3, 0.3); (i % 2 ? FOOD.panes : FOOD.postre)(g);
      drink(['jugo_naranja', 'jugo_fresa', 'jugo_lulo'][i % 3], b.x + 0.15, y, z + 0.12, 0); } }
  }
  console.log('Ambientación:', mesas.length, 'superficies,', deco.children.length, 'piezas');
} catch (e) { console.warn('Ambientación no cargada', e); }

// ---------- PERSONAS (RenderPeople, animadas) — parte de la capa Ambientación ----------
if (GEMELO) try {
  const gente = new THREE.Group(); gente.name = 'gente'; scene.add(gente); window.gente = gente; gente.visible = deco.visible;
  const PISO = 0.15;
  const cargar = (f) => new Promise((res, rej) => loader.load('model/gente/' + f, res, undefined, rej));
  const mixers = []; const caminantes = [];
  const sombra = (() => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(0,0,0,0.6)'); gr.addColorStop(0.5, 'rgba(0,0,0,0.25)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    return new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8, toneMapped: false }); })();
  const preparar = (gltf, enSitio) => {
    const root = gltf.scene;
    root.traverse((o) => { if (o.isMesh) { o.frustumCulled = false; o.material.envMapIntensity = 0.8; } });
    // escala real 1,75 m aprox. y pies en el piso
    const b = new THREE.Box3().setFromObject(root); const h = b.max.y - b.min.y; const k = h > 0.1 ? 1.74 / h : 1; root.scale.setScalar(k);
    const b2 = new THREE.Box3().setFromObject(root); root.position.y = -b2.min.y; root.position.x = -(b2.min.x + b2.max.x) / 2; root.position.z = -(b2.min.z + b2.max.z) / 2;
    const clip = gltf.animations[0];
    if (clip && enSitio) { // quitar el avance del hueso raíz: el desplazamiento lo da el recorrido
      const t = clip.tracks.find((tr) => tr.name.endsWith('.position'));
      if (t) { const v = t.values; const x0 = v[0], z0 = v[2]; for (let i = 0; i < v.length; i += 3) { v[i] = x0; v[i + 2] = z0; } }
    }
    const holder = new THREE.Group(); holder.add(root);
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.7).rotateX(-Math.PI / 2), sombra); sh.position.y = 0.004; holder.add(sh);
    if (clip) { const mx = new THREE.AnimationMixer(root); mx.clipAction(clip).play(); mixers.push(mx); }
    return holder;
  };
  const [nathan, sophia] = await Promise.all([cargar('rp_nathan_animated_003_walking.glb'), cargar('rp_sophia_animated_003_idling.glb')]);
  // Nathan camina por el pasillo junto al ventanal, ida y vuelta
  const n1 = preparar(nathan, true); gente.add(n1);
  caminantes.push({ obj: n1, a: new THREE.Vector3(8.2, PISO, -0.8), b: new THREE.Vector3(21.5, PISO, -0.8), v: 1.15, t: 0.15 });
  // Sophia de pie en la barra, mirando la isla
  const s1 = preparar(sophia, false); s1.position.set(22.85, PISO, -3.45); s1.rotation.y = Math.PI / 2; gente.add(s1);
  window.genteTick = (dt) => {
    if (!gente.visible) return;
    for (const m of mixers) m.update(dt);
    for (const c of caminantes) {
      const L = c.a.distanceTo(c.b); c.t = (c.t + (dt * c.v) / (2 * L)) % 1;
      const ida = c.t < 0.5; const f = ida ? c.t * 2 : 2 - c.t * 2;
      c.obj.position.lerpVectors(c.a, c.b, f);
      const d = ida ? c.b.clone().sub(c.a) : c.a.clone().sub(c.b);
      const target = Math.atan2(d.x, d.z); let diff = target - c.obj.rotation.y; diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      c.obj.rotation.y += diff * Math.min(1, dt * 4);
      c.obj.visible = c.obj.position.distanceTo(camera.position) > 1.6; // no atravesar la cámara
    }
  };
  console.log('Personas: 2 cargadas');
} catch (e) { console.warn('Personas no cargadas', e); }

// ---------- LUZ WEB (sin hornear): la luz sale del hueco de cada bala → haz hacia abajo → charco donde cae; tiras LED con resplandor ----------
const luzWeb = { glow: null, core: null, beam: null, pool: null };
if (GEMELO) try {
  const [L, B, AROS] = await Promise.all(['data/luminarias_todas.json', 'data/balas.json', 'data/aros.json'].map((u) => fetch(u).then((r) => r.json())));
  // bala LED empotrada HLF (familia HLF-BALA LED EMPOTRADA): aro blanco Ø100, reflector gris escalonado hundido, lámpara al fondo
  const balaTex = (() => { const N = 256, c = document.createElement('canvas'); c.width = c.height = N; const g = c.getContext('2d'); const R = N / 2;
    const ring = (r0, r1, col) => { g.beginPath(); g.arc(R, R, r1 * R, 0, 7); g.arc(R, R, r0 * R, 0, 7, true); g.fillStyle = col; g.fill(); };
    ring(0.6, 1.0, '#f2f1ee'); // aro blanco
    const gr = g.createRadialGradient(R, R, 0.6 * R, R, R, R); gr.addColorStop(0, 'rgba(0,0,0,0.18)'); gr.addColorStop(0.15, 'rgba(0,0,0,0)'); gr.addColorStop(0.9, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,0.25)');
    g.fillStyle = gr; g.beginPath(); g.arc(R, R, R, 0, 7); g.fill();
    [[0.5, 0.6, '#8b8a87'], [0.46, 0.5, '#5d5c5a'], [0.38, 0.46, '#a3a19d'], [0.34, 0.38, '#4d4c4a'], [0.27, 0.34, '#8f8d89'], [0.22, 0.27, '#3c3b3a']].forEach(([a, b, col]) => ring(a, b, col));
    const lamp = g.createRadialGradient(R, R, 0, R, R, 0.22 * R); lamp.addColorStop(0, '#fff8ea'); lamp.addColorStop(0.6, '#ffe2b8'); lamp.addColorStop(1, '#b89a72');
    g.fillStyle = lamp; g.beginPath(); g.arc(R, R, 0.22 * R, 0, 7); g.fill();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; })();
  const balaMat = new THREE.MeshBasicMaterial({ map: balaTex, color: 0xd9d6d0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
  const balaGeo = new THREE.CircleGeometry(0.055, 48).rotateX(Math.PI / 2);
  const aroY = (x, z, y) => { const a = AROS.find((q) => Math.abs(q[0] - x) < 0.02 && Math.abs(q[2] - z) < 0.02); return a ? Math.min(a[3], y) : y; };
  const radial = (stops) => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); stops.forEach(([o, a]) => gr.addColorStop(o, `rgba(255,214,160,${a})`)); g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; };
  const vert = (() => { const c = document.createElement('canvas'); c.width = 4; c.height = 128; const g = c.getContext('2d');
    const gr = g.createLinearGradient(0, 0, 0, 128); gr.addColorStop(0, 'rgba(255,220,170,1)'); gr.addColorStop(0.25, 'rgba(255,214,160,0.45)'); gr.addColorStop(1, 'rgba(255,214,160,0)'); g.fillStyle = gr; g.fillRect(0, 0, 4, 128);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.flipY = true; return t; })();
  const addMat = (o) => Object.assign(new THREE.MeshBasicMaterial({ blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false, side: THREE.DoubleSide }), o);
  luzWeb.glow = new THREE.SpriteMaterial({ map: radial([[0, 1], [0.12, 0.85], [0.35, 0.25], [1, 0]]), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.45, toneMapped: false });
  luzWeb.core = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.86, 0.66).multiplyScalar(6), toneMapped: false, side: THREE.DoubleSide });
  luzWeb.beam = new THREE.ShaderMaterial({
    uniforms: { uOp: { value: 0.035 }, uCol: { value: new THREE.Color(1.0, 0.84, 0.62) } },
    vertexShader: 'varying vec3 vN; varying vec3 vV; varying float vY; varying float vD; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); vD = length(mv.xyz); vY = uv.y; gl_Position = projectionMatrix*mv; }',
    fragmentShader: 'uniform float uOp; uniform vec3 uCol; varying vec3 vN; varying vec3 vV; varying float vY; varying float vD; void main(){ float near = smoothstep(1.2, 3.0, vD); float edge = pow(abs(dot(normalize(vN), normalize(vV))), 3.0); float fall = pow(vY, 1.6) * (1.0 - smoothstep(0.92, 1.0, vY)) + smoothstep(0.85, 1.0, vY) * 0.0; gl_FragColor = vec4(uCol * edge * fall * near * uOp, 1.0); }',
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
  });
  luzWeb.pool = addMat({ map: radial([[0, 0.8], [0.3, 0.5], [0.7, 0.12], [1, 0]]), opacity: 0.18, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
  const grp = new THREE.Group(); grp.name = 'luz_web'; scene.add(grp);
  const esBala = (x, y, z) => B.some((b) => Math.abs(b[0] - x) < 0.02 && Math.abs(b[2] - z) < 0.02 && Math.abs(b[1] - y) < 0.02);
  // tiras y luminarias de muebles: resplandor (las balas de cielo se tratan aparte)
  for (const [x, y, z, sx, sy, sz] of L) {
    continue; // muebles: luz ya horneada (sin resplandor web)
    const s = new THREE.Sprite(luzWeb.glow); s.position.set(x, y - 0.01, z);
    const k = Math.min(0.8, Math.max(0.14, Math.max(sx, sz) * 1.4 + 0.1)); s.scale.set(k, k, 1); grp.add(s);
  }
  const coreGeo = new THREE.CircleGeometry(0.011, 24).rotateX(Math.PI / 2); // mira hacia abajo
  const poolGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const ang = Math.tan(THREE.MathUtils.degToRad(20)); // apertura del haz
  for (const [x, y, z, ys] of B) {
    const yA = aroY(x, z, y) - 0.003;
    add3(new THREE.Mesh(balaGeo, balaMat), x, yA, z);
    add3(new THREE.Mesh(coreGeo, luzWeb.core), x, yA - 0.0005, z);
    const s = new THREE.Sprite(luzWeb.glow); s.position.set(x, y - 0.03, z); s.scale.set(0.12, 0.12, 1); grp.add(s);
    if (ys == null) continue;
    const h = y - ys, r = 0.04 + h * ang;
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.05, r * 1.25, h, 32, 1, true), luzWeb.beam); add3(beam, x, ys + h / 2, z); beam.renderOrder = 4;
    if (false) { const pool = new THREE.Mesh(poolGeo, luzWeb.pool); add3(pool, x, ys + 0.003, z); pool.scale.set(r * 3.2, 1, r * 3.2); pool.renderOrder = 3; }
  }
  function add3(m, x, y, z) { m.position.set(x, y, z); grp.add(m); return m; }
  console.log('Luz web:', B.length, 'balas con haz y charco,', L.length - B.length, 'luminarias de mueble');
} catch (e) { console.warn('Luz web no cargada', e); }
window.setLuzWeb = (night) => { if (luzWeb.glow) { luzWeb.glow.opacity = night ? 0.8 : 0.45; luzWeb.beam.uniforms.uOp.value = night ? 0.06 : 0.035; luzWeb.pool.opacity = night ? 0.32 : 0.18; } };

const box = new THREE.Box3().setFromObject(model);
sun.position.set(box.min.x - 15, 28, box.max.z + 18);
sun.target.position.copy(box.getCenter(new THREE.Vector3()));

if (GEMELO && $('modeDeco')) { $('modeDeco').hidden = false; $('modeDeco').onclick = () => { deco.visible = !deco.visible; if (window.gente) window.gente.visible = deco.visible; $('modeDeco').classList.toggle('on', deco.visible); }; }
// Compilar los sombreadores ANTES de quitar la pantalla de carga (si no, se congela ~20 s en "100 %")
$('loadtxt').textContent = 'Preparando la escena…';
try { await renderer.compileAsync(scene, camera); } catch (e) { console.warn('compileAsync', e); }
$('loadtxt').textContent = 'Listo';
window.__primerCuadro = () => { $('loader').classList.add('done'); window.__primerCuadro = null; };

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
/* ---------- touch & pointer controls ---------- */
const activePointers = new Map();
let pinchStartDist = 0;
let pinchStartFov = 56;
let touchStartX = 0, touchStartY = 0, touchStartTime = 0;
let totalDragMoved = 0;
let lastDragX = 0, lastDragY = 0;

let helpTimeout = null;
function showHelpToast() {
  const h = $('walkHelp');
  if (!h) return;
  h.classList.remove('faded');
  if (helpTimeout) clearTimeout(helpTimeout);
  helpTimeout = setTimeout(() => h.classList.add('faded'), 5500);
}
function hideHelpToastDelayed() {
  if (helpTimeout) clearTimeout(helpTimeout);
  helpTimeout = setTimeout(() => $('walkHelp')?.classList.add('faded'), 1200);
}
showHelpToast();

canvas.addEventListener('pointerdown', (e) => {
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}

  if (activePointers.size === 1) {
    dragging = true;
    totalDragMoved = 0;
    lastDragX = e.clientX;
    lastDragY = e.clientY;
    touchStartX = e.clientX;
    touchStartY = e.clientY;
    touchStartTime = performance.now();
    hideHelpToastDelayed();
  } else if (activePointers.size === 2) {
    dragging = false;
    const pts = Array.from(activePointers.values());
    pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    pinchStartFov = camera.fov;
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (!activePointers.has(e.pointerId)) return;
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  // Pellizcar para zoom / FOV en táctil
  if (activePointers.size === 2) {
    const pts = Array.from(activePointers.values());
    const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    if (pinchStartDist > 0) {
      const delta = dist - pinchStartDist;
      camera.fov = THREE.MathUtils.clamp(pinchStartFov - delta * 0.08, 35, 75);
      camera.updateProjectionMatrix();
    }
    return;
  }

  if (!dragging) {
    const now = performance.now();
    if (now - hoverT > 40 && !MOBILE) { hoverT = now; updateRing(e.clientX, e.clientY); }
    return;
  }

  const dx = e.clientX - lastDragX, dy = e.clientY - lastDragY;
  lastDragX = e.clientX; lastDragY = e.clientY;
  totalDragMoved += Math.abs(dx) + Math.abs(dy);
  yawT -= dx * 0.0032;
  pitchT -= dy * 0.0032;
  pitchT = Math.max(-1.2, Math.min(1.2, pitchT));
  tween = null;
  $('ring').classList.remove('on');
});

function handlePointerEnd(e) {
  activePointers.delete(e.pointerId);
  try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}

  if (activePointers.size === 0) {
    const wasDragging = dragging;
    dragging = false;
    pinchStartDist = 0;

    const touchDuration = performance.now() - touchStartTime;
    const swipeDx = e.clientX - touchStartX;
    const swipeDy = e.clientY - touchStartY;

    // Deslizar horizontalmente en modo recorrido para cambiar de espacio
    if (mode === 'tour' && touchDuration < 320 && Math.abs(swipeDx) > 55 && Math.abs(swipeDy) < 55) {
      if (swipeDx < 0) {
        go(cur + 1);
      } else {
        go(cur - 1);
      }
      return;
    }

    // Toque / clic sin arrastre
    if (totalDragMoved < 8) {
      const h = castAt(e.clientX, e.clientY);
      if (mode === 'edit') { if (h) pick(e); return; }
      if (isFloor(h)) { walkTo(h.point); return; }
      const through = passThrough();
      if (through) walkTo(through);
    }
  } else if (activePointers.size === 1) {
    const remaining = activePointers.values().next().value;
    lastDragX = remaining.x;
    lastDragY = remaining.y;
    dragging = true;
  }
}

canvas.addEventListener('pointerup', handlePointerEnd);
canvas.addEventListener('pointercancel', handlePointerEnd);
function passThrough() {
  const hits = hoverRay.intersectObjects(pickables, false).filter((x) => x.object.visible);
  for (let i = 0; i < hits.length; i++) {
    const hx = hits[i];
    if (isFloor(hx)) return hx.point;
    if (hx.distance > 14) break;
    // un panel es delgado si la siguiente superficie esta a menos de 12 cm (su otra cara)
    const next = hits[i + 1];
    const thin = /vidrio|glass/i.test(hx.object.material.name) || (next && next.distance - hx.distance < 0.12);
    if (!thin) {
      // muro grueso: caminar hasta 60 cm antes del muro, sobre el piso
      const p = hx.point.clone().addScaledVector(hoverRay.ray.direction, -0.6);
      p.y = camera.position.y - EYE;
      return camera.position.distanceTo(p) > 0.5 ? p : null;
    }
    if (next && /vidrio|glass/i.test(hx.object.material.name) === false) i++; // saltar la otra cara
  }
  // sin piso a la vista: avanzar 2,5 m en esa direccion a la altura actual
  const d = hoverRay.ray.direction.clone(); d.y = 0; d.normalize();
  const p = camera.position.clone().addScaledVector(d, 2.5); p.y = camera.position.y - EYE;
  return p;
}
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
  const dotsEl = $('dots');
  if (dotsEl) {
    [...dotsEl.children].forEach((b, k) => b.classList.toggle('on', k === cur));
    if (dotsEl.children[cur]) {
      dotsEl.children[cur].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }
  setEnv(v.interior);
}
/* ---------- día / noche ---------- */
let isNight = false, isInterior = false;
// ---------- PANEL DE AJUSTES (luz, color, reflejos y filtros en vivo) ----------
const AJ_DEF = { exp: 1, bake: 1, sat: 0.95, contrast: 0.16, lift: 0, warm: 0.03, refl: 1, lamps: 0.6, bloom: 0.6, vig: 0.14 };
const AJ_PRESETS = {
  'Sin neblina': { ...AJ_DEF },
  'Premium cálido': { exp: 1.05, bake: 1, sat: 0.9, contrast: 0.2, lift: 0, warm: 0.07, refl: 0.9, lamps: 0.9, bloom: 0.8, vig: 0.22 },
  'Brillante (Bear)': { exp: 1.2, bake: 1.1, sat: 0.95, contrast: 0.1, lift: 0, warm: 0.03, refl: 1, lamps: 0.5, bloom: 0.5, vig: 0.06 },
  'Editorial': { exp: 1, bake: 1, sat: 0.72, contrast: 0.22, lift: 0.01, warm: 0.03, refl: 0.8, lamps: 0.5, bloom: 0.4, vig: 0.26 },
  'Nítido frío': { exp: 1.05, bake: 1, sat: 0.9, contrast: 0.24, lift: -0.02, warm: -0.03, refl: 1.1, lamps: 0.3, bloom: 0.3, vig: 0.1 },
  'Noche íntima': { exp: 0.85, bake: 0.9, sat: 1, contrast: 0.22, lift: 0, warm: 0.08, refl: 0.7, lamps: 1.4, bloom: 1.2, vig: 0.3 },
};
const AJ_CTRL = [
  ['exp', 'Exposición (iluminación general)', 0.4, 2, 0.01],
  ['bake', 'Luz horneada (paredes, pisos, muebles)', 0.4, 2, 0.01],
  ['sat', 'Saturación', 0, 1.6, 0.01],
  ['contrast', 'Contraste', -0.2, 0.6, 0.01],
  ['lift', 'Neblina / negros (izq. = negros más limpios)', -0.06, 0.12, 0.002],
  ['warm', 'Temperatura (frío ↔ cálido)', -0.12, 0.15, 0.005],
  ['refl', 'Reflejos (vidrio, mármol, metal)', 0, 2.5, 0.01],
  ['lamps', 'Luminarias y haces de luz', 0, 2.5, 0.01],
  ['bloom', 'Resplandor de luces', 0, 2.5, 0.01],
  ['vig', 'Viñeta', 0, 0.6, 0.01],
];
let AJ = { ...AJ_DEF };
try { const g = JSON.parse(localStorage.getItem('hlf_ajustes') || 'null'); if (g) AJ = { ...AJ_DEF, ...g }; } catch (e) {}
const ajBase = {};
window.aplicarAjustes = () => {
  if (!GEMELO) return;
  if (ajBase.exp == null) return;
  renderer.toneMappingExposure = ajBase.exp * AJ.exp;
  bakeK.value = ajBase.bake * AJ.bake;
  scene.environmentIntensity = ajBase.env * AJ.refl;
  bloom.strength = ajBase.bloom * AJ.bloom;
  lampMats.forEach((m) => (m.emissiveIntensity = ajBase.lamp * AJ.lamps));
  if (luzWeb.beam) luzWeb.beam.uniforms.uOp.value = ajBase.beam * AJ.lamps;
  if (luzWeb.core) luzWeb.core.color.setRGB(1.0, 0.86, 0.66).multiplyScalar(6 * Math.max(0.2, AJ.lamps));
  const u = grade.uniforms; u.uSat.value = AJ.sat; u.uContrast.value = AJ.contrast; u.uLift.value = AJ.lift; u.uWarm.value = AJ.warm; u.uVig.value = AJ.vig;
};
window.capturarBaseAjustes = () => { ajBase.exp = renderer.toneMappingExposure; ajBase.bake = bakeK.value; ajBase.env = scene.environmentIntensity; ajBase.bloom = bloom.strength;
  ajBase.lamp = isNight ? 14 : 7; ajBase.beam = luzWeb.beam ? luzWeb.beam.uniforms.uOp.value : 0; window.aplicarAjustes(); };
if (GEMELO) {
  const st = document.createElement('style');
  st.textContent = `#ajPanel{position:fixed;z-index:25;top:86px;left:16px;width:min(330px,calc(100vw - 32px));max-height:calc(100vh - 190px);overflow:auto;padding:14px 16px;border-radius:8px;background:rgba(0,20,40,.92);border:1px solid rgba(200,170,120,.35);color:#f3eee6;font:13px Manrope,sans-serif;backdrop-filter:blur(8px)}
  #ajPanel h3{margin:0 0 8px;font-size:15px;font-weight:600;color:#d9b97c}#ajPanel label{display:block;margin:9px 0 2px;font-size:12px;opacity:.9}#ajPanel input[type=range]{width:100%;accent-color:#d9b97c}
  #ajPanel .pre{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 6px}#ajPanel .pre button,#ajPanel .row button{background:rgba(217,185,124,.15);border:1px solid rgba(217,185,124,.45);color:#f3eee6;border-radius:5px;padding:5px 8px;font:12px Manrope,sans-serif;cursor:pointer}
  #ajPanel .pre button:hover{background:rgba(217,185,124,.35)}#ajPanel .v{float:right;opacity:.7}#ajPanel .row{display:flex;gap:8px;margin-top:12px}`;
  document.head.appendChild(st);
  const btn = document.createElement('button'); btn.id = 'modeAjustes'; btn.textContent = 'Ajustes'; btn.title = 'Luz, color, reflejos y filtros';
  $('modeEdit').parentNode.insertBefore(btn, $('modeEdit'));
  const pn = document.createElement('div'); pn.id = 'ajPanel'; pn.hidden = true;
  pn.innerHTML = '<h3>Ajustes de imagen</h3><div style="font-size:12px;opacity:.75">Filtros</div><div class="pre">' + Object.keys(AJ_PRESETS).map((k) => `<button data-p="${k}">${k}</button>`).join('') + '</div>' +
    AJ_CTRL.map(([k, t, mn, mx, sp]) => `<label>${t}<span class="v" id="ajv_${k}"></span></label><input type="range" id="aj_${k}" min="${mn}" max="${mx}" step="${sp}">`).join('') +
    '<div class="row"><button id="ajReset">Restablecer</button><button id="ajClose">Cerrar</button></div>';
  document.body.appendChild(pn);
  const sync = () => { for (const [k] of AJ_CTRL) { $('aj_' + k).value = AJ[k]; $('ajv_' + k).textContent = (+AJ[k]).toFixed(2); } };
  const save = () => { try { localStorage.setItem('hlf_ajustes', JSON.stringify(AJ)); } catch (e) {} };
  for (const [k] of AJ_CTRL) $('aj_' + k).addEventListener('input', (e) => { AJ[k] = +e.target.value; $('ajv_' + k).textContent = AJ[k].toFixed(2); window.aplicarAjustes(); save(); });
  pn.querySelectorAll('.pre button').forEach((b) => (b.onclick = () => { AJ = { ...AJ_PRESETS[b.dataset.p] }; sync(); window.aplicarAjustes(); save(); }));
  $('ajReset').onclick = () => { AJ = { ...AJ_DEF }; sync(); window.aplicarAjustes(); save(); };
  $('ajClose').onclick = () => { pn.hidden = true; btn.classList.remove('on'); };
  btn.onclick = () => { pn.hidden = !pn.hidden; btn.classList.toggle('on', !pn.hidden); };
  sync();
}

const nightPool = [];
for (let i = 0; i < 14; i++) {
  const l = new THREE.PointLight(0xffc98a, 0, 7, 2);
  l.castShadow = false; scene.add(l); nightPool.push(l);
}
const fixturePts = [...fixtures.ceiling, ...fixtures.lamps].map((p) => new THREE.Vector3(...p));
const extPts = fixtures.exterior.map((p) => new THREE.Vector3(...p));
let lastPoolPos = new THREE.Vector3(1e9, 0, 0);
function updateNightPool(force) {
  if (BAKED) return;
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
  if (BAKED) {
    // la luz difusa (directa + rebotes + sombras) viene horneada; el entorno solo aporta reflejos
    applyBake(isNight);
    sun.intensity = 0; hemi.intensity = 0;
    scene.background = isNight ? (nightTex || skyTex) : skyTex;
    scene.backgroundIntensity = isNight ? 0.5 : 1.0;
    scene.environment = interior ? envInterior : (isNight ? (envNight || envSky) : envSky);
    scene.environmentIntensity = isNight ? 0.12 : (interior ? 0.35 : 0.5);
    renderer.toneMappingExposure = isNight ? 0.5 : 0.9;
    lampMats.forEach((m) => (m.emissiveIntensity = isNight ? 14 : 7)); window.setLuzWeb && window.setLuzWeb(isNight);
    bloom.strength = isNight ? 0.45 : 0.15;
    nightPool.forEach((l) => (l.intensity = 0));
    window.capturarBaseAjustes && window.capturarBaseAjustes();
    return;
  }
  if (isNight) {
    scene.background = nightTex || skyTex; scene.backgroundIntensity = 0.6;
    scene.environment = interior ? envInterior : (envNight || envSky);
    scene.environmentIntensity = interior ? 0.18 : 0.35;
    sun.intensity = 0; hemi.intensity = 0.04;
    renderer.toneMappingExposure = interior ? 0.95 : 1.2;
    lampMats.forEach((m) => (m.emissiveIntensity = 3.5));
    bloom.strength = 0.3;
  } else {
    scene.background = skyTex; scene.backgroundIntensity = 1.0;
    scene.environment = interior ? envInterior : envSky;
    scene.environmentIntensity = interior ? 0.16 : 0.7;
    sun.intensity = 2.4; hemi.intensity = interior ? 0.9 : 0.2;
    renderer.toneMappingExposure = interior ? 0.8 : 0.85;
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
async function setNight(n) {
  isNight = n;
  $('dayBtn').classList.toggle('on', !n); $('nightBtn').classList.toggle('on', n);
  if (n) await ensureNightEnv();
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
if (qs.has("debug")) window.__dbg = { scene, camera, THREE };
go(Math.max(0, (+qs.get('v') || 1) - 1), true);
if (qs.has('noche')) setNight(true);
// cámara libre para revisión: ?cam=x,y,z,tx,ty,tz
if (qs.get('cam')) { const c = qs.get('cam').split(',').map(Number); const p = new THREE.Vector3(c[0], c[1], c[2]); const a = lookAngles(p, new THREE.Vector3(c[3], c[4], c[5])); camera.position.copy(p); yaw = yawT = a.yaw; pitch = pitchT = a.pitch; updateEnvByPosition(p); }

/* ---------- virtual joystick (mobile) ---------- */
const joystickMove = { x: 0, y: 0 };
let joyPointerId = null;
const joystickZone = $('joystickZone');
const joystickBase = $('joystickBase');
const joystickThumb = $('joystickThumb');

if (joystickZone) {
  joystickZone.addEventListener('pointerdown', (e) => {
    joyPointerId = e.pointerId;
    try { joystickZone.setPointerCapture(e.pointerId); } catch (_) {}
    updateJoystick(e);
  });
  joystickZone.addEventListener('pointermove', (e) => {
    if (e.pointerId === joyPointerId) updateJoystick(e);
  });
  const endJoystick = (e) => {
    if (e.pointerId === joyPointerId) {
      joyPointerId = null;
      try { joystickZone.releasePointerCapture(e.pointerId); } catch (_) {}
      joystickMove.x = 0;
      joystickMove.y = 0;
      if (joystickThumb) joystickThumb.style.transform = 'translate(0px, 0px)';
    }
  };
  joystickZone.addEventListener('pointerup', endJoystick);
  joystickZone.addEventListener('pointercancel', endJoystick);

  function updateJoystick(e) {
    if (!joystickBase || !joystickThumb) return;
    const rect = joystickBase.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    let dx = e.clientX - centerX;
    let dy = e.clientY - centerY;
    const maxRadius = rect.width * 0.38;
    const dist = Math.hypot(dx, dy);
    if (dist > maxRadius) {
      dx = (dx / dist) * maxRadius;
      dy = (dy / dist) * maxRadius;
    }
    joystickThumb.style.transform = `translate(${dx}px, ${dy}px)`;
    joystickMove.x = dx / maxRadius;
    joystickMove.y = dy / maxRadius;
  }
}

/* ---------- fullscreen button ---------- */
const fsBtn = $('btnFullscreen');
if (fsBtn) {
  fsBtn.onclick = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  };
  document.addEventListener('fullscreenchange', () => {
    fsBtn.classList.toggle('on', !!document.fullscreenElement);
  });
}

/* ---------- modes ---------- */
function setMode(m) {
  mode = m;
  ['modeTour', 'modeWalk', 'modeEdit'].forEach((id) => $(id)?.classList.toggle('on', id === 'mode' + m[0].toUpperCase() + m.slice(1)));

  if (joystickZone) joystickZone.hidden = !(MOBILE && m === 'walk');

  $('walkHelp').innerHTML = m === 'walk'
    ? (MOBILE
        ? 'Usa el <b>joystick</b> para caminar · Arrastra para mirar'
        : '<b>W A S D</b> o flechas para caminar · <b>Shift</b> más rápido · Arrastra para mirar')
    : m === 'edit'
      ? (MOBILE ? 'Toca una superficie para elegir su material' : 'Clic en una superficie para elegir su material')
      : (MOBILE
          ? 'Desliza para cambiar de vista · Toca el piso para caminar'
          : 'Clic en el <b>círculo</b> del piso para caminar · Arrastra para mirar · Clic en una superficie para cambiar su material');

  showHelpToast();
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
  const set = new Set(selected.material.userData.siblings || [selected.material]);
  return pickables.filter((o) => set.has(o.material));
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
  url = url.replace(/\.jpg$/i, '.webp');
  if (texCache.has(url)) return texCache.get(url);
  const t = texLoader.load(url);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = Math.min(PERF.aniso, renderer.capabilities.getMaxAnisotropy());
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  texCache.set(url, t);
  return t;
}
function libMaterial(item) {
  const m = new THREE.MeshPhysicalMaterial({
    name: item.name,
    map: tex(`lib/${item.id}/diff.webp`, true),
    normalMap: tex(`lib/${item.id}/nor.webp`),
    roughnessMap: tex(`lib/${item.id}/rough.webp`),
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
  b.innerHTML = `<img loading="lazy" src="lib/${item.id}/diff.webp" alt=""><span>${item.name}</span>`;
  b.onclick = () => {
    const list = targets(); if (!list.length) return;
    const m = libMaterial(item);
    // conserva la luz horneada de cada pieza: el material nuevo solo cambia color/relieve/brillo
    if (BAKED && list.some((o) => o.userData.bakeDay)) bakeify(m);
    for (const o of list) { boxUV(o); o.material = m; }
    selected.material = list[0].material;
    $('tile').value = m.userData.tile; $('rough').value = 1; $('metal').value = m.metalness; $('tint').value = '#ffffff';
    $('matName').textContent = item.name;
    [...$('library').children].forEach((x) => x.classList.toggle('sel', x === b));
    $('matInfo').textContent = `${list.length} objeto(s) · PBR ${item.id}`;
  };
  $('library').appendChild(b);
});
const sibs = () => (selected ? (selected.material.userData.siblings || [selected.material]) : []);$('rough').oninput = (e) => sibs().forEach((m) => (m.roughness = +e.target.value));$('metal').oninput = (e) => sibs().forEach((m) => (m.metalness = +e.target.value));$('tint').oninput = (e) => sibs().forEach((m) => m.color.set(e.target.value));$('tile').oninput = (e) => sibs().forEach((m) => { if (m.userData.libId) { m.userData.tile = +e.target.value; setTile(m, +e.target.value); } });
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
    const nor = tex(`lib/${rule.set}/nor.webp`), rgh = tex(`lib/${rule.set}/rough.webp`);
    const nT = nor.clone(), rT = rgh.clone();
    for (const t of [nT, rT]) { t.channel = 2; t.repeat.set(1 / rule.tile, 1 / rule.tile); }
    if (rule.n > 0) { m.normalMap = nT; m.normalScale = new THREE.Vector2(rule.n, rule.n); }
    m.roughnessMap = rT; m.roughness = Math.max(rule.rough[1], 0.05);
    if (rule.sheen && m.isMeshPhysicalMaterial) { m.sheen = 0.6; m.sheenRoughness = 0.5; m.sheenColor = new THREE.Color(0xffffff); }
    m.needsUpdate = true;
  }
}
applyDetails();
// Texturas de alta calidad: las maderas, cueros, telas y concreto de SketchUp (512 px, sin relieve) se
// reemplazan por PBR 2K reales (color + normal + rugosidad) TEÑIDAS al color promedio del material de SketchUp.
// su = color de SketchUp, w = tamaño de la textura de SketchUp en m (escala de sus UV), set/P = PBR y su tamaño real.
const HQ_DESACTIVADO = [
  { re: /walnut/i, su: [111, 83, 55], w: 3.0, set: 'wood_floor', P: 2.0, ph: [128, 96, 66], rough: 0.55, coat: 0.25 },
  { re: /^madera_1_1/i, su: [134, 105, 79], w: 1.0, set: 'kitchen_wood', P: 1.0, ph: [112, 93, 73], rough: 0.5, coat: 0.15 },
  { re: /wenge/i, su: [41, 41, 41], w: 1.5, set: 'dark_wood', P: 1.5, ph: [93, 42, 24], rough: 0.7 },
  { re: /veneer/i, su: [114, 95, 81], w: 1.2, set: 'kitchen_wood', P: 1.0, ph: [112, 93, 73], rough: 0.45, coat: 0.2 },
  { re: /leather_worn/i, su: [103, 67, 47], w: 1.0, set: 'brown_leather', P: 0.6, ph: [81, 45, 16], rough: 0.5, coat: 0.12 },
  { re: /couro/i, su: [82, 61, 44], w: 0.05, set: 'brown_leather', P: 0.6, ph: [81, 45, 16], rough: 0.5, coat: 0.12 },
  { re: /fabric_04/i, su: [121, 114, 105], w: 1.0, set: 'fabric_pattern_05', P: 0.3, ph: [144, 147, 126], rough: 0.92, sheen: 0.6 },
  { re: /fabric_47/i, su: [75, 71, 67], w: 0.7, set: 'fabric_pattern_05', P: 0.3, ph: [144, 147, 126], rough: 0.92, sheen: 0.6 },
  { re: /fabric_15/i, su: [150, 139, 128], w: 0.5, set: 'fabric_pattern_05', P: 0.3, ph: [144, 147, 126], rough: 0.92, sheen: 0.6 },
  { re: /fabric_20/i, su: [179, 169, 157], w: 0.5, set: 'fabric_pattern_05', P: 0.3, ph: [144, 147, 126], rough: 0.92, sheen: 0.6 },
  { re: /plain_green_texture_2397/i, su: [82, 85, 67], w: 0.32, set: 'fabric_pattern_05', P: 0.3, ph: [144, 147, 126], rough: 0.9, sheen: 0.6 },
  { re: /plain_green_texture_2271/i, su: [129, 130, 112], w: 0.14, set: 'fabric_pattern_05', P: 0.3, ph: [144, 147, 126], rough: 0.9, sheen: 0.6 },
  { re: /plain_grey_chenille/i, su: [120, 122, 117], w: 0.28, set: 'fabric_pattern_05', P: 0.3, ph: [144, 147, 126], rough: 0.92, sheen: 0.7 },
  { re: /plain_orange/i, su: [98, 49, 25], w: 0.28, set: 'fabric_pattern_05', P: 0.3, ph: [144, 147, 126], rough: 0.9, sheen: 0.6 },
  { re: /concrete_simple/i, su: [125, 122, 120], w: 2.0, set: 'concrete_floor_02', P: 2.0, ph: [120, 110, 91], rough: 0.85 },
];
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
function applyHQ() {
  const res = MOBILE ? '' : '2k/';
  const done = new Set();
  for (const o of pickables) {
    const m = o.material; if (done.has(m)) continue;
    const r = null; if (!r) continue; // texturas originales de SketchUp: no se reemplazan
    done.add(m);
    const k = r.w / r.P; // UV de SketchUp → repeticiones de la textura PBR real
    const mk = (f, srgb) => { const t = tex('lib/' + r.set + '/' + res + f, srgb).clone(); t.repeat.set(k, k); return t; };
    m.map = mk('diff.webp', true); m.normalMap = mk('nor.webp'); m.roughnessMap = mk('rough.webp');
    const nsc = r.sheen ? 0.35 : 0.8; m.normalScale = new THREE.Vector2(nsc, nsc);
    m.color.setRGB(...[0, 1, 2].map((i) => Math.min(3, lin(r.su[i]) / Math.max(0.002, lin(r.ph[i])))), THREE.LinearSRGBColorSpace);
    m.roughness = 1; m.metalness = 0;
    if (m.isMeshPhysicalMaterial) {
      if (r.coat) { m.clearcoat = r.coat; m.clearcoatRoughness = 0.18; }
      if (r.sheen) { m.sheen = r.sheen; m.sheenRoughness = 0.45; m.sheenColor = new THREE.Color().setRGB(lin(r.su[0]), lin(r.su[1]), lin(r.su[2])); }
    }
    m.needsUpdate = true;
  }
  // mármoles y piedras pulidas: conservan su textura de SketchUp (alta resolución) con reflejo de pulido
  for (const o of pickables) {
    const m = o.material;
    if (/calacatta|neolith|travertino|marmol|dekton|porcelain/i.test(m.name) && !m.roughnessMap) { m.roughness = /travertino/i.test(m.name) ? 0.35 : 0.12; m.metalness = 0; if (m.isMeshPhysicalMaterial) { m.clearcoat = 0.6; m.clearcoatRoughness = 0.06; } m.needsUpdate = true; }
    if (/iron|pintura_negra|steel|alumin|gold|brass|champagne|metal/i.test(m.name) && !m.map) { m.metalness = /pintura/i.test(m.name) ? 0.2 : 0.85; m.roughness = /blurry|negra|iron/i.test(m.name) ? 0.42 : 0.25; m.needsUpdate = true; }
  }
}
applyHQ();
// cielo: en SketchUp se ve gris oscuro (cara volteada con el reverso gris del estilo), como en las vistas de la autora
for (const o of pickables) if (/pintura[_ ]sobre[_ ]las[_ ]nubes/i.test(o.material.name)) { o.material.color.set(0x4b4947); o.material.roughness = 0.9; }
// superficies mate (pinturas, cielos, telas, maderas sin barniz): sin brillo de espejo
for (const o of pickables) {
  const m = o.material;
  if (/calacatta|neolith|travertino|marmol|dekton|porcelain|vidrio|glass|iron|steel|alumin|gold|brass|champagne|metal|luz/i.test(m.name)) continue;
  if (m.roughness !== undefined) { m.roughness = Math.max(m.roughness, m.roughnessMap ? 0.85 : 0.7); m.metalness = 0; }
}

// piso del patio en piedra a escala real
boxUVInto(patio, 'uv', 2.5);
patio.material.map = tex('lib/concrete_floor_02/diff.webp', true).clone(); patio.material.normalMap = tex('lib/concrete_floor_02/nor.webp').clone(); patio.material.roughnessMap = tex('lib/concrete_floor_02/rough.webp').clone(); patio.material.needsUpdate = true;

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

let isTabVisible = !document.hidden;
document.addEventListener('visibilitychange', () => {
  isTabVisible = !document.hidden;
  if (isTabVisible) clock.start();
});

renderer.setAnimationLoop(() => {
  if (!isTabVisible) return;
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
    if (joystickMove.x !== 0 || joystickMove.y !== 0) {
      const jsp = 2.0 * dt;
      camera.position.addScaledVector(fwd, -joystickMove.y * jsp);
      camera.position.addScaledVector(right, joystickMove.x * jsp);
    }
    updateEnvByPosition(camera.position);
  }
  updateNightPool(false);
  if (tween) { yawT = yaw; pitchT = pitch; } else { const k = 1 - Math.exp(-dt * 9); yaw += (yawT - yaw) * k; pitch += (pitchT - pitch) * k; }
  camera.rotation.set(pitch, yaw, 0);

  windU.value += dt; if (window.genteTick) window.genteTick(dt);
  const useComposer = true; // siempre con etalonaje (filtros tipo render de arquitectura)
  if (useComposer) {
    composer.render();
    if (window.__primerCuadro) requestAnimationFrame(() => window.__primerCuadro && window.__primerCuadro());
  } else {
    renderer.render(scene, camera);
  }
});
addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h; camera.updateProjectionMatrix();
  renderer.setSize(w, h); composer.setSize(w, h);
  if (aoPass) aoPass.setSize(w, h);
});
