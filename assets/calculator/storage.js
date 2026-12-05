const MAX_SELF_SERVICE_QUANTITY = 100000;
const SHELF_BAY_M3 = 1.7 * 0.72 * 1.15; // one shelf bay: 170 x 72 cm footprint, 1.15 m usable height

export function round(n, digits = 1) {
  const p = 10 ** digits;
  return Math.round((n + Number.EPSILON) * p) / p;
}

export function packGoods(lines) {
  let palletPlaces = 0;
  let shelfBays = 0;
  let envelopeVolume = 0;
  for (const line of lines) {
    const quantity = Math.floor(Math.min(MAX_SELF_SERVICE_QUANTITY, Math.max(0, Number(line.quantity) || 0)));
    if (!quantity) continue;
    if (line.storageType === 'eu-pallet') {
      const palletHeight = Math.min(240, Math.max(15, Number(line.palletHeight) || 100)) / 100;
      palletPlaces += quantity;
      envelopeVolume += quantity * 0.96 * palletHeight;
      continue;
    }
    const l = Math.min(240, Math.max(1, Number(line.length) || 0));
    const w = Math.min(240, Math.max(1, Number(line.width) || 0));
    const h = Math.min(240, Math.max(1, Number(line.height) || 0));
    if (line.storageType === 'shelf') {
      const shelfOrientations = [{ l, w }, { l: w, w: l }];
      let perLayer = 0;
      for (const foot of shelfOrientations) perLayer = Math.max(perLayer, Math.floor(170 / foot.l) * Math.floor(72 / foot.w));
      perLayer = Math.max(1, perLayer);
      const heightM = h / 100;
      const heightLimit = Math.max(1, Math.floor(1.15 / heightM));
      const layers = line.stackable === false ? 1 : Math.min(heightLimit, Math.max(1, Math.floor(Number(line.maxLayers) || 2)));
      const bays = Math.ceil(quantity / (perLayer * layers));
      shelfBays += bays;
      // Space the goods block is the larger of their own volume (+15% handling gap) and the whole bays they occupy.
      envelopeVolume += Math.max(quantity * (l * w * h / 1_000_000) * 1.15, bays * SHELF_BAY_M3);
      continue;
    }
    let perPallet = 0;
    for (const foot of [{ l, w }, { l: w, w: l }]) {
      perPallet = Math.max(perPallet, Math.floor(120 / foot.l) * Math.floor(80 / foot.w));
    }
    perPallet = Math.max(1, perPallet);
    const heightM = h / 100;
    const heightLimit = Math.max(1, Math.floor(2.4 / heightM));
    const maxLayers = line.stackable === false ? 1 : Math.min(2, heightLimit, Math.max(1, Number(line.maxLayers) || 2));
    const stackable = perPallet * maxLayers;
    let remaining = quantity;
    while (remaining > 0) {
      const palletItems = Math.min(remaining, stackable);
      const layers = Math.ceil(palletItems / perPallet);
      palletPlaces++;
      envelopeVolume += 1.2 * 0.8 * layers * heightM;
      remaining -= palletItems;
    }
  }
  return { palletPlaces, shelfBays, footprint: round(palletPlaces * 0.96, 2), envelopeVolume: round(envelopeVolume, 3) };
}

export function getQuantityStatus(lines) {
  const quantities = lines.map((line) => Number(line.quantity));
  return {
    hasGoods: quantities.some((quantity) => quantity > 0),
    invalid: quantities.some((quantity) => !Number.isFinite(quantity) || !Number.isInteger(quantity) || quantity < 0),
    exceedsLimit: quantities.some((quantity) => quantity > MAX_SELF_SERVICE_QUANTITY),
  };
}

export function summarize(lines) {
  const packed = packGoods(lines);
  return { ...packed, chargeableVolume: Math.max(1, round(Math.ceil(packed.envelopeVolume * 10) / 10, 1)) };
}
