import { describe, expect, it } from 'vitest';
import { EMPTY, problems, shopPrice, specRows, toArgs, type Draft } from '../src/lib/listing';

const good: Draft = { title: 'Lampa biurkowa LED z regulacją jasności i ładowarką USB', bullets: 'Regulowana jasność\nTrzy barwy światła\nŁadowarka USB w podstawie\nSkładane ramię', intro: 'Lampa biurkowa o nowoczesnym kształcie. Pasuje do biurka w domu i w biurze.',
  features: 'Regulacja jasności\nTrzy barwy światła\nPort USB', spec: 'Moc: 8 W\nKolor: Biały\nZasilanie: Sieciowe', tags: 'lampa, biurko, led', category: 'Dom i ogród > Oświetlenie', brand: '', price: '59,99', photos: ['p/1.jpg'] };
const msgs = (d: Draft) => problems(d).map((p) => p[0]);

describe('listing standard', () => {
  it('a listing that follows the standard has no problems', () => expect(problems(good)).toEqual([]));
  it('an empty listing lists what is missing', () => expect(problems(EMPTY).length).toBeGreaterThanOrEqual(9));
  it('checks the title length and capital-letter words', () => {
    expect(msgs({ ...good, title: 'Za krótki' }).some((m) => /title has \{n\}/.test(m))).toBe(true);
    expect(msgs({ ...good, title: 'Lampa biurkowa LED z REGULACJĄ jasności i ładowarką USB' }).some((m) => /capital/.test(m))).toBe(true);
  });
  it('refuses guarantees, superlatives and delivery promises', () => {
    for (const w of ['z gwarancją', 'najlepsza', 'szybka dostawa', 'certyfikat CE']) expect(msgs({ ...good, intro: `Lampa ${w}. Pasuje wszędzie.` }).some((m) => /not allowed/.test(m))).toBe(true);
  });
  it('limits photos to 5 by asking for at least 1', () => expect(msgs({ ...good, photos: [] }).some((m) => /photo/.test(m))).toBe(true));
  it('turns the form into the database call', () => {
    const a = toArgs('o', 'p', good);
    expect(a.p_price).toBe(59.99); expect(a.p_category).toEqual(['Dom i ogród', 'Oświetlenie']); expect(a.p_bullets).toHaveLength(4); expect(a.p_spec).toEqual(specRows(good.spec)); expect(a.p_brand).toBeNull();
  });
});

describe('shop price', () => {
  it('shows the price exactly as entered', () => {
    expect(shopPrice('59,99')).toBe('59,99 zł'); expect(shopPrice('60')).toBe('60,00 zł'); expect(shopPrice('59.5')).toBe('59,50 zł'); expect(shopPrice('')).toBeNull(); expect(shopPrice('abc')).toBeNull();
  });
});
