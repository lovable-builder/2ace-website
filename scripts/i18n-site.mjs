// Every piece of English text on the public website that assets/i18n.js translates, and how complete the catalogues are.
// The keys come from running assets/i18n.js in "collect" mode over each page (so they are exactly what it looks up in the
// browser), plus DYNAMIC: the messages the pages' own scripts write later.
//
//   node scripts/i18n-site.mjs              summary: keys, missing and unused translations per language
//   node scripts/i18n-site.mjs --missing pl the keys Polish still lacks, as JSON (fill them in assets/i18n/pl.json)
//   node scripts/i18n-site.mjs --merge ar file.json   add translations from a JSON file {english: translation}, checking links and placeholders
//   node scripts/i18n-site.mjs --sort       rewrite the catalogues sorted by key, without unused entries
// Needs `npm install` once inside tests/ (for jsdom). After changing a page, run this and translate what is missing.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const root = new URL('../', import.meta.url);
const require = createRequire(new URL('tests/package.json', root));
const { JSDOM } = require('jsdom');

export const LANGS = ['pl', 'zh', 'ar'];

// A language may cover only some pages. The pages in SCOPE.ar.pages get an Arabic catalogue and switch to right-to-left
// (they carry data-i18n-langs="ar" on <html>); a page not listed stays English in Arabic.
// A language not listed here covers every page.
export const SCOPE = {
  ar: {
    pages: ['index.html', 'fulfillment-poland.html', 'sell-in-poland.html', 'china-to-europe.html', 'calculator.html', 'pricing.html', 'quote.html', 'about.html',
      'login.html', 'account.html', 'help.html', 'privacy.html', 'terms.html'],
    news: true,   // and the news pages (news/*.html)
    dynamic: ['index', 'login', 'countries', 'account', 'calculator', 'pricing', 'quote', 'menu'],
  },
};
export const PAGES = [
  'index.html', 'about.html', 'calculator.html', 'pricing.html', 'fulfillment-poland.html', 'china-to-europe.html', 'sell-in-poland.html', 'quote.html', 'help.html', 'privacy.html', 'terms.html', 'login.html', 'account.html',
  ...fs.readdirSync(new URL('news/', root)).filter((f) => f.endsWith('.html')).sort().map((f) => 'news/' + f),
];

// Text the pages' scripts write after loading. {name} stands for a value filled in at runtime.
export const DYNAMIC_BY = {
  index: [
  // index.html: loader, signed-in greeting, contact form
  'LOADING {pct}%', 'READY', 'Dashboard', 'Welcome', 'Welcome, {name}',
  'Please add your name and a valid email.', 'Sending...', 'Sent', 'Sent. We reply from hello@2ace.pl within one working day.',
  'Could not send. Please try again or email hello@2ace.pl.',
  ],
  login: [
  // login.html
  'Create your account', 'Welcome back', 'One account for your plan, stock, orders and billing.', 'Log in to see your plan, stock and orders.',
  'Wrong email or password.', 'Please confirm your email first. Check your inbox for the link.', 'That email already has an account. Try logging in.',
  'Too many attempts. Please wait a minute and try again.', 'Enter your email and password.', 'Logging in...', 'Enter your full name.',
  'Enter a valid email.', 'Use at least 8 characters for the password.', 'Enter your company name.', 'Select your country.',
  'Select your voivodeship.', 'Creating account...', 'Check your inbox. We sent a confirmation link to {email}.',
  'Type your email above first, then click Forgot password.', 'If that email has an account, a reset link is on its way.',
  'Use at least 8 characters.', 'Password updated. Taking you to your dashboard...',
  ],
  countries: [
  // countries.js (login and account): the country list and tax number labels
  'Select country', 'Select voivodeship', 'Tax / VAT number', 'Poland', 'Germany', 'Czechia', 'Slovakia', 'Lithuania', 'Netherlands',
  'France', 'Italy', 'Spain', 'Ukraine', 'Türkiye', 'United Kingdom', 'United States', 'China', 'United Arab Emirates', 'Other country',
  'PVM code (VAT)', 'EDRPOU code', 'Vergi No (tax ID)', 'VAT / Company No.', 'Unified Social Credit Code', 'TRN (tax ID)',
  'Business registration number', 'Registration number',
  ],
  account: [
  // account.html
  'Signed in as {email}', 'Company created. You can now upload a logo.', 'Could not create company: {error}', 'Could not load invoices: {error}',
  'Could not process the image', 'Could not remove the logo.', 'Could not save: {error}', 'Could not upload: {error}', 'Enter the company name.',
  'Enter your name.', 'Loading invoices...', 'Logo removed.', 'Logo updated.',
  'No company is linked to this account yet. Fill in the details below and save to create it. You can then upload a logo.',
  'No invoices yet. They appear here after your first payment.', 'No subscription yet. Build a plan to get started.',
  'Not saved: you do not have permission to edit this company.', 'Only the account owner or finance role can edit company details.',
  'Opening billing portal...', 'Password changed.', 'Remove your logo?', 'Saved.', 'Saving...', 'Select a country.',
  'That file is not a valid image', 'That file is too large. Pick one under 4 MB.', 'Uploading...', 'Use a PNG, JPG or WebP image.',
  'Subscription: {status}', 'Subscription: {status} · renews {date}', 'Subscription: {status} · ends {date}',
  'active', 'trialing', 'past_due', 'canceled', 'unpaid', 'incomplete', 'paid', 'open', 'void', 'View',
  ],
  calculator: [
  'Ends in {d}d {h}h {m}m {s}s', 'Then {low}–{high} PLN/month. Net of VAT. Final quote in writing.', 'First month free', 'First {n} months free', 'New customers', 'New customers · up to {m3} m³', '{low}–{high} PLN in the first month', '{low}–{high} PLN/month in the first {n} months', 'Free up to {m3} m³ during the offer. Then {low}–{high} PLN/month. Net of VAT. Final quote in writing.', 'Free for the first month', 'Free for the first {n} months', 'Sale', 'was {price} PLN', 'Sale ends {date}',
  // calculator.html
  "Calculating…", "Each further item in the same return: +{extra} PLN", "Checking live storage pricing. Net of VAT.", "Contact us for storage planning", "Contact us to plan storage", "Contact us to plan this quantity", "Enter a valid quantity", "Estimated range, net of VAT. Final quote in writing.", "Live estimate unavailable", "The pricing service is not reachable. Request a firm written quote for current pricing.", "Online estimates support up to 100,000 units per line. Use the contact form below for larger quantities.", "This quantity is above the self-service capacity estimate. Use the contact form below and we will help plan the space and timing.", "Use a non-negative whole number for each carton or pallet quantity.", "Sending…", "Sent. We will contact you to plan the storage required.", "Sent. We will reply with a firm quote.", "You use {pct}% of usable storage", "{low}–{high} PLN/month", "from {price} PLN per order", "XS {xs} · S {s} · M {m} · L {l} PLN · +{extra} PLN per extra item", "{price} PLN per unit", "Pallet dispatch {pallet} PLN · heavy items +{heavy} PLN", "{price} PLN per order", "from {price} PLN per return", "{price} PLN with inspection", "{price} PLN per pallet", "{price} PLN per carton", "{price} PLN per hour", "EU pallets · 120 × 80 cm", "Cartons on shelves", "Qty", "Pallet height cm", "L cm", "W cm", "H cm", "Remove line",
  ],
  pricing: [
  // pricing.html
  "2ACE share (minimum {price})", "2ACE share ({pct}%)", "That is {pct}% of the price the customer pays.", "At this price nothing stays with you. Choose a higher price or sell a set.", "{units} units a month: {amount} for you, before storage.", "What does this mean?", "Parcel XS", "Parcel S", "Parcel M", "Parcel L", "Each extra item in the same box", "Return", "Storage", "By the shelf space your cartons take", "Smallest monthly storage bill", "New customers", "Relabelling", "{price} per order", "{price} per item", "{price} per return", "{price} per month", "{price} per unit", "First month of storage free", "First {n} months of storage free", "A new label on each item, for example a barcode or a Polish label, or several items put together into a set.", "Live from our price list. Prices in PLN, net of VAT.", "Live prices are unavailable right now. See the calculator or ask us.", "Up to 0.5 kg, longest side up to 35 cm. For example jewellery, a phone case or cosmetics.", "Up to 1 kg, longest side up to 40 cm. For example a T-shirt, a book or a small toy.", "Up to 5 kg, longest side up to 60 cm. For example shoes or a small kitchen appliance.", "Up to 10 kg, longest side up to 80 cm. Heavier or bigger parcels are priced on request.", "The parcel price includes the first item. Each further item packed in the same box adds this fee. Example: a customer buys 3 phone cases that fit in one XS parcel, so you pay the XS price plus 2 extra items.", "If your goods take very little space, the storage bill for the month is at least this amount.",
  ],
  quote: [
  // quote.html
  'Please fill in the fields marked with *.',
  ],
  menu: [
  // the language menu
  'Language',
  ],
};
export const DYNAMIC = Object.values(DYNAMIC_BY).flat();

const I18N_JS = fs.readFileSync(new URL('assets/i18n.js', root), 'utf8');

// The keys assets/i18n.js looks up on one page, before any of the page's own scripts run.
export function pageKeys(file) {
  const html = fs.readFileSync(new URL(file, root), 'utf8');
  const dom = new JSDOM(html, { url: 'https://2ace.pl/' + file, runScripts: 'outside-only' });
  const w = dom.window;
  w.eval('window.ACE_I18N_COLLECT = true;\n' + I18N_JS);
  w.aceI18n.collectHead();
  w.aceI18n.translate(w.document.body);
  const keys = w.aceI18n.keys();
  w.close();
  return keys;
}

export function allKeys(lang) {
  const sc = lang && SCOPE[lang];
  const by = new Map();
  for (const f of sc ? [...sc.pages, ...(sc.news ? PAGES.filter((x) => x.startsWith('news/')) : [])] : PAGES) for (const k of pageKeys(f)) if (!by.has(k)) by.set(k, f);
  for (const g of sc ? sc.dynamic : Object.keys(DYNAMIC_BY)) for (const k of DYNAMIC_BY[g]) if (!by.has(k)) by.set(k, 'script');
  return by;
}

export const catalogPath = (l) => new URL('assets/i18n/' + l + '.json', root);
export const readCatalog = (l) => (fs.existsSync(catalogPath(l)) ? JSON.parse(fs.readFileSync(catalogPath(l), 'utf8')) : {});

if (import.meta.url === new URL(process.argv[1], 'file://').href) {
  const arg = process.argv[2];
  if (arg === '--missing') {
    const cat = readCatalog(process.argv[3]), keys = allKeys(process.argv[3]);
    const out = {};
    for (const [k, f] of keys) if (!cat[k]) (out[f] ??= []).push(k);
    console.log(JSON.stringify(out, null, 1));
  } else if (arg === '--keys') {
    console.log(JSON.stringify(Object.fromEntries(allKeys(process.argv[3])), null, 1));
  } else if (arg === '--merge') {
    const l = process.argv[3], add = JSON.parse(fs.readFileSync(process.argv[4], 'utf8')), keys = allKeys(l), cat = readCatalog(l);
    const marks = (x) => (x.match(/<\/?\d+\/?>|\{\w+\}/g) || []).sort().join(' ');
    let n = 0; const bad = [];
    for (const [k, v] of Object.entries(add)) {
      if (!keys.has(k)) { bad.push('not a key: ' + k); continue; }
      if (typeof v !== 'string' || !v.trim() || marks(k) !== marks(v)) { bad.push('links/placeholders differ: ' + k); continue; }
      cat[k] = v; n++;
    }
    fs.writeFileSync(catalogPath(l), JSON.stringify(cat, null, 1) + '\n');
    console.log('merged ' + n + ', rejected ' + bad.length); bad.forEach((b) => console.log('  ' + b));
  } else if (arg === '--sort') {
    for (const l of LANGS) {
      const cat = readCatalog(l), out = {};
      for (const k of [...allKeys(l).keys()].sort()) if (cat[k]) out[k] = cat[k];
      fs.writeFileSync(catalogPath(l), JSON.stringify(out, null, 1) + '\n');
    }
  } else {
    console.log(allKeys().size + ' keys on ' + PAGES.length + ' pages');
    for (const l of LANGS) {
      const keys = allKeys(l), cat = readCatalog(l);
      const missing = [...keys.keys()].filter((k) => !cat[k]), unused = Object.keys(cat).filter((k) => !keys.has(k));
      console.log(l + ': ' + missing.length + ' missing, ' + unused.length + ' unused');
    }
  }
}
