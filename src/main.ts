import "./style.css";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { buildPacked104, PITCH } from "./layout";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { createStudioEnvironment } from "./studio";
import { createKeycapMaterial, createLegendAtlas, createPBTGrainTexture } from "./materials";

const canvas = document.getElementById("wall") as HTMLCanvasElement;
const statusEl = document.getElementById("status") as HTMLDivElement;

const isMobile =
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  Math.min(window.innerWidth, window.innerHeight) < 700;

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
  powerPreference: "high-performance",
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.75 : 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.55;
renderer.shadowMap.enabled = true;
// PCF honors shadow.radius, allowing a wider, softer penumbra
renderer.shadowMap.type = THREE.PCFShadowMap;

const maxAniso = Math.min(renderer.capabilities.getMaxAnisotropy(), 16);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x030304);
scene.environment = createStudioEnvironment(renderer);

// Strictly top-down OrthographicCamera: keycaps face the viewer straight on,
// with zero camera tilt, zero perspective skew, and pure translation panning.
const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 1, 100);
camera.up.set(0, 0, -1);

// Studio 3-point lighting rig
const keyLight = new THREE.DirectionalLight(0xfff8f0, 3.25);
keyLight.castShadow = true;
const shadowRes = isMobile ? 1024 : 2048;
keyLight.shadow.mapSize.set(shadowRes, shadowRes);
keyLight.shadow.bias = -0.0004;
keyLight.shadow.normalBias = 0.035;
keyLight.shadow.radius = isMobile ? 3.5 : 6.0;
keyLight.shadow.camera.near = 4;
keyLight.shadow.camera.far = 65;
scene.add(keyLight);
scene.add(keyLight.target);

const rimLight = new THREE.DirectionalLight(0xe8eeff, 0.48);
scene.add(rimLight);
scene.add(rimLight.target);

const hemiLight = new THREE.HemisphereLight(0xfffaf2, 0x171719, 0.18);
scene.add(hemiLight);

// ANSI 104-key Cherry layout
const { keys, tileH } = buildPacked104();
const keySeeds = keys.map((_, i) => (((Math.sin(i * 127.1 + 311.7) * 43758.5453) % 1) + 1) % 1);

// Textures & Materials
const grainTex = createPBTGrainTexture(maxAniso);
const legendAtlas = createLegendAtlas(keys, maxAniso);
const keycapMaterial = createKeycapMaterial(legendAtlas, grainTex);

// Dark matte anodized studio backplate underneath the wall
const plateMat = new THREE.MeshStandardMaterial({
  color: 0x040405,
  roughness: 0.95,
  metalness: 0.0,
  envMapIntensity: 0.15,
});
const plateGeo = new THREE.PlaneGeometry(1, 1);
plateGeo.rotateX(-Math.PI / 2);
const plateMesh = new THREE.Mesh(plateGeo, plateMat);
plateMesh.position.y = -0.015;
plateMesh.receiveShadow = true;
scene.add(plateMesh);

interface InstBucket {
  mesh: THREE.InstancedMesh;
  styleAttr: THREE.InstancedBufferAttribute;
  sizeAttr: THREE.InstancedBufferAttribute;
  styleArr: Float32Array;
  sizeArr: Float32Array;
  count: number;
  max: number;
}

const bucketsByName = new Map<string, InstBucket>();
const keyBuckets: (InstBucket | null)[] = new Array(keys.length).fill(null);

// Camera & interaction state
let camX = 8.0 * PITCH;
let camZ = 3.0 * PITCH;
let viewHeight = isMobile ? 15.0 : 13.5;
let targetViewHeight = viewHeight;
let velX = 0;
let velZ = 0;

const MIN_VIEW_H = 6.5;
const MAX_VIEW_H = 42.0;

// Pointer & touch handling (pan + inertia + pinch/wheel zoom)
const pointers = new Map<number, { x: number; y: number }>();
let lastPinchDist = 0;

const onPointerDown = (e: PointerEvent) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  canvas.classList.add("dragging");
  velX = 0;
  velZ = 0;
  if (pointers.size === 2) {
    const pts = Array.from(pointers.values());
    lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  }
};

const onPointerMove = (e: PointerEvent) => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  const cur = { x: e.clientX, y: e.clientY };

  if (pointers.size === 1) {
    const dx = cur.x - prev.x;
    const dy = cur.y - prev.y;
    const wpp = viewHeight / Math.max(window.innerHeight, 1);
    const moveX = -dx * wpp;
    const moveZ = -dy * wpp;
    camX += moveX;
    camZ += moveZ;
    velX = moveX * 52;
    velZ = moveZ * 52;
  } else if (pointers.size === 2) {
    pointers.set(e.pointerId, cur);
    const pts = Array.from(pointers.values());
    const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    if (lastPinchDist > 8 && dist > 8) {
      const scale = lastPinchDist / dist;
      targetViewHeight = Math.max(MIN_VIEW_H, Math.min(MAX_VIEW_H, targetViewHeight * scale));
    }
    lastPinchDist = dist;
    return;
  }

  pointers.set(e.pointerId, cur);
};

const onPointerUp = (e: PointerEvent) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) lastPinchDist = 0;
  if (pointers.size === 0) canvas.classList.remove("dragging");
};

const onWheel = (e: WheelEvent) => {
  e.preventDefault();
  targetViewHeight = Math.max(
    MIN_VIEW_H,
    Math.min(MAX_VIEW_H, targetViewHeight * Math.exp(e.deltaY * 0.0011))
  );
};

canvas.addEventListener("pointerdown", onPointerDown);
canvas.addEventListener("pointermove", onPointerMove);
canvas.addEventListener("pointerup", onPointerUp);
canvas.addEventListener("pointercancel", onPointerUp);
canvas.addEventListener("wheel", onWheel, { passive: false });

window.addEventListener("resize", () => {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.75 : 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
});

const dummyMat = new THREE.Matrix4();

// GTAO: screen-space ambient occlusion deepens the gaps between keys.
// Half-resolution on phones to stay smooth; disabled with ?ao=0 for debugging.
let composer: EffectComposer | null = null;
const aoEnabled = new URLSearchParams(location.search).get("ao") !== "0";
if (aoEnabled) {
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const rt = new THREE.WebGLRenderTarget(size.x, size.y, {
    type: THREE.HalfFloatType,
    samples: isMobile ? 2 : 4,
  });
  composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  const gtao = new GTAOPass(scene, camera, size.x, size.y);
  const aoScale = isMobile ? 0.5 : 0.75;
  gtao.setSize(Math.max(1, Math.floor(size.x * aoScale)), Math.max(1, Math.floor(size.y * aoScale)));
  gtao.updateGtaoMaterial({
    radius: 0.55,
    distanceExponent: 1.4,
    thickness: 1.0,
    scale: 1.1,
    samples: isMobile ? 12 : 16,
    screenSpaceRadius: false,
  });
  gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 3, normalPhi: 2, radius: isMobile ? 6 : 8, rings: 3, samples: 16 });
  gtao.pdRenderTarget.texture.minFilter = THREE.LinearFilter;
  gtao.pdRenderTarget.texture.magFilter = THREE.LinearFilter;
  gtao.blendIntensity = 0.85;
  composer.addPass(gtao);
  composer.addPass(new OutputPass());

  window.addEventListener("resize", () => {
    const s = renderer.getDrawingBufferSize(new THREE.Vector2());
    composer!.setSize(s.x, s.y);
    gtao.setSize(Math.max(1, Math.floor(s.x * aoScale)), Math.max(1, Math.floor(s.y * aoScale)));
  });
}

function startLoop() {
  let lastTime = performance.now();

  const animate = (now: number) => {
    requestAnimationFrame(animate);
    const dt = Math.min((now - lastTime) * 0.001, 0.05);
    lastTime = now;

    if (pointers.size === 0) {
      camX += velX * dt;
      camZ += velZ * dt;
      const damp = Math.exp(-dt * 5.8);
      velX *= damp;
      velZ *= damp;
    }

    viewHeight += (targetViewHeight - viewHeight) * (1 - Math.exp(-dt * 11));

    // Seamless pseudo-infinite wraparound
    camZ = ((camZ % tileH) + tileH) % tileH;

    const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
    const halfH = viewHeight * 0.5;
    const halfW = halfH * aspect;

    camera.left = -halfW;
    camera.right = halfW;
    camera.top = halfH;
    camera.bottom = -halfH;
    camera.position.set(camX, 36, camZ);
    camera.lookAt(camX, 0, camZ);
    camera.updateProjectionMatrix();

    // Dark plate underneath the wall, follows the camera
    plateMesh.scale.set(halfW * 3 + 8, 1, halfH * 3 + 8);
    plateMesh.position.set(camX, -0.02, camZ);

    // Move key shadow camera with viewport, snapped to shadow texels to prevent shimmer
    const shadowHalf = Math.max(halfW, halfH) * 1.15 + 3;
    const texelSize = (shadowHalf * 2) / shadowRes;
    const sx = Math.round(camX / texelSize) * texelSize;
    const sz = Math.round(camZ / texelSize) * texelSize;
    keyLight.position.set(sx - 11, 27, sz - 13);
    keyLight.target.position.set(sx, 0, sz);
    keyLight.shadow.camera.left = -shadowHalf;
    keyLight.shadow.camera.right = shadowHalf;
    keyLight.shadow.camera.top = shadowHalf;
    keyLight.shadow.camera.bottom = -shadowHalf;
    keyLight.shadow.camera.updateProjectionMatrix();

    rimLight.position.set(camX + 16, 13, camZ + 14);
    rimLight.target.position.set(camX, 0, camZ);

    // Populate visible keycap instances: each row repeats with its own period,
    // and the 6-row block repeats vertically.
    for (const b of bucketsByName.values()) b.count = 0;

    const minTz = Math.floor((camZ - halfH - 3.0) / tileH) - 1;
    const maxTz = Math.ceil((camZ + halfH + 3.0) / tileH) + 1;

    for (let tz = minTz; tz <= maxTz; tz++) {
      const baseZ = tz * tileH;
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const wz = baseZ + k.z;
        if (Math.abs(wz - camZ) > halfH + k.d * PITCH * 0.65) continue;
        const b = keyBuckets[i];
        if (!b) continue;
        const minKx = Math.floor((camX - halfW - 3.0 - k.x) / k.period) - 1;
        const maxKx = Math.ceil((camX + halfW + 3.0 - k.x) / k.period) + 1;
        for (let kx = minKx; kx <= maxKx; kx++) {
          const wx = k.x + kx * k.period;
          if (Math.abs(wx - camX) > halfW + k.w * PITCH * 0.65) continue;
          if (b.count >= b.max) continue;
          const idx = b.count++;
          dummyMat.makeTranslation(wx, 0, wz);
          b.mesh.setMatrixAt(idx, dummyMat);
          const s4 = idx * 4;
          b.styleArr[s4 + 0] = k.dark;
          b.styleArr[s4 + 1] = i % 16;
          b.styleArr[s4 + 2] = Math.floor(i / 16);
          b.styleArr[s4 + 3] = keySeeds[i];
          const s2 = idx * 2;
          b.sizeArr[s2 + 0] = k.w * PITCH - 0.095;
          b.sizeArr[s2 + 1] = k.d * PITCH - 0.095;
        }
      }
    }

    for (const b of bucketsByName.values()) {
      b.mesh.count = b.count;
      if (b.count > 0) {
        b.mesh.instanceMatrix.needsUpdate = true;
        b.styleAttr.needsUpdate = true;
        b.sizeAttr.needsUpdate = true;
      }
    }

    if (composer) composer.render();
    else renderer.render(scene, camera);
  };

  requestAnimationFrame(animate);
}

// Load leveled 16-mesh Cherry MX GLB
statusEl.textContent = "Загрузка 3D-кейкапов Cherry MX…";
statusEl.hidden = false;

const loader = new GLTFLoader();
const modelUrl = `${import.meta.env.BASE_URL}models/cherry-ansi.glb`;

loader.load(
  modelUrl,
  (gltf) => {
    const MAX_INST = 1400;
    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const geo = (obj.geometry as THREE.BufferGeometry).clone();
      const styleArr = new Float32Array(MAX_INST * 4);
      const sizeArr = new Float32Array(MAX_INST * 2);
      const styleAttr = new THREE.InstancedBufferAttribute(styleArr, 4);
      const sizeAttr = new THREE.InstancedBufferAttribute(sizeArr, 2);
      styleAttr.setUsage(THREE.DynamicDrawUsage);
      sizeAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute("aKeyStyle", styleAttr);
      geo.setAttribute("aKeySize", sizeAttr);

      const inst = new THREE.InstancedMesh(geo, keycapMaterial, MAX_INST);
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.castShadow = true;
      inst.receiveShadow = true;
      inst.frustumCulled = false;
      inst.count = 0;
      scene.add(inst);

      const normName = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "");
      bucketsByName.set(normName(obj.name), {
        mesh: inst,
        styleAttr,
        sizeAttr,
        styleArr,
        sizeArr,
        count: 0,
        max: MAX_INST,
      });
    });

    for (let i = 0; i < keys.length; i++) {
      keyBuckets[i] = bucketsByName.get(keys[i].meshName.replace(/[^a-zA-Z0-9_-]/g, "")) ?? null;
    }

    statusEl.hidden = true;
    startLoop();
  },
  undefined,
  (err) => {
    console.error(err);
    statusEl.textContent = "Не удалось загрузить 3D-модель кейкапов.";
  }
);
