// The shop's listing standard (docs/bridge/listings-design.md). The database applies the same rules; this gives the seller live feedback while typing.
export type Draft = { title: string; bullets: string; intro: string; features: string; spec: string; tags: string; category: string; brand: string; price: string; photos: string[] };
export const EMPTY: Draft = { title: '', bullets: '', intro: '', features: '', spec: '', tags: '', category: '', brand: '', price: '', photos: [] };
export const MAX_LISTING_PHOTOS = 5;

export const lines = (s: string): string[] => s.split('\n').map((x) => x.trim()).filter(Boolean);
export const commas = (s: string): string[] => s.split(',').map((x) => x.trim()).filter(Boolean);
export const specRows = (s: string): string[][] => lines(s).map((l) => { const i = l.indexOf(':'); return i < 0 ? [l, ''] : [l.slice(0, i).trim(), l.slice(i + 1).trim()]; });
export const path = (s: string): string[] => s.split('>').map((x) => x.trim()).filter(Boolean);
export const words = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

const FORBIDDEN = /aliexpress|alibaba|china|chin(?:y|ą|ach|om)(?![\p{L}])|gwarancj|certyf|(?<![\p{L}])CE(?![\p{L}])|FCC|RoHS|dostaw|wysył|wysyl|najlepsz|najtańsz|numer\s*1|bezkonkurenc/iu;

// i18n
const M = {
  title_len: 'The title has {n} characters (it needs 45 to 65)',
  title_caps: 'The title has a word in capital letters',
  bullets_n: 'You have {n} short points (you need 4 to 6)',
  bullet_long: 'A short point is over 10 words',
  intro_n: 'The introduction has {n} sentences (it needs 2 or 3)',
  features_n: 'Features: you need 3 to 8',
  spec_n: 'The specification table needs at least 3 rows',
  tags_n: 'Tags: 3 to 5, all different',
  category_n: 'Choose a category (1 to 3 levels)',
  price: 'Enter a price',
  photo: 'Add at least 1 photo (5 at most)',
  forbidden: 'The text has a word that is not allowed (guarantees, certificates, delivery promises, superlatives): {w}',
};

// Each problem is [english text, values] so the screen can translate it.
export function problems(d: Draft): [string, Record<string, string | number>?][] {
  const e: [string, Record<string, string | number>?][] = [];
  const title = d.title.trim(), n = [...title].length;
  if (n < 45 || n > 65) e.push([M.title_len, { n }]);
  if (title.split(/\s+/).some((w) => /^[A-ZĄĆĘŁŃÓŚŹŻ]{5,}$/u.test(w.replace(/[,.]/g, '')))) e.push([M.title_caps]);
  const b = lines(d.bullets);
  if (b.length < 4 || b.length > 6) e.push([M.bullets_n, { n: b.length }]);
  if (b.some((x) => words(x) > 10)) e.push([M.bullet_long]);
  const sent = (d.intro.match(/[.!?](\s|$)/g) || []).length;
  if (sent < 2 || sent > 3) e.push([M.intro_n, { n: sent }]);
  const f = lines(d.features);
  if (f.length < 3 || f.length > 8) e.push([M.features_n]);
  if (specRows(d.spec).length < 3) e.push([M.spec_n]);
  const tg = commas(d.tags);
  if (tg.length < 3 || tg.length > 5 || new Set(tg.map((x) => x.toLowerCase())).size !== tg.length) e.push([M.tags_n]);
  const c = path(d.category);
  if (c.length < 1 || c.length > 3) e.push([M.category_n]);
  if (!(Number(d.price.replace(',', '.')) > 0)) e.push([M.price]);
  if (d.photos.length < 1) e.push([M.photo]);
  const blob = [d.title, d.intro, d.bullets, d.features, d.tags, d.spec].join(' ');
  const m = blob.match(FORBIDDEN);
  if (m) e.push([M.forbidden, { w: m[0] }]);
  return e;
}

export const toArgs = (org: string, product: string, d: Draft) => ({
  p_org: org, p_product: product, p_title: d.title, p_bullets: lines(d.bullets), p_intro: d.intro, p_features: lines(d.features), p_spec: specRows(d.spec),
  p_tags: commas(d.tags), p_category: path(d.category), p_brand: d.brand.trim() || null, p_price: d.price.trim() ? Number(d.price.replace(',', '.')) : null, p_photos: d.photos,
});

export type Row = { id: string; product_id: string; status: string; title: string; bullets: string[]; intro: string; features: string[]; spec_rows: string[][]; tags: string[]; category: string[]; brand: string | null; price_pln: number | null; photo_paths: string[]; review_note: string | null; inventory_ok: boolean; removed_reason?: string | null; shop_edit_note?: string | null };
export const fromRow = (r: Row): Draft => ({ title: r.title, bullets: r.bullets.join('\n'), intro: r.intro, features: r.features.join('\n'), spec: r.spec_rows.map((x) => x[0] + ': ' + x[1]).join('\n'), tags: r.tags.join(', '), category: r.category.join(' > '), brand: r.brand || '', price: r.price_pln == null ? '' : String(r.price_pln), photos: r.photo_paths });

// What the shop will charge: rounded up to .99 like the rest of the shop (59.99 stays, 60.00 becomes 60.99).
export const shopPrice = (raw: string): string | null => {
  const p = Number(raw.replace(',', '.'));
  return p > 0 ? (Math.ceil(p - 0.99) + 0.99).toFixed(2).replace('.', ',') + ' zł' : null;
};
