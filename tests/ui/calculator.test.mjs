import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ROOT } from '../lib/root.mjs';

const source = fs.readFileSync(ROOT + '/assets/calculator/storage.js', 'utf8');
const storage = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

const packed = storage.summarize([{ length: 40, width: 30, height: 30, quantity: 100, stackable: true, maxLayers: 2 }]);
assert.deepEqual(packed, {
  palletPlaces: 7,
  shelfBays: 0,
  footprint: 6.72,
  envelopeVolume: 3.744,
  chargeableVolume: 3.8,
});

const tall = storage.summarize([{ length: 40, width: 30, height: 240, quantity: 10, stackable: true, maxLayers: 2 }]);
assert.equal(tall.palletPlaces, 2);
assert.equal(tall.envelopeVolume, 4.608);

assert.deepEqual(storage.getQuantityStatus([{ quantity: 100000 }]), {
  hasGoods: true,
  invalid: false,
  exceedsLimit: false,
});
assert.deepEqual(storage.getQuantityStatus([{ quantity: 100001 }]), {
  hasGoods: true,
  invalid: false,
  exceedsLimit: true,
});
assert.equal(storage.getQuantityStatus([{ quantity: 1.5 }]).invalid, true);

// Shelf cartons are always stacked as high as the 1.15 m bay allows; there is no stacking option.
const shelf = (length, width, height, quantity) => storage.summarize([{ storageType: 'shelf', length, width, height, quantity, stackable: false, maxLayers: 1 }]);
assert.equal(shelf(40, 30, 30, 100).shelfBays, 5);   // 3 layers, whatever the caller asks for
assert.equal(shelf(40, 30, 20, 100).shelfBays, 3);   // 5 layers
assert.equal(shelf(40, 30, 40, 100).shelfBays, 7);   // 2 layers
assert.equal(shelf(85, 11, 11, 950).shelfBays, 8);   // 10 layers

// 5 cm cartons: 1.15 / 0.05 is 22.999... in floating point; it must still count 23 layers (8 per layer, 184 per bay).
assert.equal(shelf(40, 30, 5, 6000).shelfBays, 33);

const mixed = storage.summarize([
  { storageType: 'shelf', length: 40, width: 30, height: 30, quantity: 100 },
  { storageType: 'eu-pallet', palletHeight: 100, quantity: 2 },
]);
assert.equal(mixed.shelfBays, 5);
assert.equal(mixed.palletPlaces, 2);
assert.equal(mixed.envelopeVolume, 8.958);

// Shelf goods are charged for the whole bays they occupy, not just their own volume.
const poorFit = storage.summarize([{ storageType: 'shelf', length: 40, width: 40, height: 30, quantity: 1000 }]);
assert.equal(poorFit.shelfBays, 84);
assert.equal(poorFit.chargeableVolume, 118.3);

const page = fs.readFileSync(ROOT + '/calculator.html', 'utf8');
assert.match(page, /headers\.apikey=config\.supabaseAnonKey/);
assert.doesNotMatch(page, /150–300 PLN\/month/);
assert.match(page, /Live estimate unavailable/);
assert.match(page, /Add cartons to shelves/);
assert.match(page, /Add EU pallet/);
assert.match(page, /createWarehousePreview\(\$\('three'\),\$\('fallback'\),addShelfLine\)/);
assert.doesNotMatch(page, /Can stack|class="layers"/);
assert.match(page, /availability==='check'/);
assert.match(page, /Contact us to plan storage/);
assert.match(page, /planningRequired:needsCapacityPlanning\|\|exceedsCalculatorLimit/);

console.log('8 passed, 0 failed');
