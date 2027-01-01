import "../style.css";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RGBELoader } from "three/examples/jsm/loaders/RGBELoader.js";
import { buildPacked104, PITCH } from "../layout";
import { applyWallFadeShader, createWallFade, createCyclesMatchedKeycapMaterial, createInspectKeycapMaterial, createLegendAtlas, loadPlasticGrainTexture } from "./materials";
import { createInspectMode, Placement } from "./inspect";
import plasticGrainUrl from "./plastic-grain.webp?url";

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
const initAspect = window.innerWidth / Math.max(window.innerHeight, 1);
const defaultCols = isMobile ? 4.25 : 9.0;
let viewHeight = Math.max(6.5, Math.min(42.0, (defaultCols * PITCH) / Math.max(initAspect, 0.35)));
let targetViewHeight = viewHeight;
let velX = 0;
let velZ = 0;

const MIN_VIEW_H = 6.5;
const MAX_VIEW_H = 42.0;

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
  if (pointers.size === 2) {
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
  if (inspect) inspect.onUp(e);
  pointers.delete(e.pointerId);
  if (pointers.size < 2) lastPinchDist = 0;
  if (pointers.size === 0) canvas.classList.remove("dragging");
  requestRender();
};

const onWheel = (e: WheelEvent) => {
  e.preventDefault();
  if (inspect && inspect.active()) return;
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
    viewHeight !== targetViewHeight ||
    inspectBusy;

  if (moving) {
    if (pixelRatio > motionDpr() + 0.01) setPixelRatio(motionDpr());
    highQualityPending = true;
  } else if (highQualityPending || Math.abs(pixelRatio - idleDpr()) > 0.01) {
    setPixelRatio(idleDpr());
    highQualityPending = false;
  }

  let drawX = camX;
  let drawZ = camZ;
  if (!moving && !inspecting) {
    const worldPerPx = viewHeight / Math.max(renderer.domElement.height, 1);
    drawX = Math.round(camX / worldPerPx) * worldPerPx;
    drawZ = Math.round(camZ / worldPerPx) * worldPerPx;
  }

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

  if (moving || pointers.size > 0 || inspectBusy) {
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
  loadPlasticGrainTexture(plasticGrainUrl, maxAniso).catch((err) => {
    console.warn("Plastic grain texture unavailable", err);
    return null;
  }),
])
  .then(([hdrTex, lightMap, aoMap, plateAo, gltf, fullGltf, inspectAo, plasticGrain]) => {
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
      LIGHTMAP_SCALE,
      plasticGrain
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
      const insp = createInspectKeycapMaterial(legendAtlas, lightMap, aoMap, LIGHTMAP_SCALE, plasticGrain, inspectAo);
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
