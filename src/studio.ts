import * as THREE from "three";

// Builds a custom product-photography studio environment map with overhead softboxes
// and cool rim strip lights for silky reflections on matte PBT keycaps.
export function createStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x06070a);

  // Dark studio room enclosure
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(36, 20, 36),
    new THREE.MeshStandardMaterial({
      color: 0x040405,
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.BackSide,
    })
  );
  room.position.y = 6;
  envScene.add(room);

  // Feathered falloff gives broad, seamless gradients instead of hard reflections
  const panelSize = 128;
  const panelData = new Uint8Array(panelSize * panelSize * 4);
  for (let y = 0; y < panelSize; y++) {
    for (let x = 0; x < panelSize; x++) {
      const u = Math.abs((x + 0.5) / panelSize * 2 - 1);
      const v = Math.abs((y + 0.5) / panelSize * 2 - 1);
      const d = Math.pow(Math.pow(u, 4) + Math.pow(v, 4), 0.25);
      const t = Math.min(1, Math.max(0, (d - 0.25) / 0.75));
      const a = 1 - t * t * (3 - 2 * t);
      const i = (y * panelSize + x) * 4;
      panelData[i] = panelData[i + 1] = panelData[i + 2] = 255;
      panelData[i + 3] = Math.round(a * 255);
    }
  }
  const panelMask = new THREE.DataTexture(panelData, panelSize, panelSize, THREE.RGBAFormat);
  panelMask.minFilter = THREE.LinearFilter;
  panelMask.magFilter = THREE.LinearFilter;
  panelMask.needsUpdate = true;

  // Large overhead-left warm-white key softbox
  const keySoftbox = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 20),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(4.8, 4.7, 4.5), map: panelMask, transparent: true, depthWrite: false })
  );
  keySoftbox.position.set(-7.5, 11.5, -5.5);
  keySoftbox.lookAt(0, 0, 0);
  envScene.add(keySoftbox);

  // Crisp cool-white rim softbox strip (bottom-right) for black keycap bevel highlights
  const rimSoftbox = new THREE.Mesh(
    new THREE.PlaneGeometry(22, 12),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 2.5, 2.8), map: panelMask, transparent: true, depthWrite: false })
  );
  rimSoftbox.position.set(10.5, 7.5, 8.5);
  rimSoftbox.lookAt(0, 0, 0);
  envScene.add(rimSoftbox);

  // Subtle warm fill bounce card on the left-front
  const fillCard = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 14),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.3, 1.25, 1.18), map: panelMask, transparent: true, depthWrite: false })
  );
  fillCard.position.set(-11, 5.5, 9.5);
  fillCard.lookAt(0, 0, 0);
  envScene.add(fillCard);

  // Soft overhead diffuse dome strip
  const topStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 20),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.65, 0.65, 0.68), map: panelMask, transparent: true, depthWrite: false })
  );
  topStrip.position.set(0, 14.5, 0);
  topStrip.rotation.x = Math.PI / 2;
  envScene.add(topStrip);

  const envRT = pmrem.fromScene(envScene, 0.035);
  pmrem.dispose();
  room.geometry.dispose();
  keySoftbox.geometry.dispose();
  rimSoftbox.geometry.dispose();
  fillCard.geometry.dispose();
  topStrip.geometry.dispose();
  panelMask.dispose();
  return envRT.texture;
}
