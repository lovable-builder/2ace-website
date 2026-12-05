import * as THREE from '/assets/vendor/three.module.min.js';

const PALETTE = [0xb8824b, 0xc28b51, 0xac7745, 0xd09a5e];
const MAX_VISIBLE_SHELF_BOXES = 40000;
const MAX_VISIBLE_FLOOR_BOXES = 400;
const RACK_Z = -2.05;
const RACK_SECTIONS = [-4.9, -3.0, -1.1, 0.8, 2.7];
const SIDE_RACK_SECTIONS = [-1.6, 0.2];
const SHELF_LEVELS = [0.12, 1.35, 2.65, 3.95];
const SHELF_SLOTS = [
  ...RACK_SECTIONS.flatMap((x, section) => SHELF_LEVELS.map((y, level) => ({
    index: section * SHELF_LEVELS.length + level,
    side: 'back',
    x: x + 0.85,
    z: RACK_Z,
    shelfTop: y + 0.035,
  }))),
  ...['left', 'right'].flatMap((side, sideIndex) => SIDE_RACK_SECTIONS.flatMap((z, section) => SHELF_LEVELS.map((y, level) => ({
    index: RACK_SECTIONS.length * SHELF_LEVELS.length + sideIndex * SIDE_RACK_SECTIONS.length * SHELF_LEVELS.length + section * SHELF_LEVELS.length + level,
    side,
    inwardSign: side === 'left' ? 1 : -1,
    x: side === 'left' ? -4.6 : 4.6,
    z: z + 0.85,
    shelfTop: y + 0.035,
  })))),
];
const PALLET_COLUMNS = 6;
const PALLET_SLOTS = Array.from({ length: 18 }, (_, i) => ({
  x: -3.15 + (i % PALLET_COLUMNS) * 1.26,
  z: -0.95 + Math.floor(i / PALLET_COLUMNS) * 1.3,
}));

function box(scene, size, position, material, options = {}) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.position.set(...position);
  mesh.castShadow = options.castShadow ?? true;
  mesh.receiveShadow = options.receiveShadow ?? true;
  scene.add(mesh);
  return mesh;
}

function instanced(scene, geometry, material, records) {
  if (!records.length) return;
  const mesh = new THREE.InstancedMesh(geometry, material, records.length);
  const transform = new THREE.Object3D();
  records.forEach((r, i) => {
    transform.position.set(...r.position);
    transform.scale.set(...r.size);
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
    if (r.color) mesh.setColorAt(i, new THREE.Color(r.color));
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
}

function buildRacks(scene) {
  const steel = new THREE.MeshStandardMaterial({ color: 0x58616a, metalness: 0.55, roughness: 0.42 });
  const shelves = [];
  const addBay = (side, start, sectionIndex, sideIndex = 0) => {
    const shelfSlots = SHELF_SLOTS.filter((slot) => slot.side === side && (side === 'back'
      ? RACK_SECTIONS[sectionIndex] === start
      : slot.z === start + 0.85 && (side === 'left' ? 0 : 1) === sideIndex));
    if (side === 'back') {
      box(scene, [0.07, 4.2, 0.07], [start, 2.1, RACK_Z], steel);
      box(scene, [0.07, 4.2, 0.07], [start + 1.7, 2.1, RACK_Z], steel);
    } else {
      box(scene, [0.07, 4.2, 0.07], [side === 'left' ? -4.6 : 4.6, 2.1, start], steel);
      box(scene, [0.07, 4.2, 0.07], [side === 'left' ? -4.6 : 4.6, 2.1, start + 1.7], steel);
    }
    for (const [level, y] of SHELF_LEVELS.entries()) {
      const position = side === 'back' ? [start + 0.85, y, RACK_Z] : [side === 'left' ? -4.6 : 4.6, y, start + 0.85];
      const size = side === 'back' ? [1.77, 0.07, 0.72] : [0.72, 0.07, 1.77];
      const shelf = box(scene, size, position, steel);
      shelf.userData.shelfSlot = shelfSlots[level]?.index;
      shelves.push(shelf);
    }
  };
  for (const [sectionIndex, x] of RACK_SECTIONS.entries()) {
    addBay('back', x, sectionIndex);
  }
  for (const [sideIndex, side] of ['left', 'right'].entries()) {
    for (const [sectionIndex, z] of SIDE_RACK_SECTIONS.entries()) {
      addBay(side, z, sectionIndex, sideIndex);
    }
  }
  return shelves;
}

function bestPalletGrid(length, width) {
  const orientations = [
    { length, width },
    { length: width, width: length },
  ].map((o) => ({
    ...o,
    along: Math.floor(1.2 / o.length),
    across: Math.floor(0.8 / o.width),
  }));
  return orientations.sort((a, b) => b.along * b.across - a.along * a.across)[0];
}

function bestShelfGrid(length, width) {
  const orientations = [
    { length, width },
    { length: width, width: length },
  ].map((o) => ({
    ...o,
    along: Math.floor(1.7 / o.length),
    across: Math.floor(0.72 / o.width),
  }));
  return orientations.sort((a, b) => b.along * b.across - a.along * a.across)[0];
}

function addPallet(scene, x, z, y, wood) {
  for (let i = 0; i < 5; i++) {
    box(scene, [1.18, 0.045, 0.14], [x, y + 0.1, z - 0.32 + i * 0.16], wood);
  }
  for (const dx of [-0.42, 0, 0.42]) {
    box(scene, [0.14, 0.09, 0.76], [x + dx, y + 0.045, z], wood);
  }
}

function addGoods(scene, lines) {
  const bodyGeometry = new THREE.BoxGeometry(1, 1, 1);
  const bodyMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });
  const tapeMaterial = new THREE.MeshStandardMaterial({ color: 0xa46e38, roughness: 0.9 });
  const labelMaterial = new THREE.MeshStandardMaterial({ color: 0xf2ead8, roughness: 0.75 });
  const wood = new THREE.MeshStandardMaterial({ color: 0x8c6947, roughness: 0.9 });
  const bodies = [];
  const tapes = [];
  const labels = [];
  let palletIndex = 0;
  let visiblePallets = 0;
  let visibleShelfBoxes = 0;
  let visibleFloorBoxes = 0;
  let visiblePalletBoxes = 0;
  const occupiedShelfSlots = new Set();

  lines.forEach((line, lineIndex) => {
    const quantity = Math.min(100000, Math.max(0, Math.floor(Number(line.quantity) || 0)));
    if (!quantity) return;
    if (line.storageType === 'eu-pallet') {
      const palletHeight = Math.min(2.4, Math.max(0.15, Number(line.palletHeight) / 100 || 1));
      const loadHeight = Math.max(0.05, Math.min(2.25, palletHeight - 0.15));
      const layers = Math.max(1, Math.ceil(loadHeight / 0.42));
      const boxHeight = loadHeight / layers;
      const count = Math.min(quantity, PALLET_SLOTS.length - visiblePallets);
      for (let i = 0; i < count; i++) {
        const slot = PALLET_SLOTS[palletIndex % PALLET_SLOTS.length];
        const baseY = 0;
        addPallet(scene, slot.x, slot.z, baseY, wood);
        for (let layer = 0; layer < layers && visiblePalletBoxes < 400; layer++) {
          for (const dx of [-0.29, 0.29]) for (const dz of [-0.19, 0.19]) {
            if (visiblePalletBoxes >= 400) break;
            const x = slot.x + dx;
            const z = slot.z + dz;
            const y = baseY + 0.1225 + layer * boxHeight + boxHeight / 2;
            const size = [0.54, boxHeight * 0.98, 0.34];
            bodies.push({ position: [x, y, z], size, color: PALETTE[(lineIndex + layer) % PALETTE.length] });
            tapes.push({ position: [x, y + size[1] / 2 + 0.004, z], size: [size[0] * 0.94, 0.008, size[2] * 0.12] });
            labels.push({ position: [x, y, z + size[2] / 2 + 0.004], size: [size[0] * 0.34, size[1] * 0.24, 0.008] });
            visiblePalletBoxes++;
          }
        }
        palletIndex++;
        visiblePallets++;
      }
      return;
    }

    let remaining = quantity;
    const length = Math.min(2.4, Math.max(0.01, (Number(line.length) || 1) / 100));
    const width = Math.min(2.4, Math.max(0.01, (Number(line.width) || 1) / 100));
    const height = Math.min(2.4, Math.max(0.01, (Number(line.height) || 1) / 100));
    if (line.storageType === 'shelf') {
      remaining = quantity;
      const grid = bestShelfGrid(length, width);
      const perLayer = Math.max(1, grid.along * grid.across);
      const heightLimit = Math.max(1, Math.floor(1.15 / height));
      const maxLayers = line.stackable === false ? 1 : Math.min(heightLimit, Math.max(1, Math.floor(Number(line.maxLayers) || 2)));
      const perBay = perLayer * maxLayers;
      const order = Number.isInteger(line.shelfSlot) ? [line.shelfSlot, ...SHELF_SLOTS.map((s) => s.index).filter((i) => i !== line.shelfSlot)] : SHELF_SLOTS.map((s) => s.index);
      let slotCursor = 0;
      while (remaining > 0 && slotCursor < order.length) {
        while (slotCursor < order.length && occupiedShelfSlots.has(order[slotCursor])) slotCursor++;
        if (slotCursor >= order.length) break;
        const shelfSlotIndex = order[slotCursor++];
        const slot = SHELF_SLOTS[shelfSlotIndex];
        if (!slot) break;
        occupiedShelfSlots.add(shelfSlotIndex);
        const count = Math.min(remaining, perBay);
        if (visibleShelfBoxes + count > MAX_VISIBLE_SHELF_BOXES) {
          // Past the detail budget: draw the bay's stock as one solid block so large quantities still fill the racks.
          const cols = Math.min(grid.along, count), rows = Math.ceil(Math.min(count, perLayer) / grid.along), layers = Math.ceil(count / perLayer);
          const back = slot.side === 'back';
          const blockH = layers * height;
          const px = back ? slot.x - 0.85 + cols * grid.length / 2 : slot.x - slot.inwardSign * (0.36 - grid.width / 2 - (rows - 1) / 2 * grid.width);
          const pz = back ? slot.z - 0.36 + rows * grid.width / 2 : slot.z - 0.85 + cols * grid.length / 2;
          bodies.push({
            position: [px, slot.shelfTop + blockH / 2, pz],
            size: back ? [cols * grid.length * 0.985, blockH, rows * grid.width * 0.985] : [rows * grid.width * 0.985, blockH, cols * grid.length * 0.985],
            color: PALETTE[(lineIndex + shelfSlotIndex) % PALETTE.length],
          });
          remaining -= count;
          continue;
        }
        for (let item = 0; item < count; item++) {
          const layer = Math.floor(item / perLayer);
          const cell = item % perLayer;
          const col = cell % grid.along;
          const row = Math.floor(cell / grid.along);
          const y = slot.shelfTop + layer * height + height / 2;
          const x = slot.side === 'back'
            ? slot.x - 0.85 + grid.length / 2 + col * grid.length
            : slot.x - slot.inwardSign * (0.36 - grid.width / 2 - row * grid.width);
          const z = slot.side === 'back'
            ? slot.z - 0.36 + grid.width / 2 + row * grid.width
            : slot.z - 0.85 + grid.length / 2 + col * grid.length;
          const size = slot.side === 'back'
            ? [grid.length * 0.985, height, grid.width * 0.985]
            : [grid.width * 0.985, height, grid.length * 0.985];
          bodies.push({ position: [x, y, z], size, color: PALETTE[(lineIndex + item) % PALETTE.length] });
          tapes.push({
            position: [x, y + size[1] / 2 + 0.004, z],
            size: slot.side === 'back' ? [size[0] * 0.94, 0.008, size[2] * 0.12] : [size[0] * 0.12, 0.008, size[2] * 0.94],
          });
          labels.push({
            position: slot.side === 'back' ? [x, y, z + size[2] / 2 + 0.004] : [x + slot.inwardSign * (size[0] / 2 + 0.004), y, z],
            size: slot.side === 'back' ? [size[0] * 0.34, size[1] * 0.24, 0.008] : [0.008, size[1] * 0.24, size[2] * 0.34],
          });
          visibleShelfBoxes++;
        }
        remaining -= count;
      }
      return;
    }

    remaining = Math.min(quantity, Math.max(0, MAX_VISIBLE_FLOOR_BOXES - visibleFloorBoxes));
    const grid = bestPalletGrid(length, width);
    const perLayer = Math.max(1, grid.along * grid.across);
    const heightLimit = Math.max(1, Math.floor(2.4 / height));
    const maxLayers = line.stackable === false ? 1 : Math.min(2, heightLimit, Math.max(1, Number(line.maxLayers) || 2));
    const perPallet = perLayer * maxLayers;
    while (remaining > 0) {
      const slot = PALLET_SLOTS[palletIndex % PALLET_SLOTS.length];
      const level = Math.floor(palletIndex / PALLET_SLOTS.length);
      const baseY = level * 2.45;
      const count = Math.min(remaining, perPallet);
      addPallet(scene, slot.x, slot.z, baseY, wood);
      for (let item = 0; item < count; item++) {
        const layer = Math.floor(item / perLayer);
        const cell = item % perLayer;
        const col = cell % grid.along;
        const row = Math.floor(cell / grid.along);
        const x = slot.x - 0.6 + grid.length / 2 + col * grid.length;
        const z = slot.z - 0.4 + grid.width / 2 + row * grid.width;
        const y = baseY + 0.1225 + layer * height + height / 2;
        const size = [grid.length * 0.985, height * 0.985, grid.width * 0.985];
        bodies.push({ position: [x, y, z], size, color: PALETTE[(lineIndex + item) % PALETTE.length] });
        tapes.push({ position: [x, y + size[1] / 2 + 0.004, z], size: [size[0] * 0.94, 0.008, size[2] * 0.12] });
        labels.push({ position: [x, y, z + size[2] / 2 + 0.004], size: [size[0] * 0.34, size[1] * 0.24, 0.008] });
      }
      visibleFloorBoxes += count;
      remaining -= count;
      palletIndex++;
    }
  });

  instanced(scene, bodyGeometry, bodyMaterial, bodies);
  instanced(scene, bodyGeometry, tapeMaterial, tapes);
  instanced(scene, bodyGeometry, labelMaterial, labels);
  return occupiedShelfSlots;
}

export function drawWarehouseFallback(canvas, lines) {
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.floor(rect.width * scale));
  canvas.height = Math.max(1, Math.floor(rect.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = '#e9e6df';
  ctx.fillRect(0, 0, rect.width, rect.height);
  ctx.fillStyle = '#4c555c';
  ctx.fillRect(30, 50, rect.width - 60, 10);
  const limit = 48;
  let drawn = 0;
  for (const line of lines) {
    const length = Math.max(10, Math.min(90, Number(line.length) || 10));
    const width = Math.max(10, Math.min(70, Number(line.width) || 10));
    const height = Math.max(10, Math.min(65, Number(line.height) || 10));
    const qty = Math.max(0, Math.floor(Number(line.quantity) || 0));
    for (let i = 0; i < qty && drawn < limit; i++, drawn++) {
      const x = 60 + (drawn % 8) * ((rect.width - 130) / 8);
      const y = rect.height - 65 - Math.floor(drawn / 8) * 38;
      const w = Math.max(18, Math.min(48, length * 0.65));
      const h = Math.max(16, Math.min(34, height * 0.65));
      ctx.fillStyle = '#' + PALETTE[drawn % PALETTE.length].toString(16).padStart(6, '0');
      ctx.fillRect(x, y - h, w, h);
      ctx.strokeStyle = '#7d5732';
      ctx.strokeRect(x, y - h, w, h);
      ctx.fillStyle = '#ead9bc';
      ctx.fillRect(x + w * 0.32, y - h + h * 0.3, w * 0.35, h * 0.22);
    }
  }
}

export function createWarehousePreview(canvas, fallbackCanvas, onShelfClick = () => {}) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe9e6df);
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 80);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene.add(new THREE.HemisphereLight(0xfff8e9, 0x61666b, 2.2));
  const key = new THREE.DirectionalLight(0xffffff, 3.2);
  key.position.set(-4, 9, 6);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  scene.add(key);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(10, 5),
    new THREE.MeshStandardMaterial({ color: 0xb9b7b1, roughness: 0.94 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const grid = new THREE.GridHelper(10, 20, 0x6a6d70, 0x858585);
  grid.position.y = 0.01;
  grid.material.transparent = true;
  grid.material.opacity = 0.25;
  scene.add(grid);

  const wall = new THREE.MeshStandardMaterial({ color: 0xe7e4dc, roughness: 0.95 });
  box(scene, [10, 5, 0.08], [0, 2.5, -2.5], wall);
  box(scene, [0.08, 5, 5], [-5, 2.5, 0], wall);
  box(scene, [0.08, 5, 5], [5, 2.5, 0], wall);
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(10, 5, 5)),
    new THREE.LineBasicMaterial({ color: 0x53585c, transparent: true, opacity: 0.75 }),
  );
  edges.position.y = 2.5;
  scene.add(edges);
  const shelfTargets = buildRacks(scene);

  let goods = new THREE.Group();
  scene.add(goods);
  let yaw = 0.18;
  let pitch = 0.4;
  let zoom = 1;
  let dragging = false;
  let pointerDown = null;
  let lastX = 0;
  let lastY = 0;
  let occupiedShelfSlots = new Set();
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  const shelfAtPointer = (event) => {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    return raycaster.intersectObjects(shelfTargets, false)[0]?.object;
  };

  const render = () => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    const distance = Math.max(13, 11 / (2 * Math.tan(38 * Math.PI / 360) * Math.min(camera.aspect, 1.4))) * zoom;
    const horizontal = distance * Math.cos(pitch);
    camera.position.set(Math.sin(yaw) * horizontal, 2.1 + distance * Math.sin(pitch), Math.cos(yaw) * horizontal);
    camera.lookAt(0, 1.9, 0);
    renderer.render(scene, camera);
  };

  const update = (lines) => {
    scene.remove(goods);
    goods.traverse((node) => {
      if (node.geometry) node.geometry.dispose();
      if (node.material) {
        for (const material of Array.isArray(node.material) ? node.material : [node.material]) material.dispose();
      }
    });
    goods = new THREE.Group();
    scene.add(goods);
    occupiedShelfSlots = addGoods(goods, lines);
    render();
    drawWarehouseFallback(fallbackCanvas, lines);
  };

  canvas.addEventListener('pointerdown', (event) => {
    dragging = false;
    pointerDown = { x: event.clientX, y: event.clientY };
    lastX = event.clientX;
    lastY = event.clientY;
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!pointerDown) {
      const shelf = shelfAtPointer(event);
      canvas.style.cursor = shelf && !occupiedShelfSlots.has(shelf.userData.shelfSlot) ? 'pointer' : 'grab';
      return;
    }
    if (!dragging && Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y) > 4) dragging = true;
    if (!dragging) return;
    yaw -= (event.clientX - lastX) * 0.008;
    pitch = Math.max(0.12, Math.min(1.05, pitch + (event.clientY - lastY) * 0.006));
    lastX = event.clientX;
    lastY = event.clientY;
    render();
  });
  canvas.addEventListener('pointerup', (event) => {
    if (pointerDown && !dragging) {
      const shelf = shelfAtPointer(event);
      if (shelf && !occupiedShelfSlots.has(shelf.userData.shelfSlot)) onShelfClick(shelf.userData.shelfSlot);
    }
    dragging = false;
    pointerDown = null;
  });
  canvas.addEventListener('pointercancel', () => { dragging = false; pointerDown = null; });
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    zoom = Math.max(0.65, Math.min(1.7, zoom * (event.deltaY > 0 ? 1.08 : 0.92)));
    render();
  }, { passive: false });
  const resizeObserver = new ResizeObserver(render);
  resizeObserver.observe(canvas);
  render();

  return {
    update,
    dispose() {
      resizeObserver.disconnect();
      renderer.dispose();
    },
  };
}
