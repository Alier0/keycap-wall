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

  // Large overhead-left warm-white key softbox
  const keySoftbox = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 12),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(4.4, 4.25, 3.95) })
  );
  keySoftbox.position.set(-7.5, 11.5, -5.5);
  keySoftbox.lookAt(0, 0, 0);
  envScene.add(keySoftbox);

  // Crisp cool-white rim softbox strip (bottom-right) for black keycap bevel highlights
  const rimSoftbox = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 5.5),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.3, 1.5, 1.9) })
  );
  rimSoftbox.position.set(10.5, 7.5, 8.5);
  rimSoftbox.lookAt(0, 0, 0);
  envScene.add(rimSoftbox);

  // Subtle warm fill bounce card on the left-front
  const fillCard = new THREE.Mesh(
    new THREE.PlaneGeometry(12, 6),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 0.46, 0.42) })
  );
  fillCard.position.set(-11, 5.5, 9.5);
  fillCard.lookAt(0, 0, 0);
  envScene.add(fillCard);

  // Soft overhead diffuse dome strip
  const topStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 20),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.30, 0.31, 0.35) })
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
  return envRT.texture;
}
