import { assertEquals, assert } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { calculateStorage, packGoods } from './storagePricing.ts';

Deno.test('cartons are stacked as high as the shelf allows', () => {
  assertEquals(packGoods([{ length: 40, width: 30, height: 30, quantity: 100 }]).shelfBays, 5);
  assertEquals(packGoods([{ length: 40, width: 30, height: 20, quantity: 100 }]).shelfBays, 3);
  assertEquals(packGoods([{ length: 40, width: 30, height: 40, quantity: 100 }]).shelfBays, 7);
  assertEquals(packGoods([{ length: 85, width: 11, height: 11, quantity: 950 }]).shelfBays, 8);
});

Deno.test('shelf layer count is not lost to floating point', () => {
  assertEquals(packGoods([{ length: 40, width: 30, height: 5, quantity: 6000 }]).shelfBays, 33);
});

Deno.test('poorly fitting cartons are charged for the whole bays used', () => {
  const q = calculateStorage([{ length: 40, width: 40, height: 30, quantity: 1000 }]);
  assertEquals(q.shelfBays, 84);
  assertEquals(q.chargeableVolume, 118.3);
});

Deno.test('profit floor holds across small and large quantities', () => {
  for (const quantity of [1, 10, 100, 1000]) {
    const q = calculateStorage([{ length: 20, width: 20, height: 20, quantity }]);
    assert(q.monthlyNet >= 150);
  }
});

Deno.test('capacity guard sends big requests to planning', () => {
  assertEquals(calculateStorage([{ length: 40, width: 40, height: 30, quantity: 1000 }], undefined, 0).availability, 'check');
  assertEquals(calculateStorage([{ length: 40, width: 30, height: 30, quantity: 100 }]).availability, 'quote');
});

Deno.test('cartons typed by a person are checked, never silently changed', async () => {
  const { cleanCartons } = await import('./storagePricing.ts');
  const ok = cleanCartons([{ length: '40', width: 30, height: 30, quantity: 20 }]);
  if (JSON.stringify(ok) !== JSON.stringify([{ length: 40, width: 30, height: 30, quantity: 20 }])) throw new Error('numbers from text');
  for (const bad of [[], 'x', Array(21).fill({ length: 1, width: 1, height: 1, quantity: 1 }), [{ length: 0, width: 1, height: 1, quantity: 1 }], [{ length: 241, width: 1, height: 1, quantity: 1 }], [{ length: 1, width: 1, height: 1, quantity: 1.5 }], [{ length: 1, width: 1, height: 1, quantity: 0 }], [{ length: 1, width: 1, height: 1, quantity: 100001 }], [{ length: 'a', width: 1, height: 1, quantity: 1 }]]) {
    let threw = false; try { cleanCartons(bad as never); } catch { threw = true; }
    if (!threw) throw new Error('should refuse ' + JSON.stringify(bad).slice(0, 60));
  }
});

Deno.test('the hard floor is reported and is never above the list price', async () => {
  const { calculateStorage, DEFAULT_STORAGE_SETTINGS } = await import('./storagePricing.ts');
  for (const q of [1, 5, 20, 200, 2000]) {
    const r = calculateStorage([{ length: 40, width: 30, height: 30, quantity: q }], DEFAULT_STORAGE_SETTINGS);
    if (!(r.floorMonthly > 0 && r.floorMonthly <= r.monthlyNet)) throw new Error(`floor ${r.floorMonthly} vs list ${r.monthlyNet} at ${q}`);
  }
});

Deno.test('settings rows become calculator settings', async () => {
  const { settingsFromRow, DEFAULT_STORAGE_SETTINGS } = await import('./storagePricing.ts');
  const s = settingsFromRow({ rent: '5000.00', other_fixed: '1500.00', sellable_share: '0.4500', target_occupancy: '0.6500', margin: '0.3500', floor_multiplier: '1.150', minimum_monthly: '150.00', minimum_volume: '1.00' });
  if (JSON.stringify(s) !== JSON.stringify(DEFAULT_STORAGE_SETTINGS)) throw new Error(JSON.stringify(s));
});

Deno.test('volume discounts and the range come from the admin settings', async () => {
  const { calculateStorage, settingsFromRow, DEFAULT_STORAGE_SETTINGS } = await import('./storagePricing.ts');
  const lines = [{ length: 40, width: 30, height: 30, quantity: 600 }];
  const base = calculateStorage(lines, DEFAULT_STORAGE_SETTINGS);
  const none = calculateStorage(lines, { ...DEFAULT_STORAGE_SETTINGS, tier1Discount: 0, tier2Discount: 0 });
  const wide = calculateStorage(lines, { ...DEFAULT_STORAGE_SETTINGS, rangePercent: 0.2 });
  if (!(base.chargeableVolume >= 10)) throw new Error('test needs at least 10 m3, got ' + base.chargeableVolume);
  if (!(none.monthlyNet > base.monthlyNet)) throw new Error('no discount must cost more ' + JSON.stringify([none.monthlyNet, base.monthlyNet]));
  if (!(wide.rangeHigh > base.rangeHigh)) throw new Error('a wider range must widen the estimate');
  const row = settingsFromRow({ rent: 5000, other_fixed: 1500, sellable_share: 0.45, target_occupancy: 0.65, margin: 0.35, floor_multiplier: 1.15, minimum_monthly: 150, minimum_volume: 1, tier1_from_m3: '5', tier1_discount: '0.10', tier2_from_m3: '20', tier2_discount: '0.20', range_percent: '0.05' });
  if (row.tier1FromM3 !== 5 || row.tier2Discount !== 0.2 || row.rangePercent !== 0.05) throw new Error(JSON.stringify(row));
});
