export type StorageSettings = {
  rent: number;
  fixed: number;
  sellableShare: number;
  targetOccupancy: number;
  margin: number;
  floorMultiplier: number;
  minimumMonthly: number;
  minimumVolume: number;
  // Volume discounts and the shown range (admin settings; defaults: 8% from 10 m³, 15% from 30 m³, ±8%).
  tier1FromM3?: number;
  tier1Discount?: number;
  tier2FromM3?: number;
  tier2Discount?: number;
  rangePercent?: number;
};

export type BoxLine = {
  length: number;
  width: number;
  height: number;
  quantity: number;
};

export type StorageResult = {
  shelfBays: number;
  envelopeVolume: number;
  chargeableVolume: number;
  monthlyNet: number;
  floorMonthly: number;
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
  tier1FromM3: 10,
  tier1Discount: 0.08,
  tier2FromM3: 30,
  tier2Discount: 0.15,
  rangePercent: 0.08,
};

const SHELF_BAY_M3 = 1.7 * 0.72 * 1.15; // one shelf bay: 170 x 72 cm footprint, 1.15 m usable height
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Number.isFinite(n) ? n : min));

export function packGoods(lines: BoxLine[]) {
  let shelfBays = 0;
  let envelopeVolume = 0;
  for (const line of lines) {
    const quantity = Math.floor(clamp(line.quantity, 0, 100000));
    if (!quantity) continue;
    const l = clamp(line.length, 1, 240);
    const w = clamp(line.width, 1, 240);
    const h = clamp(line.height, 1, 240);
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
  const d = DEFAULT_STORAGE_SETTINGS, t1 = settings.tier1FromM3 ?? d.tier1FromM3!, t2 = settings.tier2FromM3 ?? d.tier2FromM3!, range = settings.rangePercent ?? d.rangePercent!;
  const tierDiscount = chargeableVolume >= t2 ? (settings.tier2Discount ?? d.tier2Discount!) : chargeableVolume >= t1 ? (settings.tier1Discount ?? d.tier1Discount!) : 0;
  const raw = chargeableVolume * list * (1 - tierDiscount);
  const monthlyNet = Math.max(settings.minimumMonthly, raw, chargeableVolume * hardFloor);
  const rangeLow = round(Math.max(settings.minimumMonthly, monthlyNet * (1 - range)), 0);
  const rangeHigh = round(monthlyNet * (1 + range), 0);
  const utilization = (existingBillableM3 + chargeableVolume) / sellable;
  return { ...packed, chargeableVolume, monthlyNet: round(monthlyNet, 0), floorMonthly: round(Math.max(settings.minimumMonthly, chargeableVolume * hardFloor), 0), rangeLow, rangeHigh, availability: utilization > 0.85 ? 'check' : 'quote' };
}

// The settings row as the calculator's settings (shared by the public estimate and the admin's reservation price).
const opt = (v: unknown, k: keyof StorageSettings): number => (v === undefined || v === null || !Number.isFinite(Number(v)) ? Number(DEFAULT_STORAGE_SETTINGS[k]) : Number(v));
export function settingsFromRow(s: Record<string, unknown>): StorageSettings {
  return {
    rent: Number(s.rent), fixed: Number(s.other_fixed), sellableShare: Number(s.sellable_share), targetOccupancy: Number(s.target_occupancy), margin: Number(s.margin),
    floorMultiplier: Number(s.floor_multiplier), minimumMonthly: Number(s.minimum_monthly), minimumVolume: Number(s.minimum_volume),
    tier1FromM3: opt(s.tier1_from_m3, 'tier1FromM3'), tier1Discount: opt(s.tier1_discount, 'tier1Discount'),
    tier2FromM3: opt(s.tier2_from_m3, 'tier2FromM3'), tier2Discount: opt(s.tier2_discount, 'tier2Discount'),
    rangePercent: opt(s.range_percent, 'rangePercent'),
  };
}
// Cartons as typed by a person: at most 20 lines, sizes 1 to 240 cm, 1 to 100000 cartons. Anything else is refused, never silently changed.
export function cleanCartons(input: unknown): BoxLine[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 20) throw new Error('Add between 1 and 20 carton sizes');
  return input.map((x: Record<string, unknown>, i: number) => {
    const n = (v: unknown) => Number(v);
    const l = n(x?.length), w = n(x?.width), h = n(x?.height), q = n(x?.quantity);
    if (![l, w, h].every((v) => Number.isFinite(v) && v >= 1 && v <= 240)) throw new Error(`Carton ${i + 1}: each side must be between 1 and 240 cm`);
    if (!Number.isInteger(q) || q < 1 || q > 100000) throw new Error(`Carton ${i + 1}: the number of cartons must be a whole number from 1 to 100000`);
    return { length: l, width: w, height: h, quantity: q };
  });
}
