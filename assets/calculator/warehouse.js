import * as THREE from '/assets/vendor/three.module.min.js';

const PALETTE = [0xb8824b, 0xc28b51, 0xac7745, 0xd09a5e];
const MAX_VISIBLE_SHELF_BOXES = 40000;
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

export function illustrativeShelfSlotForCode(code) {
  const value = String(code || '').trim().toUpperCase();
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return SHELF_SLOTS[hash % SHELF_SLOTS.length].index;
}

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

function buildPackingArea(scene) {
  const frame = new THREE.MeshStandardMaterial({ color: 0x58616a, metalness: 0.35, roughness: 0.55 });
  const surface = new THREE.MeshStandardMaterial({ color: 0x858b8e, metalness: 0.15, roughness: 0.72 });
  const belt = new THREE.MeshStandardMaterial({ color: 0x30363a, roughness: 0.88 });
  const cardboard = new THREE.MeshStandardMaterial({ color: 0xc28b51, roughness: 0.9 });
  const label = new THREE.MeshStandardMaterial({ color: 0xf2ead8, roughness: 0.75 });
  const zone = new THREE.MeshStandardMaterial({ color: 0xe39a2b, transparent: true, opacity: 0.2, depthWrite: false });

  // Workbench and short roller conveyor at the front of the storage racks.
  box(scene, [4.1, 0.012, 1.8], [0.25, 0.006, 1.6], zone, { castShadow: false, receiveShadow: false });
  box(scene, [2.5, 0.12, 0.72], [0, 0.96, 1.78], surface);
  for (const x of [-1.08, 1.08]) {
    for (const z of [1.52, 2.04]) {
      box(scene, [0.07, 0.9, 0.07], [x, 0.45, z], frame);
    }
  }
  box(scene, [1.05, 0.08, 0.55], [1.77, 0.86, 1.78], belt);
  for (let i = 0; i < 7; i++) {
    box(scene, [0.035, 0.1, 0.57], [1.3 + i * 0.155, 0.92, 1.78], frame);
  }

  // Parcels staged for sealing and dispatch make the packing zone legible at a glance.
  box(scene, [0.38, 0.3, 0.34], [-0.58, 1.17, 1.78], cardboard);
  box(scene, [0.17, 0.006, 0.34], [-0.58, 1.323, 1.78], label);
  box(scene, [0.3, 0.24, 0.28], [0.12, 1.14, 1.76], cardboard);
  box(scene, [0.14, 0.006, 0.28], [0.12, 1.263, 1.76], label);
  box(scene, [0.24, 0.34, 0.24], [1.65, 1.02, 1.78], cardboard);
  box(scene, [0.12, 0.006, 0.24], [1.65, 1.193, 1.78], label);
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

function addGoods(scene, lines) {
  const bodyGeometry = new THREE.BoxGeometry(1, 1, 1);
  const bodyMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });
  const tapeMaterial = new THREE.MeshStandardMaterial({ color: 0xa46e38, roughness: 0.9 });
  const labelMaterial = new THREE.MeshStandardMaterial({ color: 0xf2ead8, roughness: 0.75 });
  const bodies = [];
  const tapes = [];
  const labels = [];
  let visibleShelfBoxes = 0;
  const occupiedShelfSlots = new Set();

  lines.forEach((line, lineIndex) => {
    const quantity = Math.min(100000, Math.max(0, Math.floor(Number(line.quantity) || 0)));
    if (!quantity) return;
    let remaining = quantity;
    const length = Math.min(2.4, Math.max(0.01, (Number(line.length) || 1) / 100));
    const width = Math.min(2.4, Math.max(0.01, (Number(line.width) || 1) / 100));
    const height = Math.min(2.4, Math.max(0.01, (Number(line.height) || 1) / 100));
    {
      remaining = quantity;
      const grid = bestShelfGrid(length, width);
      const perLayer = Math.max(1, grid.along * grid.across);
      const heightLimit = Math.max(1, Math.floor(1.15 / height + 1e-9));
      const maxLayers = heightLimit; // always stacked as high as the shelf allows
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
  ctx.fillStyle = 'rgba(227,154,43,.2)';
  ctx.fillRect(rect.width * 0.7, rect.height * 0.58, rect.width * 0.25, rect.height * 0.28);
  ctx.strokeStyle = '#858b8e';
  ctx.lineWidth = 3;
  ctx.strokeRect(rect.width * 0.72, rect.height * 0.63, rect.width * 0.2, rect.height * 0.1);
  ctx.fillStyle = '#30363a';
  ctx.fillRect(rect.width * 0.84, rect.height * 0.76, rect.width * 0.1, rect.height * 0.045);
  ctx.fillStyle = '#0B0C0E';
  ctx.font = '12px system-ui, sans-serif';
  ctx.fillText('PICK + PACK', rect.width * 0.72, rect.height * 0.92);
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
  buildPackingArea(scene);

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
  let animationFrame = null;
  let animationMesh = null;
  let animationTape = null;
  let animationLabel = null;
  let animationArrow = null;
  let animationResolve = null;
  let renderedWidth = 0;
  let renderedHeight = 0;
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
    if (width !== renderedWidth || height !== renderedHeight) {
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderedWidth = width;
      renderedHeight = height;
    }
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

  const clearAnimation = () => {
    if (animationFrame !== null) cancelAnimationFrame(animationFrame);
    animationFrame = null;
    const disposeObject = (object) => {
      if (!object) return;
      scene.remove(object);
      object.traverse((node) => {
        if (node.geometry) node.geometry.dispose();
        if (node.material) {
          for (const material of Array.isArray(node.material) ? node.material : [node.material]) material.dispose();
        }
      });
    };
    if (animationMesh || animationTape || animationLabel || animationArrow) {
      [animationMesh, animationTape, animationLabel, animationArrow].forEach(disposeObject);
      animationMesh = null;
      animationTape = null;
      animationLabel = null;
      animationArrow = null;
      render();
    }
    if (animationResolve) {
      const resolve = animationResolve;
      animationResolve = null;
      resolve();
    }
  };

  const animateMovement = ({ direction, shelfSlot, duration = 1400 }) => {
    clearAnimation();
    const shelfMovement = ['putaway', 'pick'].includes(direction);
    if (!shelfMovement && !['pack', 'label', 'ship'].includes(direction)) return Promise.resolve();
    const slot = SHELF_SLOTS[shelfSlot] || SHELF_SLOTS[0];
    if (shelfMovement && !SHELF_SLOTS[shelfSlot]) return Promise.resolve();

    return new Promise((resolve) => {
      animationResolve = resolve;
      const size = shelfMovement ? [0.42, 0.26, 0.36] : [0.55, 0.34, 0.48];
      const geometry = new THREE.BoxGeometry(...size);
      const material = new THREE.MeshStandardMaterial({ color: 0xc28b51, roughness: 0.88 });
      animationMesh = new THREE.Mesh(geometry, material);
      animationMesh.castShadow = true;
      animationMesh.receiveShadow = true;
      scene.add(animationMesh);
      const packPosition = new THREE.Vector3(0.35, 1.19, 1.78);
      const dispatchPosition = new THREE.Vector3(2.1, 1.19, 1.78);
      if (direction === 'pack' || direction === 'label' || direction === 'ship') {
        animationTape = new THREE.Mesh(
          new THREE.BoxGeometry(0.07, 0.008, size[2] * 0.96),
          new THREE.MeshStandardMaterial({ color: 0xa46e38, roughness: 0.9 }),
        );
        scene.add(animationTape);
      }
      if (direction === 'label' || direction === 'ship') {
        animationLabel = new THREE.Group();
        animationLabel.add(new THREE.Mesh(
          new THREE.BoxGeometry(0.22, 0.008, 0.16),
          new THREE.MeshStandardMaterial({ color: 0xf2ead8, roughness: 0.75 }),
        ));
        const ink = new THREE.MeshStandardMaterial({ color: 0x30363a, roughness: 0.9 });
        for (let i = 0; i < 4; i++) {
          const bar = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.003, 0.1), ink);
          bar.position.set(-0.06 + i * 0.04, 0.006, 0);
          animationLabel.add(bar);
        }
        scene.add(animationLabel);
      }
      animationArrow = new THREE.ArrowHelper(
        new THREE.Vector3(0, -1, 0),
        new THREE.Vector3(0, 0.78, 0),
        0.62,
        0xd93025,
        0.2,
        0.14,
      );
      scene.add(animationArrow);

      const shelfPosition = new THREE.Vector3(slot.x, slot.shelfTop + 0.14, slot.z);
      const receivingPosition = new THREE.Vector3(-3.45, 0.25, 1.65);
      const from = direction === 'putaway' ? receivingPosition : shelfPosition;
      const to = direction === 'putaway' ? shelfPosition : packPosition;
      const started = performance.now();
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const time = reducedMotion ? Math.min(duration, 250) : duration;

      const step = (now) => {
        const progress = Math.min(1, (now - started) / time);
        const eased = progress * progress * (3 - 2 * progress);
        if (shelfMovement) {
          animationMesh.position.copy(from).lerp(to, eased);
          animationMesh.position.y += Math.sin(Math.PI * eased) * 0.8;
          animationMesh.rotation.y = Math.sin(Math.PI * eased) * 0.25;
        } else if (direction === 'pack') {
          animationMesh.position.copy(packPosition);
          animationMesh.scale.set(0.55 + eased * 0.45, 0.15 + eased * 0.85, 0.55 + eased * 0.45);
          animationTape.position.set(packPosition.x, packPosition.y + size[1] / 2 + 0.006, packPosition.z);
          animationTape.scale.y = Math.max(0.01, (eased - 0.45) * 2);
        } else if (direction === 'label') {
          animationMesh.position.copy(packPosition);
          animationLabel.position.set(packPosition.x, packPosition.y + 0.9 - eased * 0.72, packPosition.z);
          animationTape.position.set(packPosition.x, packPosition.y + size[1] / 2 + 0.006, packPosition.z);
        } else {
          animationMesh.position.copy(packPosition).lerp(dispatchPosition, eased);
          animationLabel.position.set(animationMesh.position.x, animationMesh.position.y + size[1] / 2 + 0.01, animationMesh.position.z);
          animationTape.position.set(animationMesh.position.x, animationMesh.position.y + size[1] / 2 + 0.006, animationMesh.position.z);
        }
        animationArrow.position.copy(animationMesh.position);
        animationArrow.position.y += size[1] / 2 + 0.78;
        render();
        if (progress < 1) {
          animationFrame = requestAnimationFrame(step);
          return;
        }
        animationFrame = null;
        animationResolve = null;
        resolve();
      };
      animationFrame = requestAnimationFrame(step);
    });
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
    animateMovement,
    dispose() {
      clearAnimation();
      resizeObserver.disconnect();
      renderer.dispose();
    },
  };
}
