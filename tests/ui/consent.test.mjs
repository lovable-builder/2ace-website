// Cookie consent (assets/consent.js): the banner on a first visit, the three choices, the footer link, and the stored choice.
import { ROOT } from '../lib/root.mjs';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
let pass = 0, fail = 0; const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || !x ? '' : '  -> ' + x)); };
const src = fs.readFileSync(ROOT + '/assets/consent.js', 'utf8');

async function visit(store = {}, html = '<!DOCTYPE html><html lang="en"><body><footer><a href="#cookie-settings" data-cookie-settings data-cc-label>Cookie settings</a></footer></body></html>') {
  const dom = new JSDOM(html, { url: 'https://2ace.pl/', runScripts: 'outside-only' });
  for (const [k, v] of Object.entries(store)) dom.window.localStorage.setItem(k, v);
  dom.window.eval(src);
  await new Promise((r) => setTimeout(r, 20));
  return dom.window;
}
const btn = (w, a) => w.document.querySelector(`#ace-cc button[data-a=${a}]`);

// ---- first visit ----
let w = await visit();
ok('a first-time visitor sees the banner straight away', !!w.document.getElementById('ace-cc') && /privacy/i.test(w.document.getElementById('ace-cc').textContent));
ok('reject is as easy as accept: both are buttons on the first screen', !!btn(w, 'accept') && !!btn(w, 'reject') && !!btn(w, 'custom'));
ok('nothing is stored or allowed before a choice', w.localStorage.getItem('ace_consent') === null && w.ACE_CONSENT.allowed('analytics') === false);
ok('the page translator is told to leave the banner alone', w.document.getElementById('ace-cc').getAttribute('translate') === 'no');
let seen = null; w.ACE_CONSENT.onChange((c) => { seen = c; });
btn(w, 'accept').click();
let c = JSON.parse(w.localStorage.getItem('ace_consent'));
ok('accept all stores the choice and closes the banner', c.analytics === true && c.marketing === true && c.v === 1 && !w.document.getElementById('ace-cc'));
ok('listeners hear about the choice, and allowed() reflects it', seen && seen.analytics === true && w.ACE_CONSENT.allowed('marketing') === true);

// ---- returning visitor ----
w = await visit({ ace_consent: JSON.stringify({ v: 1, analytics: false, marketing: false, ts: 'x' }) });
ok('a returning visitor is not asked again', !w.document.getElementById('ace-cc'));
ok('their saved choice is respected', w.ACE_CONSENT.allowed('analytics') === false);

// ---- reject all, and a broken saved value ----
w = await visit({ ace_consent: '{broken' });
ok('a corrupt saved choice counts as no choice: the banner shows again', !!w.document.getElementById('ace-cc'));
btn(w, 'reject').click();
c = JSON.parse(w.localStorage.getItem('ace_consent'));
ok('reject all stores everything off', c.analytics === false && c.marketing === false);

// ---- customize ----
w = await visit();
btn(w, 'custom').click();
const panel = w.document.getElementById('ace-cc');
ok('customize opens the settings: necessary is fixed, analytics and marketing start off', panel.classList.contains('panel') && !w.document.getElementById('ace-cc-an').checked && !w.document.getElementById('ace-cc-mk').checked && /always on/i.test(panel.textContent));
w.document.getElementById('ace-cc-an').checked = true;
btn(w, 'save').click();
c = JSON.parse(w.localStorage.getItem('ace_consent'));
ok('saving keeps exactly what was switched on', c.analytics === true && c.marketing === false);

// ---- the footer link ----
w = await visit({ ace_consent: JSON.stringify({ v: 1, analytics: true, marketing: false, ts: 'x' }) });
w.document.querySelector('[data-cookie-settings]').click();
ok('the footer link reopens the settings with the saved choice', !!w.document.querySelector('#ace-cc.panel') && w.document.getElementById('ace-cc-an').checked === true && w.document.getElementById('ace-cc-mk').checked === false);
w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
ok('Escape closes the settings when a choice already exists', !w.document.getElementById('ace-cc'));

// ---- language ----
w = await visit({ ace_lang: 'pl' });
ok('the banner and the footer link follow the chosen language', /Akceptuję/.test(w.document.getElementById('ace-cc').textContent) && w.document.querySelector('[data-cc-label]').textContent === 'Ustawienia plików cookie');

// ---- every public page carries the script, and the footer link ----
const pages = ['index', 'about', 'book', 'quote', 'terms', 'privacy', 'news/index', 'help', 'login', 'account'];
for (const p of pages) { const h = fs.readFileSync(`${ROOT}/${p}.html`, 'utf8'); ok(`${p}: loads the consent script`, h.includes('/assets/consent.js')); }
for (const p of ['index', 'about', 'book', 'quote', 'terms', 'privacy', 'news/index']) { const h = fs.readFileSync(`${ROOT}/${p}.html`, 'utf8'); ok(`${p}: footer has a Cookie settings link`, /href="#cookie-settings"/.test(h)); }
for (const p of ['app/index', 'web/index']) { const h = fs.readFileSync(`${ROOT}/${p}.html`, 'utf8'); ok(`${p}: loads the consent script`, h.includes('/assets/consent.js')); }
console.log(`${pass} passed, ${fail} failed`);
