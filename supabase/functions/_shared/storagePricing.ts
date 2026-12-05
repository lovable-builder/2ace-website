export type StorageSettings = {
  rent: number;
  fixed: number;
  sellableShare: number;
  targetOccupancy: number;
  margin: number;
  floorMultiplier: number;
  minimumMonthly: number;
  minimumVolume: number;
};

export type BoxLine = {
  storageType?: 'shelf' | 'eu-pallet' | 'cartons-on-pallet';
  length: number;
  width: number;
  height: number;
  palletHeight?: number;
  quantity: number;
  stackable?: boolean;
  maxLayers?: number;
};

export type StorageResult = {
  palletPlaces: number;
  shelfBays: number;
  footprint: number;
  envelopeVolume: number;
  chargeableVolume: number;
  monthlyNet: number;
  rangeLow: number;
  rangeHigh: number;
  availability: 'quote' | 'check';
};

export const DEFAULT_STORAGE_SETTINGS: StorageSettings = {
  rent: 5000,
  fixed: 1500,
  sellableShare: 0.45,
  targetOccupancy: 0.65,
  margin: 0.35,
  floorMultiplier: 1.15,
  minimumMonthly: 150,
  minimumVolume: 1,
};

const SHELF_BAY_M3 = 1.7 * 0.72 * 1.15; // one shelf bay: 170 x 72 cm footprint, 1.15 m usable height
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Number.isFinite(n) ? n : min));

export function packGoods(lines: BoxLine[]) {
  let palletPlaces = 0;
  let shelfBays = 0;
  let envelopeVolume = 0;
  for (const line of lines) {
    const quantity = Math.floor(clamp(line.quantity, 0, 100000));
    if (!quantity) continue;
    if (line.storageType === 'eu-pallet') {
      const palletHeight = clamp(line.palletHeight ?? 100, 15, 240) / 100;
      palletPlaces += quantity;
      envelopeVolume += quantity * 0.96 * palletHeight;
      continue;
    }
    const l = clamp(line.length, 1, 240);
    const w = clamp(line.width, 1, 240);
    const h = clamp(line.height, 1, 240);
    if (line.storageType === 'shelf') {
      let perLayer = 0;
      for (const foot of [{ l, w }, { l: w, w: l }]) perLayer = Math.max(perLayer, Math.floor(170 / foot.l) * Math.floor(72 / foot.w));
      perLayer = Math.max(1, perLayer);
      const heightM = h / 100;
      const heightLimit = Math.max(1, Math.floor(1.15 / heightM));
      const layers = line.stackable === false ? 1 : Math.min(heightLimit, Math.floor(clamp(line.maxLayers ?? 2, 1, heightLimit)));
      const bays = Math.ceil(quantity / (perLayer * layers));
      shelfBays += bays;
      // Space the goods block is the larger of their own volume (+15% handling gap) and the whole bays they occupy.
      envelopeVolume += Math.max(quantity * (l * w * h / 1_000_000) * 1.15, bays * SHELF_BAY_M3);
      continue;
    }
    const footprintOptions = [
      { l: l, w: w },
      { l: w, w: l },
    ];
    let perPallet = 0;
    for (const foot of footprintOptions) {
      const across = Math.floor(120 / foot.l);
      const down = Math.floor(80 / foot.w);
      const fits = across * down;
      if (fits > perPallet) perPallet = fits;
    }
    perPallet = Math.max(1, perPallet);
    const heightM = h / 100;
    const heightLimit = Math.max(1, Math.floor(2.4 / heightM));
    const maxLayers = line.stackable === false ? 1 : Math.min(2, heightLimit, clamp(line.maxLayers ?? 2, 1, 2));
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
  const footprint = palletPlaces * 0.96;
  return { palletPlaces, shelfBays, footprint: round(footprint, 2), envelopeVolume: round(envelopeVolume, 3) };
}

export function round(n: number, digits = 1) {
  const p = 10 ** digits;
  return Math.round((n + Number.EPSILON) * p) / p;
}

export function calculateStorage(lines: BoxLine[], settings: StorageSettings = DEFAULT_STORAGE_SETTINGS, existingBillableM3 = 0): StorageResult {
  const packed = packGoods(lines);
  const chargeableVolume = Math.max(settings.minimumVolume, round(Math.ceil(packed.envelopeVolume * 10) / 10, 1));
  const sellable = 250 * settings.sellableShare;
  const billableCapacity = sellable * settings.targetOccupancy;
  const costPerM3 = (settings.rent + settings.fixed) / billableCapacity;
  const hardFloor = costPerM3 * settings.floorMultiplier;
  const list = costPerM3 / (1 - settings.margin);
  const tierDiscount = chargeableVolume >= 30 ? 0.15 : chargeableVolume >= 10 ? 0.08 : 0;
  const raw = chargeableVolume * list * (1 - tierDiscount);
  const monthlyNet = Math.max(settings.minimumMonthly, raw, chargeableVolume * hardFloor);
  const rangeLow = round(Math.max(settings.minimumMonthly, monthlyNet * 0.92), 0);
  const rangeHigh = round(monthlyNet * 1.08, 0);
  const utilization = (existingBillableM3 + chargeableVolume) / sellable;
  return { ...packed, chargeableVolume, monthlyNet: round(monthlyNet, 0), rangeLow, rangeHigh, availability: utilization > 0.85 ? 'check' : 'quote' };
}
