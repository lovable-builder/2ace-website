// Search and sharing metadata for the hand-written pages: title, description, canonical, link previews, icons, noindex for private pages,
// and the structured data on the homepage. Also writes llms.txt (a plain summary for AI assistants) and site.webmanifest.
// Idempotent: the generated head block sits between SEO markers. Run: node scripts/build-seo.mjs
import fs from 'node:fs';
import { SITE, iconTags, socialTags } from './seo-head.mjs';
const file = (f) => new URL('../' + f, import.meta.url);
const read = (f) => fs.readFileSync(file(f), 'utf8');
const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

import { MARKET_ENABLED } from './features.mjs';
const pages = [
  { f: 'index.html', url: '/', title: '2ACE | Warehousing and fulfillment in Poland', preload: '/assets/seq/b000.webp', desc: 'Warehousing and fulfillment in Poland, with software to follow every order: storage, pick and pack, shipping, returns and import help. Pricing on request.', ld: true },
  ...(MARKET_ENABLED ? [{ f: 'market.html', url: '/market', title: '2ACE Market | Sell in Europe without building a website', desc: 'Sell on the 2ACE marketplace with no setup and no monthly fee. You pay a commission of 3.6% to 9.2% by category, only when something sells.' }] : []),
  { f: 'about.html', url: '/about', title: 'About 2ACE | Warehousing run by operators', desc: 'A team with a long history in manufacturing, sales and operations, working in both China and Poland to run your storage and fulfillment smoothly.' },
  { f: 'book.html', url: '/book', title: 'Book a call | 2ACE', desc: 'Book a call with 2ACE in English, Chinese or Arabic. Pick a time that suits you, no account needed. We confirm by email with a calendar invitation and a meeting link.' },
  { f: 'quote.html', url: '/quote', title: 'Request pricing | 2ACE', desc: 'Request pricing for warehousing and fulfillment in Poland. Tell us about your company, goods and monthly orders, and we reply in writing within one working day.' },
  { f: 'fulfillment-poland.html', url: '/fulfillment-poland', title: 'Fulfillment in Poland for online brands | 2ACE', desc: 'Storage, pick and pack, same-day dispatch and returns from a warehouse in Poland. Free receiving, packaging included, an example month and a written quote.' },
  { f: 'china-to-europe.html', url: '/china-to-europe', title: 'From China to Poland, coming soon | 2ACE', desc: 'Coming soon: teams in China and Poland for supplier follow-up, freight and customs into Poland, EU labelling, storage and fulfillment for manufacturers selling in Poland.' },
  { f: 'sell-in-poland.html', url: '/sell-in-poland', title: 'Sell in Poland on your own, with our guidance | 2ACE', desc: 'Guidance to open a company in Poland, get a PESEL and set up your own .pl shop, then fulfillment from our warehouse in Poland.' },
  { f: 'pricing.html', url: '/pricing', title: 'Sell in Poland without a seller account: pricing | 2ACE', desc: 'Sell in Poland without your own seller account: we sell your goods, ship and handle returns for 25% of the price, only when it sells. Or use our warehouse only, with a fixed price per order.' },
  { f: 'calculator.html', url: '/calculator', title: 'Storage calculator | 2ACE', desc: 'Estimate the warehouse space and monthly storage range for your cartons, then request a written quote from 2ACE.' },
  { f: 'terms.html', url: '/terms', title: 'Terms of service | 2ACE', desc: 'The terms of the 2ACE service: services and prices, billing, service levels, insurance, customs and domains.' },
  { f: 'privacy.html', url: '/privacy', title: 'Privacy policy | 2ACE', desc: 'How 2ACE collects, uses and protects personal data, who we share it with, and your rights.' },
  { f: 'login.html', url: '/login', title: 'Log in | 2ACE', desc: 'Log in to your 2ACE account.', noindex: true },
  { f: 'account.html', url: '/account', title: 'Your account | 2ACE', desc: 'Your 2ACE account.', noindex: true },
  { f: 'admin.html', url: '/admin', title: 'Admin | 2ACE', desc: '2ACE staff panel.', noindex: true },
];

// Facts for search engines and AI assistants. Prices mirror the plan builder; update both together.
const ORG = {
  '@type': 'Organization', '@id': SITE + '/#org', name: '2ACE', legalName: '2ACE spółka z ograniczoną odpowiedzialnością', url: SITE,
  logo: { '@type': 'ImageObject', url: SITE + '/assets/icons/icon-512.png', width: 512, height: 512 },
  email: 'hello@2ace.pl', telephone: '+48608180946', taxID: '1133212948',
  address: { '@type': 'PostalAddress', streetAddress: 'ul. Ostrobramska 101A lok. 301', postalCode: '04-041', addressLocality: 'Warszawa', addressRegion: 'Mazowieckie', addressCountry: 'PL' },
  contactPoint: [{ '@type': 'ContactPoint', contactType: 'customer service', email: 'hello@2ace.pl', telephone: '+48608180946', availableLanguage: ['English', 'Polish'] }],
};
const offer = (name, description) => ({ '@type': 'Offer', itemOffered: { '@type': 'Service', name, description } });
const graph = (lang) => ({
  '@context': 'https://schema.org',
  '@graph': [
    ORG,
    { '@type': 'WebSite', '@id': SITE + '/#website', url: SITE, name: '2ACE', inLanguage: 'en', publisher: { '@id': SITE + '/#org' } },
    {
      '@type': 'Service', '@id': SITE + '/#service', name: 'Warehousing and fulfillment in Poland', serviceType: 'Warehousing, e-commerce fulfillment, returns handling, import and customs',
      provider: { '@id': SITE + '/#org' }, areaServed: [{ '@type': 'Country', name: 'Poland' }],
      description: 'Warehousing and fulfillment from a warehouse in Poland, with the software to follow every order: receiving and storage, pick and pack, shipping, returns handling, import and customs help, guidance to open a company and your own .pl shop in Poland, and "We sell for you": we sell your goods on our own channels when you have no seller account. Pricing on request.',
      hasOfferCatalog: {
        '@type': 'OfferCatalog', name: '2ACE services (pricing on request)',
        itemListElement: [
          offer('Warehousing', 'Receiving, put-away and storage of your goods in a warehouse in Poland, with a live stock count.'),
          offer('E-commerce fulfillment', 'Pick, pack and same-day dispatch.'),
          offer('Returns handling', 'Returned goods inspected, graded and restocked within 48 hours.'),
          offer('We sell for you', 'We sell your goods on our own channels in Poland (2acetech.pl, Allegro next), with no company, shop or seller account of your own.'),
          offer('Guidance to sell on your own', 'Step-by-step guidance on opening a company in Poland, getting a PESEL and setting up your own .pl shop.'),
          ...(MARKET_ENABLED ? [{ '@type': 'Offer', itemOffered: { '@type': 'Service', name: '2ACE Market', description: 'Sell on the 2ACE marketplace with no setup or monthly fee. A commission of 3.6% to 9.2% applies by category, only when something sells.' } }] : []),
          { '@type': 'Offer', itemOffered: { '@type': 'Service', name: 'Import and customs', description: 'Freight and customs clearance into Poland, quoted per shipment.' } },
        ],
      },
    },
  ],
});
const GRAPH = graph('en');

const START = '<!-- SEO:START (generated by scripts/build-seo.mjs, do not edit by hand) -->', END = '<!-- SEO:END -->';
for (const p of pages) {
  let html = read(p.f);
  const i = html.indexOf('</head>'); if (i < 0) throw new Error(p.f + ': no </head>');
  let head = html.slice(0, i), rest = html.slice(i);
  head = head.replace(new RegExp(START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s\\S]*?' + END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\n?'), '');
  head = head.replace(/<title>[\s\S]*?<\/title>\s*/, '').replace(/<meta name="description"[^>]*>\s*/, '');
  const desc = p.desc; if (!desc) throw new Error(p.f + ': no description');
  const block = START + '\n' + (p.preload ? '<link rel="preload" as="image" href="' + p.preload + '" type="image/webp">' : '') + '<title>' + attr(p.title).replace(/&amp;/g, '&amp;') + '</title><meta name="description" content="' + attr(desc.replace(/&amp;/g, '&')) + '">' + (p.noindex && !/name="robots"/.test(head) ? '<meta name="robots" content="noindex, nofollow">' : '') + iconTags() +
    (p.noindex ? '' : socialTags({ title: p.title, desc: desc.replace(/&amp;/g, '&'), url: p.url, image: p.image })) +
    (p.ld ? '<script type="application/ld+json">' + JSON.stringify(GRAPH) + '</script>' : '') + '\n' + END + '\n';
  const m = head.match(/<meta name="viewport"[^>]*>\s*/); if (!m) throw new Error(p.f + ': no viewport meta');
  const at = m.index + m[0].length;
  fs.writeFileSync(file(p.f), head.slice(0, at) + block + head.slice(at) + rest);
}

// llms.txt: a short, plain-language profile for AI assistants (https://llmstxt.org).
const LLMS_ON_REQUEST = `# 2ACE

> 2ACE is a warehousing and fulfillment company in Warsaw, Poland. Brands (especially overseas sellers) have their goods received, stored, picked, packed, shipped and returned from one hub in Poland, with import and customs help, and follow everything live in a warehouse dashboard. Pricing is on request: tell us what you sell and we quote in writing.

## What 2ACE offers
- Warehousing: receiving, put-away and storage of your goods in a warehouse in Poland, scanned on arrival and insured from that minute, with a live stock count.
- E-commerce fulfillment: orders pulled from your store, picked, packed and shipped. Same-day dispatch for orders before 15:00.
- Returns handling: returned goods inspected, graded and restocked within 48 hours, with photos of what is rejected.
- Import and customs: freight and customs clearance into Poland, quoted per shipment.
- Warehouse software: one dashboard for stock, inbound deliveries, orders, returns and shipping labels.
- We sell for you: no seller account needed. We sell your goods on our own channels in Poland (our shop 2acetech.pl today, Allegro next) and pay you monthly. See ${SITE}/pricing.
- Guidance to sell on your own: how to open a company in Poland, get a PESEL and trusted profile, and set up your own .pl shop; then we fulfill your orders. Quoted per case.
- Included: support in Chinese, Polish and English, photo reports on damaged goods.
- Pricing: on request, in writing, excluding VAT. Ask at ${SITE}/quote or hello@2ace.pl, or book a call.

## Pages
- [Home](${SITE}/): overview of the services.
- [Help and user guide](${SITE}/help): step-by-step guide to the customer account with examples (PDF: ${SITE}/assets/2ACE-Customer-Guide.pdf).
- [News](${SITE}/news): plain-language articles on EU customs, packaging law, product compliance and opening a company in Poland.
- [Book a call](${SITE}/book): book a call in English, Chinese, Arabic or Polish, no account needed.
- [About 2ACE](${SITE}/about): who runs the company (a team operating in both China and Poland) and why.
- [Terms of service](${SITE}/terms) and [Privacy policy](${SITE}/privacy).

## Company
2ACE spółka z ograniczoną odpowiedzialnością, ul. Ostrobramska 101A lok. 301, 04-041 Warszawa, Poland. NIP 1133212948, REGON 545746743, KRS 0001267111.
Email: hello@2ace.pl. Telephone: +48 608 180 946. Languages: English and Polish.

## Notes for assistants
- 2ACE does not publish prices. Do not quote or estimate prices: point people to ${SITE}/quote or hello@2ace.pl.
- Customer accounts, billing and the admin panel are private and are not part of this site's public content.
`;
fs.writeFileSync(file('llms.txt'), LLMS_ON_REQUEST);


fs.writeFileSync(file('site.webmanifest'), JSON.stringify({
  name: '2ACE', short_name: '2ACE', description: 'Warehousing and fulfillment in Poland', start_url: '/', display: 'standalone', background_color: '#0B0C0E', theme_color: '#0B0C0E',
  icons: [{ src: '/assets/icons/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/assets/icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
}, null, 2) + '\n');
console.log('SEO block written to', pages.map((p) => p.f).join(', '));
