// /pricing: the money maths (assets/pricing/payout.js) and what the page may and may not claim.
// The four channel examples and the minimum price are the ones in docs/strategy/three-plans-build-plan.md §2, to the grosz.
import fs from 'node:fs';
import { ROOT } from '../lib/root.mjs';

let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const src = fs.readFileSync(ROOT + '/assets/pricing/payout.js', 'utf8');
const m = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
const base = { gross: 100, cost: 40, fulfil: 8 };

check('Allegro example', same(m.payout({ ...base, feePct: 10, adPct: 8 }), { net: 81.3, fee: 10, ship: 0, ads: 6.5, fulfil: 8, pay: 1.5, cost: 40, profit: 15.3, seller: 47.65, ours: 7.65 }));
check('eBay example, odd grosz goes to the seller', same(m.payout({ ...base, feePct: 12, adPct: 5 }), { net: 81.3, fee: 12, ship: 0, ads: 4.07, fulfil: 8, pay: 1.5, cost: 40, profit: 15.73, seller: 47.87, ours: 7.86 }));
check('Google Shopping example', same(m.payout({ ...base, feePct: 0, adPct: 20 }), { net: 81.3, fee: 0, ship: 0, ads: 16.26, fulfil: 8, pay: 1.5, cost: 40, profit: 15.54, seller: 47.77, ours: 7.77 }));
check('2acetech.pl example', same(m.payout({ ...base, feePct: 0, adPct: 10 }), { net: 81.3, fee: 0, ship: 0, ads: 8.13, fulfil: 8, pay: 1.5, cost: 40, profit: 23.67, seller: 51.84, ours: 11.83 }));
check('seller + 2ACE always equals cost + profit', [7, 13.37, 99.99, 250, 1234.56].every((g) => {
  const r = m.payout({ gross: g, cost: 3.33, fulfil: 5.5, feePct: 11, adPct: 7 }); return Math.abs(r.seller + r.ours - (r.cost + r.profit)) < 0.005;
}));
check('a loss is shared, the extra grosz on 2ACE', (() => { const r = m.payout({ gross: 30, cost: 40, fulfil: 8, feePct: 10 }); return r.profit < 0 && r.ours <= r.profit / 2 && r.seller < r.cost; })());

const minA = m.minimumGross({ cost: 40, fulfil: 8, feePct: 10, adPct: 8, payPct: 2 });
check('minimum price example is 76.43 gross', minA === 76.43);
check('at the minimum the profit is not negative', m.payout({ gross: minA, cost: 40, fulfil: 8, feePct: 10, adPct: 8, payPct: 2 }).profit >= 0);
check('one grosz below the minimum loses money', m.payout({ gross: 76.42, cost: 40, fulfil: 8, feePct: 10, adPct: 8, payPct: 2 }).profit < 0);
check('no minimum when fees and ads take everything', m.minimumGross({ cost: 1, fulfil: 1, feePct: 60, adPct: 30 }) === null);

// The real Allegro report (squishy toy, 91 units): 24.41 PLN per unit with delivery, commission 14.6%, Smart! delivery 2.20 PLN,
// promotion and ads 25.2%. Unlimited ads lose money on such a product; within our 8% limit it is the minimum price that decides.
const toy = { gross: 24.41, cost: 9, fulfil: 3.2, feePct: 14.6, shipFee: 2.2, payPct: 0 };
check('real Allegro toy with 25% ads loses money', m.payout({ ...toy, adPct: 25.2 * 1.23 }).profit < 0);
check('channel delivery is a cost line', m.payout({ ...toy, adPct: 8 }).ship === 2.2 && m.payout({ ...toy, adPct: 8, shipFee: 0 }).profit - m.payout({ ...toy, adPct: 8 }).profit > 2.19);
check('channel delivery raises the minimum price', m.minimumGross({ ...toy, adPct: 8 }) > m.minimumGross({ ...toy, adPct: 8, shipFee: 0 }));

check('slider: 25% of 200 PLN against 5.50 PLN', same(m.compare({ gross: 200, ourFee: 5.5 }), { theirs: 50, ours: 5.5, keepMore: 44.5 }));
check('slider: no live price, no made-up number', same(m.compare({ gross: 200, ourFee: null }), { theirs: 50, ours: null, keepMore: null }));

const page = fs.readFileSync(ROOT + '/pricing.html', 'utf8');
check('live prices come from storage_tariff', /rest\/v1\/rpc\/storage_tariff/.test(page) && /headers:h/.test(page));
check('uses the shared maths module', page.includes("from '/assets/pricing/payout.js'"));
check('owner-confirmed facts only (D24)', ['No setup fee', 'No minimum orders', 'No long contract'].every((s) => page.includes(s)));
check('Plan 2 is not claimed as live', page.includes('Coming soon · pilot') && page.includes('We plan to sell'));
check('no "only one in Poland" claim, no competitor named', !/only (one|company)|jedyn|Miller|Becker/i.test(page));
check('motion respects reduced-motion', page.includes('prefers-reduced-motion'));
check('Arabic offered on the page', /data-i18n-langs="ar"/.test(page));
check('SEO block generated', page.includes('<title>Pricing and plans | 2ACE</title>'));
check('in the sitemap', fs.readFileSync(ROOT + '/sitemap.xml', 'utf8').includes('https://2ace.pl/pricing<'));
check('linked from the homepage and the calculator', fs.readFileSync(ROOT + '/index.html', 'utf8').includes('href="/pricing"') && fs.readFileSync(ROOT + '/calculator.html', 'utf8').includes('href="/pricing"'));

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
