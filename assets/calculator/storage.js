const MAX_SELF_SERVICE_QUANTITY = 100000;
const SHELF_BAY_M3 = 1.7 * 0.72 * 1.15; // one shelf bay: 170 x 72 cm footprint, 1.15 m usable height

export function round(n, digits = 1) {
  const p = 10 ** digits;
  return Math.round((n + Number.EPSILON) * p) / p;
}

export function packGoods(lines) {
  let shelfBays = 0;
  let envelopeVolume = 0;
  for (const line of lines) {
    const quantity = Math.floor(Math.min(MAX_SELF_SERVICE_QUANTITY, Math.max(0, Number(line.quantity) || 0)));
    if (!quantity) continue;
    const l = Math.min(240, Math.max(1, Number(line.length) || 0));
    const w = Math.min(240, Math.max(1, Number(line.width) || 0));
    const h = Math.min(240, Math.max(1, Number(line.height) || 0));
    let perLayer = 0;
    for (const foot of [{ l, w }, { l: w, w: l }]) perLayer = Math.max(perLayer, Math.floor(170 / foot.l) * Math.floor(72 / foot.w));
    perLayer = Math.max(1, perLayer);
    const layers = Math.max(1, Math.floor(1.15 / (h / 100) + 1e-9)); // always stacked as high as the shelf allows
    const bays = Math.ceil(quantity / (perLayer * layers));
    shelfBays += bays;
    // Space the goods block is the larger of their own volume (+15% handling gap) and the whole bays they occupy.
    envelopeVolume += Math.max(quantity * (l * w * h / 1_000_000) * 1.15, bays * SHELF_BAY_M3);
  }
  return { shelfBays, envelopeVolume: round(envelopeVolume, 3) };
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
