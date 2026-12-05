import { assertEquals, assert } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { calculateStorage, packGoods } from './storagePricing.ts';

Deno.test('packs boxes onto pallet places and rounds chargeable volume', () => {
  const p = packGoods([{ length: 40, width: 30, height: 30, quantity: 20 }]);
  assertEquals(p.palletPlaces, 2);
  assertEquals(p.envelopeVolume, 0.864);
  const q = calculateStorage([{ length: 40, width: 30, height: 30, quantity: 20 }]);
  assertEquals(q.chargeableVolume, 1);
  assert(q.rangeLow > 0 && q.rangeHigh >= q.rangeLow);
});

Deno.test('does not stack cartons beyond the safe pallet height', () => {
  const q = calculateStorage([{ length: 40, width: 30, height: 240, quantity: 10 }]);
  assertEquals(q.palletPlaces, 2);
  assertEquals(q.envelopeVolume, 4.608);
});

Deno.test('supports shelf cartons and EU pallets independently and together', () => {
  const q = calculateStorage([
    { storageType: 'shelf', length: 40, width: 30, height: 30, quantity: 100, maxLayers: 2 },
    { storageType: 'eu-pallet', palletHeight: 100, quantity: 2, length: 120, width: 80, height: 100 },
  ]);
  assertEquals(q.shelfBays, 5);
  assertEquals(q.palletPlaces, 2);
  assertEquals(q.footprint, 1.92);
  assertEquals(q.envelopeVolume, 8.958);
});

Deno.test('allows three or four shelf layers only when carton height permits', () => {
  const threeLayers = packGoods([
    { storageType: 'shelf', length: 40, width: 30, height: 30, quantity: 100, maxLayers: 4 },
  ]);
  assertEquals(threeLayers.shelfBays, 5);

  const fourLayers = packGoods([
    { storageType: 'shelf', length: 40, width: 30, height: 20, quantity: 100, maxLayers: 1, stackable: false },
  ]);
  assertEquals(fourLayers.shelfBays, 3); // stacking is automatic: the caller's layer settings are ignored

  const heightLimited = packGoods([
    { storageType: 'shelf', length: 40, width: 30, height: 40, quantity: 100, maxLayers: 4 },
  ]);
  assertEquals(heightLimited.shelfBays, 7);
});

Deno.test('fits short cartons into all shelf layers allowed by clearance', () => {
  const q = packGoods([
    { storageType: 'shelf', length: 85, width: 11, height: 11, quantity: 950, maxLayers: 10 },
  ]);
  assertEquals(q.shelfBays, 8);
});

Deno.test('profit floor holds across small and large quantities', () => {
  for (const quantity of [1, 10, 100, 1000]) {
    const q = calculateStorage([{ length: 20, width: 20, height: 20, quantity }]);
    assert(q.monthlyNet >= 150);
  }
});

Deno.test('flags requests above warehouse capacity for planning', () => {
  const q = calculateStorage([
    { storageType: 'eu-pallet', palletHeight: 240, length: 120, width: 80, height: 240, quantity: 100 },
  ]);
  assertEquals(q.availability, 'check');
});

Deno.test('shelf layer count is not lost to floating point', () => {
  const q = packGoods([{ storageType: 'shelf', length: 40, width: 30, height: 5, quantity: 6000 }]);
  assertEquals(q.shelfBays, 33);
});
