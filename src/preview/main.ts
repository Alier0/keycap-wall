import "../style.css";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RGBELoader } from "three/examples/jsm/loaders/RGBELoader.js";
import { buildPacked104, PITCH } from "../layout";
import { applyWallFadeShader, createWallFade, createCyclesMatchedKeycapMaterial, createInspectKeycapMaterial, createLegendAtlas } from "./materials";
import { createInspectMode, Placement } from "./inspect";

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

const nativeDpr = () => window.devicePixelRatio || 1;
const idleDpr = () => Math.min(nativeDpr(), 3);
const motionFloor = () => Math.min(nativeDpr(), 2);
const motionDpr = () => Math.min(idleDpr(), Math.max(motionFloor(), isMobile ? 2 : idleDpr()));
let pixelRatio = idleDpr();
let highQualityPending = false;
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
// Exact match to Blender Cycles view_transform='AgX', look='None', exposure=0.0
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.0;

const maxAniso = Math.min(renderer.capabilities.getMaxAnisotropy(), 16);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x050506);

const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 1, 100);
camera.up.set(0, 0, -1);

const { keys, tileH } = buildPacked104();
const keySeeds = keys.map((_, i) => (((Math.sin(i * 127.1 + 311.7) * 43758.5453) % 1) + 1) % 1);

const legendAtlas = createLegendAtlas(keys, maxAniso, renderer.capabilities.maxTextureSize);

// Tileable dark studio plate with baked Cycles neighbor occlusion in the gaps
const plateGeo = new THREE.PlaneGeometry(1, 1);
plateGeo.rotateX(-Math.PI / 2);
const plateMat = new THREE.MeshBasicMaterial({
  color: 0x16171a,
});
const plateMesh = new THREE.Mesh(plateGeo, plateMat);
plateMesh.position.y = -0.005;
scene.add(plateMesh);

interface InstBucket {
  mesh: THREE.InstancedMesh;
  styleAttr: THREE.InstancedBufferAttribute;
  styleArr: Float32Array;
  count: number;
  max: number;
}

const bucketsByName = new Map<string, InstBucket>();
const keyBuckets: (InstBucket | null)[] = new Array(keys.length).fill(null);

let camX = 8.0 * PITCH;
let camZ = 3.0 * PITCH;

const KEY_SIZE = 1.815;
const KEY_GAP = PITCH - KEY_SIZE;
const MIN_KEYS = 3;
const MAX_KEYS = 12;
const SNAP_S = 0.3;
const RUBBER_LIMIT = 0.65;

const isPortrait = () => window.innerHeight >= window.innerWidth;
const aspectRatio = () => window.innerWidth / Math.max(window.innerHeight, 1);
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const spanFor = (n: number) => n * PITCH + KEY_GAP;
const heightFor = (n: number) => isPortrait() ? spanFor(n) / aspectRatio() : spanFor(n);

const initialAspect = aspectRatio();
const previousHeight = clamp(((isMobile ? 4.25 : 9.0) * PITCH) / Math.max(initialAspect, 0.35), 6.5, 42.0);
const previousSpan = isPortrait() ? previousHeight * initialAspect : previousHeight;
let keyCount = isMobile
  ? 4
  : clamp(Math.round((previousSpan - KEY_GAP) / PITCH), MIN_KEYS, MAX_KEYS);
let zoomInput = keyCount;
let targetKeyCount = keyCount;
let viewHeight = heightFor(keyCount);
let targetViewHeight = viewHeight;
let velX = 0;
let velZ = 0;

type Axis = "x" | "z";
interface AxisSnap {
  from: number;
  to: number;
  elapsed: number;
}
let snapX: AxisSnap | null = null;
let snapZ: AxisSnap | null = null;
let zoomSnap: { from: number; to: number; elapsed: number } | null = null;
let zoomGesture = false;
let wallGesture = false;
let pinched = false;
let wallNeedsSnap = false;
let interruptedSnap = false;
let deferredZoomOnly = false;
let wheelTimer: number | undefined;

function rubberBand(n: number) {
  if (n < MIN_KEYS) return MIN_KEYS - RUBBER_LIMIT * (1 - Math.exp(-(MIN_KEYS - n) / RUBBER_LIMIT));
  if (n > MAX_KEYS) return MAX_KEYS + RUBBER_LIMIT * (1 - Math.exp(-(n - MAX_KEYS) / RUBBER_LIMIT));
  return n;
}

function inverseRubberBand(n: number) {
  if (n < MIN_KEYS) return MIN_KEYS + RUBBER_LIMIT * Math.log(Math.max(0.001, 1 - (MIN_KEYS - n) / RUBBER_LIMIT));
  if (n > MAX_KEYS) return MAX_KEYS - RUBBER_LIMIT * Math.log(Math.max(0.001, 1 - (n - MAX_KEYS) / RUBBER_LIMIT));
  return n;
}

function primaryTarget(cam: number, n: number) {
  const phase = (n * PITCH) / 2;
  return Math.round((cam - phase) / PITCH) * PITCH + phase;
}

function secondaryTarget(cam: number, n: number) {
  // Initial alignment: top edge in portrait, left edge in landscape.
  const height = heightFor(n);
  const span = isPortrait() ? height : height * aspectRatio();
  const phase = (span - KEY_GAP) / 2;
  return Math.round((cam - phase) / PITCH) * PITCH + phase;
}

function setPrimarySnap(n: number) {
  velX = 0;
  velZ = 0;
  snapX = null;
  snapZ = null;
  if (isPortrait()) {
    snapX = { from: camX, to: primaryTarget(camX, n), elapsed: 0 };
  } else {
    snapZ = { from: camZ, to: primaryTarget(camZ, n), elapsed: 0 };
  }
}

function clearWheelTimer() {
  if (wheelTimer !== undefined) window.clearTimeout(wheelTimer);
  wheelTimer = undefined;
}

function roundKeys(n: number) {
  return clamp(Math.round(n), MIN_KEYS, MAX_KEYS);
}

function settleZoom(target: number) {
  targetKeyCount = target;
  zoomSnap = { from: keyCount, to: target, elapsed: 0 };
}

function snapWall() {
  clearWheelTimer();
  if (pointers.size > 0) return;
  if (inspect && inspect.active()) {
    wallNeedsSnap = true;
    return;
  }
  // Use the gesture's target even if the displayed zoom is still following it.
  const target = roundKeys(zoomGesture || wheelZooming ? targetKeyCount : keyCount);
  zoomGesture = false;
  wheelZooming = false;
  settleZoom(target);
  setPrimarySnap(target);
  wallNeedsSnap = false;
  requestRender();
}

let wheelZooming = false;

function interruptWallSnap() {
  snapX = null;
  snapZ = null;
  zoomSnap = null;
  targetKeyCount = keyCount;
  zoomInput = inverseRubberBand(keyCount);
  wallNeedsSnap = false;
}

function changeZoom(factor: number) {
  if (!zoomGesture && !wheelZooming) {
    interruptWallSnap();
    velX = 0;
    velZ = 0;
  }
  clearWheelTimer();
  deferredZoomOnly = false;
  zoomInput = clamp(zoomInput * factor, 1, 15);
  targetKeyCount = rubberBand(zoomInput);
}

const pointers = new Map<number, { x: number; y: number }>();
let lastPinchDist = 0;

const onPointerDown = (e: PointerEvent) => {
  canvas.setPointerCapture(e.pointerId);
  if (inspect && inspect.onDown(e)) {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    return;
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  canvas.classList.add("dragging");
  velX = 0;
  velZ = 0;
  clearWheelTimer();
  wallGesture = true;
  if (pointers.size === 1) {
    interruptedSnap = snapX !== null || snapZ !== null || zoomSnap !== null || wheelZooming;
    snapX = null;
    snapZ = null;
    // A pan cancels positional alignment, while an unfinished zoom still
    // settles on an integer number of keys.
    if (wheelZooming) {
      wheelZooming = false;
      settleZoom(roundKeys(targetKeyCount));
    }
    if (!zoomSnap) {
      targetKeyCount = keyCount;
      zoomInput = inverseRubberBand(keyCount);
    }
  }
  if (pointers.size === 2) {
    if (!zoomGesture) {
      interruptWallSnap();
      zoomGesture = true;
    }
    pinched = true;
    interruptedSnap = false;
    const pts = Array.from(pointers.values());
    lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  }
  requestRender();
};

const onPointerMove = (e: PointerEvent) => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  if (inspect && inspect.onMove(e)) return;
  const cur = { x: e.clientX, y: e.clientY };

  if (pointers.size === 1) {
    const dx = cur.x - prev.x;
    const dy = cur.y - prev.y;
    const wpp = viewHeight / Math.max(window.innerHeight, 1);
    const moveX = -dx * wpp;
    const moveZ = -dy * wpp;
    if (dx !== 0 || dy !== 0) {
      snapX = null;
      snapZ = null;
      interruptedSnap = false;
    }
    camX += moveX;
    camZ += moveZ;
    if (pinched) {
      velX = 0;
      velZ = 0;
    } else {
      velX = moveX * 52;
      velZ = moveZ * 52;
    }
  } else if (pointers.size === 2) {
    pointers.set(e.pointerId, cur);
    const pts = Array.from(pointers.values());
    const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    if (lastPinchDist > 8 && dist > 8) {
      zoomGesture = true;
      changeZoom(lastPinchDist / dist);
    }
    lastPinchDist = dist;
    requestRender();
    return;
  }

  pointers.set(e.pointerId, cur);
  requestRender();
};

function finishWallSnap() {
  if (zoomSnap) {
    keyCount = zoomSnap.to;
    targetKeyCount = keyCount;
  }
  if (snapX) camX = snapX.to;
  if (snapZ) camZ = snapZ.to;
  zoomSnap = null;
  snapX = null;
  snapZ = null;
  viewHeight = heightFor(keyCount);
  targetViewHeight = viewHeight;
}

const onPointerUp = (e: PointerEvent) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) lastPinchDist = 0;

  if (inspect) inspect.onUp(e);

  if (pointers.size === 0) {
    canvas.classList.remove("dragging");
    if (wallGesture) {
      if (zoomGesture) {
        snapWall();
      } else if (inspect && inspect.active() && zoomSnap) {
        // Keep the tapped view stable during inspection. Finish the zoom
        // alignment if the tap itself interrupted that alignment.
        zoomSnap = null;
        if (interruptedSnap) {
          wallNeedsSnap = true;
        } else {
          deferredZoomOnly = true;
        }
        targetKeyCount = keyCount;
      }
      wallGesture = false;
      pinched = false;
      interruptedSnap = false;
    }
  }
  requestRender();
};

const onWheel = (e: WheelEvent) => {
  e.preventDefault();
  if (inspect && inspect.active()) return;
  if (pointers.size > 0) return;
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1;
  const factor = Math.exp(clamp(e.deltaY * unit * 0.0011, -1, 1));
  changeZoom(factor);
  wheelZooming = true;
  wheelTimer = window.setTimeout(() => {
    wheelTimer = undefined;
    snapWall();
  }, 140);
  requestRender();
};

canvas.addEventListener("pointerdown", onPointerDown);
canvas.addEventListener("pointermove", onPointerMove);
canvas.addEventListener("pointerup", onPointerUp);
canvas.addEventListener("pointercancel", onPointerUp);
canvas.addEventListener("wheel", onWheel, { passive: false });

window.addEventListener("resize", () => {
  const movingNow = pointers.size > 0 || velX !== 0 || velZ !== 0 || viewHeight !== targetViewHeight ||
    snapX !== null || snapZ !== null || zoomSnap !== null;
  pixelRatio = movingNow ? Math.max(motionFloor(), Math.min(pixelRatio, motionDpr())) : idleDpr();
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  clearWheelTimer();

  const n = roundKeys(zoomSnap ? zoomSnap.to : zoomGesture || wheelZooming ? targetKeyCount : keyCount);
  keyCount = n;
  targetKeyCount = n;
  zoomInput = n;
  zoomSnap = null;
  zoomGesture = pointers.size >= 2 && wallGesture;
  wheelZooming = false;
  deferredZoomOnly = false;
  viewHeight = heightFor(n);
  targetViewHeight = viewHeight;
  setPrimarySnap(n);
  wallNeedsSnap = false;
  if (inspect && inspect.active()) {
    finishWallSnap();
  }
  lastCamX = NaN;
  requestRender();
});

{
  const primary = isPortrait();
  if (primary) {
    camX = primaryTarget(camX, keyCount);
    camZ = secondaryTarget(camZ, keyCount);
  } else {
    camZ = primaryTarget(camZ, keyCount);
    camX = secondaryTarget(camX, keyCount);
  }
}

const dummyMat = new THREE.Matrix4();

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

let inspect: ReturnType<typeof createInspectMode> | null = null;
let inspectWasActive = false;
const placements: Placement[] = [];

let lastCamX = NaN;
let lastCamZ = NaN;
let lastViewH = NaN;
let lastHalfW = NaN;
let lastHalfH = NaN;
let plateAoTex: THREE.Texture | null = null;

function animate(now: number) {
  const frameMs = now - lastFrame;
  const dt = Math.min(frameMs * 0.001, 0.05);
  lastFrame = now;
  if (inspect) inspect.update(dt);

  const easeOutSnap = (t: number) => 1 - Math.pow(1 - Math.min(t, 1), 3);
  const snapDt = Math.max(0, frameMs * 0.001);

  if ((wallNeedsSnap || deferredZoomOnly) && !wallGesture && pointers.size === 0 && !wheelZooming &&
      !(inspect && inspect.active()) && !zoomSnap && !snapX && !snapZ) {
    if (wallNeedsSnap) snapWall();
    else settleZoom(roundKeys(keyCount));
    deferredZoomOnly = false;
  }

  if (pointers.size === 0) {
    if (!snapX) camX += velX * dt;
    if (!snapZ) camZ += velZ * dt;
    const damp = Math.exp(-dt * 5.8);
    velX *= damp;
    velZ *= damp;
    if (Math.hypot(velX, velZ) < 0.002) {
      velX = 0;
      velZ = 0;
    }
  }

  if (zoomSnap) {
    zoomSnap.elapsed += snapDt;
    const t = zoomSnap.elapsed / SNAP_S;
    keyCount = t >= 1 - 1e-8 ? zoomSnap.to : zoomSnap.from + (zoomSnap.to - zoomSnap.from) * easeOutSnap(t);
    if (t >= 1 - 1e-8) zoomSnap = null;
  } else if (zoomGesture || wheelZooming) {
    keyCount += (targetKeyCount - keyCount) * (1 - Math.exp(-Math.max(0, dt) * 22));
    if (Math.abs(targetKeyCount - keyCount) < 0.0005) keyCount = targetKeyCount;
  }

  if (snapX) {
    snapX.elapsed += snapDt;
    const t = snapX.elapsed / SNAP_S;
    camX = t >= 1 - 1e-8 ? snapX.to : snapX.from + (snapX.to - snapX.from) * easeOutSnap(t);
    if (t >= 1 - 1e-8) snapX = null;
  }
  if (snapZ) {
    // camZ wraps each tile; wrap the animation endpoints together.
    const shift = camZ - (((camZ % tileH) + tileH) % tileH);
    snapZ.from -= shift;
    snapZ.to -= shift;
    snapZ.elapsed += snapDt;
    const t = snapZ.elapsed / SNAP_S;
    camZ = t >= 1 - 1e-8 ? snapZ.to : snapZ.from + (snapZ.to - snapZ.from) * easeOutSnap(t);
    if (t >= 1 - 1e-8) snapZ = null;
  }

  viewHeight = heightFor(keyCount);
  targetViewHeight = heightFor(targetKeyCount);

  camZ = ((camZ % tileH) + tileH) % tileH;

  const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  const halfH = viewHeight * 0.5;
  const halfW = halfH * aspect;

  const inspecting = inspect !== null && inspect.active();
  const inspectBusy = inspect !== null && inspect.busy();

  const moving =
    pointers.size > 0 ||
    velX !== 0 ||
    velZ !== 0 ||
    keyCount !== targetKeyCount ||
    zoomSnap !== null ||
    snapX !== null ||
    snapZ !== null ||
    inspectBusy;

  if (moving) {
    if (pixelRatio > motionDpr() + 0.01) setPixelRatio(motionDpr());
    highQualityPending = true;
  } else if (highQualityPending || Math.abs(pixelRatio - idleDpr()) > 0.01) {
    setPixelRatio(idleDpr());
    highQualityPending = false;
  }

  const drawX = camX;
  const drawZ = camZ;

  const changed =
    inspecting ||
    inspectWasActive ||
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

    // Keep tiled plate AO locked to world-space pitch grid
    const plateW = Math.ceil((halfW * 2 + 8) / PITCH) * PITCH;
    const plateD = Math.ceil((halfH * 2 + 8) / PITCH) * PITCH;
    const snapX = Math.round(drawX / PITCH) * PITCH;
    const snapZ = Math.round(drawZ / PITCH) * PITCH;
    plateMesh.scale.set(plateW, 1, plateD);
    plateMesh.position.set(snapX, -0.005, snapZ);
    if (plateAoTex) {
      plateAoTex.repeat.set(plateW / PITCH, plateD / PITCH);
      plateAoTex.offset.set(0.5, 0.5);
    }

    for (const b of bucketsByName.values()) b.count = 0;
    placements.length = 0;
    const bucketList = Array.from(bucketsByName.values());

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
          placements.push({ x: wx, z: wz, key: i, bucket: bucketList.indexOf(b), index: idx });
          const s4 = idx * 4;
          b.styleArr[s4 + 0] = k.dark;
          b.styleArr[s4 + 1] = i % 16;
          b.styleArr[s4 + 2] = Math.floor(i / 16);
          b.styleArr[s4 + 3] = keySeeds[i];
        }
      }
    }

    for (const b of bucketsByName.values()) {
      b.mesh.count = b.count;
      if (b.count > 0) {
        for (const attr of [b.mesh.instanceMatrix, b.styleAttr]) {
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
    if (inspect && inspect.active()) inspect.hideSelected();
    renderer.render(scene, camera);
  }
  inspectWasActive = inspecting;

  governQuality(frameMs, moving);

  if (moving || pointers.size > 0 || inspectBusy || (inspect !== null && inspect.mode() === "inspect")) {
    requestAnimationFrame(animate);
  } else {
    loopRunning = false;
  }
}

statusEl.textContent = "Загрузка студийного света и модели…";
statusEl.hidden = false;

const base = import.meta.env.BASE_URL;
const texLoader = new THREE.TextureLoader();
const rgbeLoader = new RGBELoader();
const gltfLoader = new GLTFLoader();

Promise.all([
  rgbeLoader.loadAsync(`${base}studio/studio-env.hdr`),
  texLoader.loadAsync(`${base}studio/keycap-lightmap.png`),
  texLoader.loadAsync(`${base}studio/keycap-ao.png`),
  texLoader.loadAsync(`${base}studio/plate-ao.png`),
  gltfLoader.loadAsync(`${base}models/keycap-1u-uv.glb`),
  gltfLoader.loadAsync(`${base}models/keycap-1u-full.glb`),
  texLoader.loadAsync(`${base}studio/keycap-inspect-ao.png`),
])
  .then(([hdrTex, lightMap, aoMap, plateAo, gltf, fullGltf, inspectAo]) => {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    scene.environment = pmrem.fromEquirectangular(hdrTex).texture;
    hdrTex.dispose();
    pmrem.dispose();

    lightMap.colorSpace = THREE.SRGBColorSpace;
    lightMap.flipY = false;
    lightMap.anisotropy = maxAniso;

    aoMap.colorSpace = THREE.NoColorSpace;
    aoMap.flipY = false;
    aoMap.anisotropy = maxAniso;

    plateAo.colorSpace = THREE.NoColorSpace;
    plateAo.wrapS = THREE.RepeatWrapping;
    plateAo.wrapT = THREE.RepeatWrapping;
    plateAo.anisotropy = maxAniso;
    plateAoTex = plateAo;
    plateMat.map = plateAo;
    plateMat.needsUpdate = true;

    const LIGHTMAP_SCALE = 2.4086;
    const keycapMaterial = createCyclesMatchedKeycapMaterial(
      legendAtlas,
      lightMap,
      aoMap,
      LIGHTMAP_SCALE
    );

    const MAX_INST = 4096;
    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const geo = (obj.geometry as THREE.BufferGeometry).clone();
      const styleArr = new Float32Array(MAX_INST * 4);
      const styleAttr = new THREE.InstancedBufferAttribute(styleArr, 4);
      styleAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute("aKeyStyle", styleAttr);

      const inst = new THREE.InstancedMesh(geo, keycapMaterial, MAX_INST);
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.frustumCulled = false;
      inst.count = 0;
      scene.add(inst);

      const normName = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "");
      bucketsByName.set(normName(obj.name), {
        mesh: inst,
        styleAttr,
        styleArr,
        count: 0,
        max: MAX_INST,
      });
    });

    for (let i = 0; i < keys.length; i++) {
      keyBuckets[i] = bucketsByName.get(keys[i].meshName.replace(/[^a-zA-Z0-9_-]/g, "")) ?? null;
    }

    let fullGeometry: THREE.BufferGeometry | null = null;
    fullGltf.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh && !fullGeometry) fullGeometry = obj.geometry as THREE.BufferGeometry;
    });
    if (fullGeometry) {
      inspectAo.colorSpace = THREE.NoColorSpace;
      inspectAo.flipY = false;
      inspectAo.needsUpdate = true;
      const wallFade = createWallFade();
      applyWallFadeShader(keycapMaterial, wallFade);
      applyWallFadeShader(plateMat, wallFade);
      keycapMaterial.needsUpdate = true;
      plateMat.needsUpdate = true;
      const insp = createInspectKeycapMaterial(legendAtlas, lightMap, aoMap, LIGHTMAP_SCALE, inspectAo);
      inspect = createInspectMode({

        scene,
        camera,
        canvas,
        buckets: Array.from(bucketsByName.values()).map((b) => b.mesh),
        plate: plateMesh,
        plateMaterial: plateMat,
        wallMaterial: keycapMaterial,
        inspectMaterial: insp.material,
        realtime: insp.realtime,
        wallFade,
        fullGeometry,
        placements: () => placements,
        view: () => ({ x: camera.position.x, z: camera.position.z, h: viewHeight }),
        requestRender,
        keyStyle: (key: number) => [keys[key].dark, key % 16, Math.floor(key / 16), keySeeds[key]],
      });
    }

    statusEl.hidden = true;
    loaded = true;
    requestRender();
  })
  .catch((err) => {
    console.error(err);
    statusEl.textContent = "Не удалось загрузить превью освещения.";
  });
