// deno test supabase/functions/_shared/listingRules.test.ts
import { parse, problems } from './listingRules.ts';
const eq = (a: unknown, b: unknown, m: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const good = { title: 'Lampa biurkowa LED z regulacją jasności i ładowarką USB', bullets: ['a b', 'c d', 'e f', 'g h'], intro: 'Zdanie pierwsze. Zdanie drugie.', features: ['x', 'y', 'z'], spec_rows: [['Moc', '8 W'], ['Kolor', 'Biały'], ['Zasilanie', 'Sieciowe']], tags: ['lampa', 'biurko', 'led'], category: ['Dom'], brand: null };

Deno.test('a listing that follows the standard has no problems', () => eq(problems(good), [], 'problems'));
Deno.test('each rule is enforced', () => {
  eq(problems({ ...good, title: 'Za krótki' }).length, 1, 'short title');
  eq(problems({ ...good, title: 'Lampa biurkowa LED z REGULACJĄ jasności i ładowarką USB' }).some((x) => /capital/.test(x)), true, 'caps');
  eq(problems({ ...good, intro: 'Lampa z gwarancją. Pasuje wszędzie.' }).some((x) => /forbidden/.test(x)), true, 'guarantee');
  eq(problems({ ...good, bullets: ['a'] }).length, 1, 'bullets');
  eq(problems({ ...good, tags: ['a', 'a', 'b'] }).length, 1, 'tags');
});
Deno.test('parse takes JSON out of a code fence and cleans a brand of "null"', () => {
  const p = parse('```json\n' + JSON.stringify({ ...good, brand: 'NoEnName', short_bullets: undefined }) + '\n```');
  eq(p?.title, good.title, 'title'); eq(p?.brand, null, 'brand'); eq(p?.spec_rows.length, 3, 'rows');
  eq(parse('nothing here'), null, 'not json');
});
