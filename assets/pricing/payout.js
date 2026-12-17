// The money behind /pricing. Pure functions, no page code, so tests/ui/pricing.test.mjs checks the same numbers the page shows.
// sellForYou() is the live offer (decision D25): 2ACE keeps a % of the gross price, the seller pays packing and delivery per order.
// payout() and minimumGross() below are the older D24 profit-split maths, kept for the internal price check.
// Plan 2 ("We sell for you", decision D24): the goods stay the seller's until a consumer buys; then 2ACE buys the unit and resells it.
// The seller receives the agreed cost price plus a share of the profit, where
//   profit = sale net - channel fee - delivery the channel charges us - ads - pick and pack - payment fee - cost price.
// "ads" includes every paid promotion (Allegro Ads, featured-offer commission, Google Ads), capped per product.
// shipFee is the delivery a channel charges the seller per order (e.g. Allegro Smart!).
// Channel and payment fees are a % of the gross price (what the buyer pays); ads are a % of the net price.
// All amounts are PLN, rounded to the grosz. The channel rates here are EXAMPLES for the website, not quotes.

// Round half up to 2 decimals without binary surprises (4.065 -> 4.07).
export const round2 = (x) => Number(Math.round(Number(x + 'e2')) + 'e-2');

export const CHANNELS = {
  allegro: { name: 'Allegro', feePct: 10, shipFee: 2.2 },   // example Smart! delivery charge per order
  ebay: { name: 'eBay', feePct: 12, shipFee: 0 },
  google: { name: 'Google Shopping', feePct: 0, shipFee: 0 },
  shop: { name: '2acetech.pl', feePct: 0, shipFee: 0 },
};

export const DEFAULTS = { vatPct: 23, adPct: 8, payPct: 1.5, sellerShare: 0.5 };

// One sale under Plan 2. Returns every line of the waterfall.
export function payout({ gross, cost, fulfil, feePct, shipFee = 0, adPct = DEFAULTS.adPct, payPct = DEFAULTS.payPct, vatPct = DEFAULTS.vatPct, sellerShare = DEFAULTS.sellerShare }) {
  const net = round2(gross / (1 + vatPct / 100));
  const fee = round2(gross * feePct / 100);
  const ads = round2(net * adPct / 100);
  const pay = round2(gross * payPct / 100);
  const ship = round2(shipFee);
  const profit = round2(net - fee - ship - ads - fulfil - pay - cost);
  // 2ACE's share is rounded down to the grosz, so an odd grosz always goes to the seller.
  const ours = Math.floor(round2(profit * (1 - sellerShare) * 100)) / 100;
  const seller = round2(cost + profit - ours);
  return { net, fee, ship, ads, fulfil: round2(fulfil), pay, cost: round2(cost), profit, seller, ours };
}

// The lowest gross price at which the profit is not below zero (rounded up to the grosz). Listing below it is refused.
export function minimumGross({ cost, fulfil, feePct, shipFee = 0, adPct = DEFAULTS.adPct, payPct = DEFAULTS.payPct, vatPct = DEFAULTS.vatPct }) {
  const perGross = (1 - adPct / 100) / (1 + vatPct / 100) - feePct / 100 - payPct / 100;
  if (perGross <= 0) return null;   // fees and ads take everything: no price works
  let g = Math.ceil(round2((cost + fulfil + shipFee) / perGross * 100)) / 100;
  while (payout({ gross: g, cost, fulfil, feePct, shipFee, adPct, payPct, vatPct }).profit < 0) g = round2(g + 0.01);
  while (g > 0.01 && payout({ gross: round2(g - 0.01), cost, fulfil, feePct, shipFee, adPct, payPct, vatPct }).profit >= 0) g = round2(g - 0.01);   // amounts are rounded per line, so check the grosz below too
  return g;
}

// The slider: what a seller pays per order under a commission model versus our pick and pack price.
// commission: % of the gross price (logistics are billed on top under that model, so they are left out of both sides).
export function compare({ gross, commissionPct = 25, ourFee }) {
  const theirs = round2(gross * commissionPct / 100);
  const ours = ourFee == null ? null : round2(ourFee);
  return { theirs, ours, keepMore: ours == null ? null : round2(theirs - ours) };
}

// D25: "Sell in Poland without your own seller account".
// 2ACE keeps 25% of the gross price (30% in high-commission categories), at least 12 PLN per unit, all-in.
// The seller also pays packing and delivery per order (net), by parcel size. One unit per order here.
export const SELL = { sharePct: 25, highSharePct: 30, minShare: 12, vatPct: 23, delivery: { s: 15, m: 18, l: 25 }, returnFee: 10, setsBelow: 49.9 };

export function sellForYou({ gross, parcel = 's', high = false, vatPct = SELL.vatPct }) {
  const delivery = SELL.delivery[parcel];
  if (delivery == null) throw new Error('unknown parcel ' + parcel);
  const net = round2(gross / (1 + vatPct / 100));
  const vat = round2(gross - net);
  const sharePct = high ? SELL.highSharePct : SELL.sharePct;
  const share = round2(Math.max(SELL.minShare, gross * sharePct / 100));
  const stays = round2(net - share - delivery);
  return { gross: round2(gross), vat, net, sharePct, share, delivery, stays, staysPct: gross > 0 ? round2(stays / gross * 100) : 0, minApplied: share === SELL.minShare && gross * sharePct / 100 < SELL.minShare };
}
