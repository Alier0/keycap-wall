import "./style.css";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { buildAnsi104, PITCH } from "./layout";
import { createStudioEnvironment } from "./studio";
import {
  createContactShadowMap,
  createKeycapMaterial,
  createLegendAtlas,
  createPBTGrainTextures,
} from "./materials";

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
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const maxAniso = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x08090c);
scene.environment = createStudioEnvironment(renderer);

// Strictly top-down OrthographicCamera: keycaps face the viewer straight on,
// with zero camera tilt, zero perspective skew, and pure translation panning.
const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 1, 100);
camera.up.set(0, 0, -1);

// Studio 3-point lighting rig
const keyLight = new THREE.DirectionalLight(0xfff7ec, 2.55);
keyLight.castShadow = true;
const shadowRes = isMobile ? 1024 : 2048;
keyLight.shadow.mapSize.set(shadowRes, shadowRes);
keyLight.shadow.bias = -0.0004;
keyLight.shadow.normalBias = 0.025;
keyLight.shadow.radius = 2.6;
keyLight.shadow.camera.near = 4;
keyLight.shadow.camera.far = 65;
scene.add(keyLight);
scene.add(keyLight.target);

const rimLight = new THREE.DirectionalLight(0xcbe0ff, 1.15);
scene.add(rimLight);
scene.add(rimLight.target);

const hemiLight = new THREE.HemisphereLight(0xd8e0ef, 0x0d0f15, 0.25);
scene.add(hemiLight);

// ANSI 104-key Cherry layout
const { keys, tileW, tileH, pad } = buildAnsi104();
const keySeeds = keys.map((_, i) => (((Math.sin(i * 127.1 + 311.7) * 43758.5453) % 1) + 1) % 1);

// Textures & Materials
const { normalMap, roughnessMap } = createPBTGrainTextures(maxAniso);
const legendAtlas = createLegendAtlas(keys, maxAniso);
const contactShadowMap = createContactShadowMap(keys, tileW, tileH, pad, maxAniso);
const keycapMaterial = createKeycapMaterial(legendAtlas, normalMap, roughnessMap);

// Dark matte anodized studio backplate underneath the wall
const plateMat = new THREE.MeshStandardMaterial({
  color: 0x101218,
  roughness: 0.78,
  metalness: 0.14,
  map: contactShadowMap,
  envMapIntensity: 0.55,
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
let camX = 7.8 * PITCH;
let camZ = 3.1 * PITCH;
let viewHeight = isMobile ? 21.0 : 18.0;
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
    camX = ((camX % tileW) + tileW) % tileW;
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

    // Update studio backplate to cover viewport with repeating contact shadows
    let nX = Math.ceil((halfW * 2.4) / tileW) + 2;
    if (nX % 2 === 1) nX++;
    let nZ = Math.ceil((halfH * 2.4) / tileH) + 2;
    if (nZ % 2 === 1) nZ++;
    const plateW = nX * tileW;
    const plateH = nZ * tileH;
    plateMesh.scale.set(plateW, 1, plateH);
    const snapX = Math.floor(camX / tileW) * tileW;
    const snapZ = Math.floor(camZ / tileH) * tileH;
    plateMesh.position.set(snapX, -0.015, snapZ);
    contactShadowMap.repeat.set(nX, nZ);
    contactShadowMap.offset.set(0, 0);

    // Move key shadow camera with viewport, snapped to shadow texels to prevent shimmer
    const shadowHalf = Math.max(halfW, halfH) * 1.15 + 3;
    const texelSize = (shadowHalf * 2) / shadowRes;
    const sx = Math.round(camX / texelSize) * texelSize;
    const sz = Math.round(camZ / texelSize) * texelSize;
    keyLight.position.set(sx - 15, 23, sz - 12);
    keyLight.target.position.set(sx, 0, sz);
    keyLight.shadow.camera.left = -shadowHalf;
    keyLight.shadow.camera.right = shadowHalf;
    keyLight.shadow.camera.top = shadowHalf;
    keyLight.shadow.camera.bottom = -shadowHalf;
    keyLight.shadow.camera.updateProjectionMatrix();

    rimLight.position.set(camX + 16, 13, camZ + 14);
    rimLight.target.position.set(camX, 0, camZ);

    // Populate visible keycap instances across wrapped tiles
    for (const b of bucketsByName.values()) b.count = 0;

    const cullW = halfW + 4.0;
    const cullH = halfH + 3.0;
    const minTx = Math.floor((camX - cullW) / tileW) - 1;
    const maxTx = Math.ceil((camX + cullW) / tileW) + 1;
    const minTz = Math.floor((camZ - cullH) / tileH) - 1;
    const maxTz = Math.ceil((camZ + cullH) / tileH) + 1;

    for (let tz = minTz; tz <= maxTz; tz++) {
      const baseZ = tz * tileH + pad;
      for (let tx = minTx; tx <= maxTx; tx++) {
        const baseX = tx * tileW + pad;
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          const wx = baseX + k.x * PITCH;
          const wz = baseZ + k.z * PITCH;
          if (
            Math.abs(wx - camX) > halfW + k.w * PITCH * 0.65 ||
            Math.abs(wz - camZ) > halfH + k.d * PITCH * 0.65
          ) {
            continue;
          }
          const b = keyBuckets[i];
          if (!b || b.count >= b.max) continue;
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

    renderer.render(scene, camera);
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
