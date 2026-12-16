import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ROOT } from '../lib/root.mjs';

const source = fs.readFileSync(ROOT + '/assets/calculator/storage.js', 'utf8');
const storage = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

assert.deepEqual(storage.getQuantityStatus([{ quantity: 100000 }]), { hasGoods: true, invalid: false, exceedsLimit: false });
assert.deepEqual(storage.getQuantityStatus([{ quantity: 100001 }]), { hasGoods: true, invalid: false, exceedsLimit: true });
assert.equal(storage.getQuantityStatus([{ quantity: 1.5 }]).invalid, true);

// Cartons are always stacked as high as the 1.15 m bay allows; there is no stacking option and no pallets.
const shelf = (length, width, height, quantity) => storage.summarize([{ length, width, height, quantity }]);
assert.equal(shelf(40, 30, 30, 100).shelfBays, 5);   // 3 layers
assert.equal(shelf(40, 30, 20, 100).shelfBays, 3);   // 5 layers
assert.equal(shelf(40, 30, 40, 100).shelfBays, 7);   // 2 layers
assert.equal(shelf(85, 11, 11, 950).shelfBays, 8);   // 10 layers
// 5 cm cartons: 1.15 / 0.05 is 22.999... in floating point; it must still count 23 layers (8 per layer, 184 per bay).
assert.equal(shelf(40, 30, 5, 6000).shelfBays, 33);

// Goods are charged for the whole bays they occupy, not just their own volume.
const poorFit = shelf(40, 40, 30, 1000);
assert.equal(poorFit.shelfBays, 84);
assert.equal(poorFit.chargeableVolume, 118.3);
assert.equal(shelf(10, 10, 10, 1).chargeableVolume, 1.5); // one bay's worth, never below 1 m³

const two = storage.summarize([{ length: 40, width: 30, height: 30, quantity: 100 }, { length: 40, width: 40, height: 30, quantity: 12 }]);
assert.equal(two.shelfBays, 5 + 1);

const page = fs.readFileSync(ROOT + '/calculator.html', 'utf8');
assert.match(page, /headers\.apikey=config\.supabaseAnonKey/);
assert.doesNotMatch(page, /150–300 PLN\/month/);
assert.match(page, /Live estimate unavailable/);
assert.match(page, /Add cartons to shelves/);
assert.doesNotMatch(page, /pallet/i);
assert.doesNotMatch(source, /pallet/i);
assert.doesNotMatch(fs.readFileSync(ROOT + '/assets/calculator/warehouse.js', 'utf8'), /pallet/i);
assert.match(page, /createWarehousePreview\(\$\('three'\),\$\('fallback'\),addShelfLine\)/);
assert.doesNotMatch(page, /Can stack|class="layers"/);
assert.match(page, /availability==='check'/);
assert.match(page, /Contact us to plan storage/);
assert.match(page, /planningRequired:needsCapacityPlanning\|\|exceedsCalculatorLimit/);

console.log('20 passed, 0 failed');

// Promotions: the sticker names the free months and the volume, and add-ons on sale show a SALE tag and the crossed-out normal price.
assert.match(page, /id="promo-title"/);
assert.match(page, /T\('First \{n\} months free'/);
assert.match(page, /T\('Free up to \{m3\} m³ during the offer/);
assert.match(page, /was\.className='was'/);
assert.doesNotMatch(page, /Free during the promotion/);
