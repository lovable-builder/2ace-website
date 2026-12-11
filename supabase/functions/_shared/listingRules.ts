// The shop's listing standard (docs/bridge/listings-design.md). The same rules run in the database (listing_problems) and in the seller's screen
// (web/src/lib/listing.ts); this copy checks what the AI writes before the seller ever sees it.
export type Listing = { title: string; bullets: string[]; intro: string; features: string[]; spec_rows: string[][]; tags: string[]; category: string[]; brand: string | null };

const FORBIDDEN = /aliexpress|alibaba|china|chin(?:y|ą|ach|om)(?![\p{L}])|gwarancj|certyf|(?<![\p{L}])CE(?![\p{L}])|FCC|RoHS|dostaw|wysył|wysyl|najlepsz|najtańsz|numer\s*1|bezkonkurenc/iu;
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

export function problems(l: Listing): string[] {
  const e: string[] = [];
  const title = l.title.trim(), n = [...title].length;
  if (n < 45 || n > 65) e.push(`title has ${n} characters (need 45-65)`);
  if (title.split(/\s+/).some((w) => /^[A-ZĄĆĘŁŃÓŚŹŻ]{5,}$/u.test(w.replace(/[,.]/g, '')))) e.push('title has a word in capital letters');
  if (l.bullets.length < 4 || l.bullets.length > 6) e.push(`${l.bullets.length} short points (need 4-6)`);
  if (l.bullets.some((b) => words(b) > 10)) e.push('a short point is over 10 words');
  const sent = (l.intro.match(/[.!?](\s|$)/g) || []).length;
  if (sent < 2 || sent > 3) e.push(`intro has ${sent} sentences (need 2-3)`);
  if (l.features.length < 3 || l.features.length > 8) e.push('features need 3-8 items');
  if (l.spec_rows.length < 3) e.push('specification needs 3+ rows');
  const tags = l.tags.map((t) => t.toLowerCase());
  if (tags.length < 3 || tags.length > 5 || new Set(tags).size !== tags.length) e.push('tags need 3-5 distinct items');
  if (l.category.length < 1 || l.category.length > 3) e.push('category needs 1-3 levels');
  const m = [l.title, l.intro, l.bullets.join(' '), l.features.join(' '), l.tags.join(' '), l.spec_rows.flat().join(' ')].join(' ').match(FORBIDDEN);
  if (m) e.push(`forbidden word: ${m[0]}`);
  return e;
}

// The model's answer may be wrapped in a code fence; take the first JSON object and shape it.
export function parse(text: string): Listing | null {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(text.slice(a, b + 1)) as Record<string, unknown>;
    const arr = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
    const rows = Array.isArray(j.spec_rows) ? j.spec_rows.filter((r) => Array.isArray(r) && r.length >= 2).map((r) => [String(r[0]).trim(), String(r[1]).trim()]) : [];
    const brand = typeof j.brand === 'string' && j.brand.trim() && !/^(null|brak|none|noenname)$/i.test(j.brand.trim()) ? j.brand.trim() : null;
    return { title: String(j.title ?? '').trim(), bullets: arr(j.bullets ?? j.short_bullets), intro: String(j.intro ?? '').trim(), features: arr(j.features), spec_rows: rows, tags: arr(j.tags), category: arr(j.category).slice(0, 3), brand };
  } catch { return null; }
}

export const PROMPT = `Jesteś redaktorem sklepu internetowego 2acetech.pl. Na podstawie faktów podanych przez sprzedawcę napisz ofertę produktu po polsku.
ZASADY:
- Używaj WYŁĄCZNIE faktów od sprzedawcy. Niczego nie wymyślaj. Brak danych = pomiń.
- Bez obietnic dostawy, bez gwarancji, bez certyfikatów i norm (CE, FCC, RoHS), bez superlatywów ("najlepszy", "numer 1").
- Tytuł: 45-65 znaków, bez słów pisanych WIELKIMI literami (akronimy LED, USB, RGB są dozwolone), bez upychania słów kluczowych.
- bullets: 4-6 krótkich punktów, każdy max 10 słów.
- intro: 2-3 zdania.
- features: 3-8 cech.
- spec_rows: co najmniej 3 wiersze [nazwa, wartość], tylko potwierdzone dane.
- tags: 3-5 różnych polskich tagów.
- category: ścieżka kategorii, 1-3 poziomy, po polsku.
- brand: tylko prawdziwa marka podana przez sprzedawcę, inaczej null.
Odpowiedz WYŁĄCZNIE obiektem JSON: {"title":"","bullets":[],"intro":"","features":[],"spec_rows":[["",""]],"tags":[],"category":[],"brand":null}`;
