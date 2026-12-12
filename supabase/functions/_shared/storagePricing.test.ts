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
