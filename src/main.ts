import "./style.css";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { buildPacked104, PITCH } from "./layout";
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
// Still image: full native sharpness (iPhone is 3x). While the wall moves,
// a lower ratio is allowed, but never below 2x on a high-density phone,
// and never left reduced once motion stops.
const nativeDpr = () => window.devicePixelRatio || 1;
const idleDpr = () => Math.min(nativeDpr(), 3);
const motionFloor = () => Math.min(nativeDpr(), 2);
const motionDpr = () => Math.min(idleDpr(), Math.max(motionFloor(), isMobile ? 2 : idleDpr()));
let pixelRatio = idleDpr();
let highQualityPending = false;
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.25;
renderer.shadowMap.enabled = true;
// PCF honors shadow.radius, allowing a wider, softer penumbra
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const maxAniso = Math.min(renderer.capabilities.getMaxAnisotropy(), 16);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x030304);
scene.environment = createStudioEnvironment(renderer);

// Strictly top-down OrthographicCamera: keycaps face the viewer straight on,
// with zero camera tilt, zero perspective skew, and pure translation panning.
const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 1, 100);
camera.up.set(0, 0, -1);

// Studio 3-point lighting rig
const keyLight = new THREE.DirectionalLight(0xfffcf8, 2.70);
keyLight.castShadow = true;
const shadowRes = isMobile ? 2048 : 4096;
keyLight.shadow.mapSize.set(shadowRes, shadowRes);
keyLight.shadow.bias = -0.0004;
keyLight.shadow.normalBias = 0.022;
keyLight.shadow.radius = isMobile ? 4.5 : 6.5;
keyLight.shadow.camera.near = 4;
keyLight.shadow.camera.far = 65;
scene.add(keyLight);
scene.add(keyLight.target);

const rimLight = new THREE.DirectionalLight(0xe8eeff, 0.32);
scene.add(rimLight);
scene.add(rimLight.target);

const hemiLight = new THREE.HemisphereLight(0xfffcf8, 0x141518, 0.30);
scene.add(hemiLight);

// ANSI 104-key labels on a uniform DSA 1u grid
const { keys, tileH } = buildPacked104();
const keySeeds = keys.map((_, i) => (((Math.sin(i * 127.1 + 311.7) * 43758.5453) % 1) + 1) % 1);

// Textures & Materials
const grainTex = createPBTGrainTexture(maxAniso);
const legendAtlas = createLegendAtlas(keys, maxAniso, renderer.capabilities.maxTextureSize);
const keycapMaterial = createKeycapMaterial(legendAtlas, grainTex);

// Near-black non-reflective studio backplate so gaps between keycaps stay deep and crisp
const plateMat = new THREE.MeshBasicMaterial({
  color: 0x050506,
});
const plateGeo = new THREE.PlaneGeometry(1, 1);
plateGeo.rotateX(-Math.PI / 2);
const plateMesh = new THREE.Mesh(plateGeo, plateMat);
plateMesh.position.y = -0.015;
// No keycap shadows on the background. Keycaps still receive shadows themselves.
plateMesh.receiveShadow = false;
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
const initAspect = window.innerWidth / Math.max(window.innerHeight, 1);
const defaultCols = isMobile ? 4.25 : 9.0;
let viewHeight = Math.max(6.5, Math.min(42.0, (defaultCols * PITCH) / Math.max(initAspect, 0.35)));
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
  requestRender();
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
  requestRender();
};

const onPointerUp = (e: PointerEvent) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) lastPinchDist = 0;
  if (pointers.size === 0) canvas.classList.remove("dragging");
  requestRender();
};

const onWheel = (e: WheelEvent) => {
  e.preventDefault();
  targetViewHeight = Math.max(
    MIN_VIEW_H,
    Math.min(MAX_VIEW_H, targetViewHeight * Math.exp(e.deltaY * 0.0011))
  );
  requestRender();
};

canvas.addEventListener("pointerdown", onPointerDown);
canvas.addEventListener("pointermove", onPointerMove);
canvas.addEventListener("pointerup", onPointerUp);
canvas.addEventListener("pointercancel", onPointerUp);
canvas.addEventListener("wheel", onWheel, { passive: false });

window.addEventListener("resize", () => {
  const movingNow = pointers.size > 0 || velX !== 0 || velZ !== 0 || viewHeight !== targetViewHeight;
  pixelRatio = movingNow ? Math.max(motionFloor(), Math.min(pixelRatio, motionDpr())) : idleDpr();
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  lastCamX = NaN;
  requestRender();
});

const dummyMat = new THREE.Matrix4();

// Render on demand: the loop runs only while the wall is moving, zooming,
// or settling after a drag. When idle, no frames are drawn.
let loopRunning = false;
let loaded = false;
let lastFrame = 0;
let slowFrames = 0;
let fastFrames = 0;

function requestRender() {
  if (!loaded || loopRunning) return;
  loopRunning = true;
  lastFrame = performance.now();
  requestAnimationFrame(animate);
}

function setPixelRatio(next: number) {
  const clamped = Math.max(motionFloor(), Math.min(next, idleDpr()));
  if (Math.abs(clamped - pixelRatio) < 0.01) return;
  pixelRatio = clamped;
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  lastCamX = NaN;
}

function governQuality(frameMs: number, moving: boolean) {
  if (!moving || frameMs <= 0) return;
  // Less aggressive: only sustained slow frames lower the motion resolution,
  // and never below 2x on a high-density screen.
  if (frameMs > 28) {
    slowFrames++;
    fastFrames = 0;
    if (slowFrames >= 18 && pixelRatio > motionFloor() + 0.01) {
      setPixelRatio(pixelRatio - 0.25);
      slowFrames = 0;
    }
  } else if (frameMs < 16) {
    fastFrames++;
    slowFrames = 0;
    if (fastFrames >= 90 && pixelRatio < motionDpr() - 0.01) {
      setPixelRatio(pixelRatio + 0.25);
      fastFrames = 0;
    }
  } else {
    slowFrames = 0;
    fastFrames = 0;
  }
}

let lastCamX = NaN;
let lastCamZ = NaN;
let lastViewH = NaN;
let lastHalfW = NaN;
let lastHalfH = NaN;

function animate(now: number) {
  const frameMs = now - lastFrame;
  const dt = Math.min(frameMs * 0.001, 0.05);
  lastFrame = now;

  if (pointers.size === 0) {
    camX += velX * dt;
    camZ += velZ * dt;
    const damp = Math.exp(-dt * 5.8);
    velX *= damp;
    velZ *= damp;
    if (Math.hypot(velX, velZ) < 0.002) {
      velX = 0;
      velZ = 0;
    }
  }

  viewHeight += (targetViewHeight - viewHeight) * (1 - Math.exp(-dt * 11));
  if (Math.abs(targetViewHeight - viewHeight) < 0.002) viewHeight = targetViewHeight;

  // Seamless pseudo-infinite wraparound
  camZ = ((camZ % tileH) + tileH) % tileH;

  const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  const halfH = viewHeight * 0.5;
  const halfW = halfH * aspect;

  const moving =
    pointers.size > 0 ||
    velX !== 0 ||
    velZ !== 0 ||
    viewHeight !== targetViewHeight;

  // Two-tier resolution: lower while moving, full native resolution once still.
  if (moving) {
    if (pixelRatio > motionDpr() + 0.01) setPixelRatio(motionDpr());
    highQualityPending = true;
  } else if (highQualityPending || Math.abs(pixelRatio - idleDpr()) > 0.01) {
    setPixelRatio(idleDpr());
    highQualityPending = false;
  }

  // When still, snap the camera to whole device pixels so legends do not crawl.
  let drawX = camX;
  let drawZ = camZ;
  if (!moving) {
    const worldPerPx = viewHeight / Math.max(renderer.domElement.height, 1);
    drawX = Math.round(camX / worldPerPx) * worldPerPx;
    drawZ = Math.round(camZ / worldPerPx) * worldPerPx;
  }

  const changed =
    drawX !== lastCamX ||
    drawZ !== lastCamZ ||
    viewHeight !== lastViewH ||
    halfW !== lastHalfW ||
    halfH !== lastHalfH;

  if (changed) {
    camera.left = -halfW;
    camera.right = halfW;
    camera.top = halfH;
    camera.bottom = -halfH;
    camera.position.set(drawX, 36, drawZ);
    camera.lookAt(drawX, 0, drawZ);
    camera.updateProjectionMatrix();

    plateMesh.scale.set(halfW * 3 + 8, 1, halfH * 3 + 8);
    plateMesh.position.set(drawX, -0.02, drawZ);

    const shadowHalf = Math.max(halfW, halfH) * 1.15 + 3;
    const texelSize = (shadowHalf * 2) / shadowRes;
    const sx = Math.round(drawX / texelSize) * texelSize;
    const sz = Math.round(drawZ / texelSize) * texelSize;
    keyLight.position.set(sx - 17, 21, sz - 16);
    keyLight.target.position.set(sx, 0, sz);
    keyLight.shadow.camera.left = -shadowHalf;
    keyLight.shadow.camera.right = shadowHalf;
    keyLight.shadow.camera.top = shadowHalf;
    keyLight.shadow.camera.bottom = -shadowHalf;
    keyLight.shadow.camera.updateProjectionMatrix();

    rimLight.position.set(drawX + 16, 13, drawZ + 14);
    rimLight.target.position.set(drawX, 0, drawZ);

    for (const b of bucketsByName.values()) b.count = 0;

    const minTz = Math.floor((drawZ - halfH - 3.0) / tileH) - 1;
    const maxTz = Math.ceil((drawZ + halfH + 3.0) / tileH) + 1;

    for (let tz = minTz; tz <= maxTz; tz++) {
      const baseZ = tz * tileH;
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const wz = baseZ + k.z;
        if (Math.abs(wz - drawZ) > halfH + k.d * PITCH * 0.65) continue;
        const b = keyBuckets[i];
        if (!b) continue;
        const minKx = Math.floor((drawX - halfW - 3.0 - k.x) / k.period) - 1;
        const maxKx = Math.ceil((drawX + halfW + 3.0 - k.x) / k.period) + 1;
        for (let kx = minKx; kx <= maxKx; kx++) {
          const wx = k.x + kx * k.period;
          if (Math.abs(wx - drawX) > halfW + k.w * PITCH * 0.65) continue;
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
        for (const attr of [b.mesh.instanceMatrix, b.styleAttr, b.sizeAttr]) {
          attr.clearUpdateRanges();
          attr.addUpdateRange(0, b.count * attr.itemSize);
          attr.needsUpdate = true;
        }
      }
    }

    lastCamX = drawX;
    lastCamZ = drawZ;
    lastViewH = viewHeight;
    lastHalfW = halfW;
    lastHalfH = halfH;
    renderer.render(scene, camera);
  }

  governQuality(frameMs, moving);

  if (moving || pointers.size > 0) {
    requestAnimationFrame(animate);
  } else {
    loopRunning = false;
  }
}

// Load DSA 1u LOD
statusEl.textContent = "Загрузка 3D-кейкапов DSA…";
statusEl.hidden = false;

const loader = new GLTFLoader();
const modelUrl = `${import.meta.env.BASE_URL}models/dsa-1u-lod.glb`;

loader.load(
  modelUrl,
  (gltf) => {
    const MAX_INST = 4096;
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
    loaded = true;
    requestRender();
  },
  undefined,
  (err) => {
    console.error(err);
    statusEl.textContent = "Не удалось загрузить 3D-модель кейкапов.";
  }
);
