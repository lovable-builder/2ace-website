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
