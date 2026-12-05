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

const threeShelfLayers = storage.summarize([
  { storageType: 'shelf', length: 40, width: 30, height: 30, quantity: 100, stackable: true, maxLayers: 4 },
]);
assert.equal(threeShelfLayers.shelfBays, 5);

const fourShelfLayers = storage.summarize([
  { storageType: 'shelf', length: 40, width: 30, height: 20, quantity: 100, stackable: true, maxLayers: 4 },
]);
assert.equal(fourShelfLayers.shelfBays, 4);

const shelfHeightLimited = storage.summarize([
  { storageType: 'shelf', length: 40, width: 30, height: 40, quantity: 100, stackable: true, maxLayers: 4 },
]);
assert.equal(shelfHeightLimited.shelfBays, 7);

const screenshotCartonsAtFourLayers = storage.summarize([
  { storageType: 'shelf', length: 85, width: 11, height: 11, quantity: 950, stackable: true, maxLayers: 4 },
]);
assert.equal(screenshotCartonsAtFourLayers.shelfBays, 20);

const screenshotCartonsAtHeightLimit = storage.summarize([
  { storageType: 'shelf', length: 85, width: 11, height: 11, quantity: 950, stackable: true, maxLayers: 10 },
]);
assert.equal(screenshotCartonsAtHeightLimit.shelfBays, 8);

const mixed = storage.summarize([
  { storageType: 'shelf', length: 40, width: 30, height: 30, quantity: 100, stackable: true, maxLayers: 2 },
  { storageType: 'eu-pallet', palletHeight: 100, quantity: 2 },
]);
assert.equal(mixed.shelfBays, 7);
assert.equal(mixed.palletPlaces, 2);
assert.equal(mixed.envelopeVolume, 11.773);

// Shelf goods are charged for the whole bays they occupy, not just their own volume.
const poorFit = storage.summarize([{ storageType: 'shelf', length: 40, width: 40, height: 30, quantity: 1000, stackable: true, maxLayers: 3 }]);
assert.equal(poorFit.shelfBays, 84);
assert.equal(poorFit.chargeableVolume, 118.3);

const page = fs.readFileSync(ROOT + '/calculator.html', 'utf8');
assert.match(page, /headers\.apikey=config\.supabaseAnonKey/);
assert.doesNotMatch(page, /150–300 PLN\/month/);
assert.match(page, /Live estimate unavailable/);
assert.match(page, /Add cartons to shelves/);
assert.match(page, /Add EU pallet/);
assert.match(page, /createWarehousePreview\(\$\('three'\),\$\('fallback'\),addShelfLine\)/);
assert.match(page, /class="layers" type="number"/);
assert.match(page, /Math\.floor\(115\/\(Number\(heightInput\.value\)\|\|1\)\)/);
assert.match(page, /availability==='check'/);
assert.match(page, /Contact us to plan storage/);
assert.match(page, /planningRequired:needsCapacityPlanning\|\|exceedsCalculatorLimit/);

console.log('8 passed, 0 failed');
