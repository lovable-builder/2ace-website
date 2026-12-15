import { makeLimiter } from './rateLimit.ts';

const assertEquals = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); };
const req = (ip: string) => new Request('https://x.test/', { headers: { 'x-forwarded-for': ip } });

Deno.test('allows up to max calls a minute per address, then blocks', () => {
  const limited = makeLimiter(3);
  const r = [1, 2, 3, 4].map(() => limited(req('1.1.1.1'), 1000));
  assertEquals(r, [false, false, false, true]);
  assertEquals(limited(req('2.2.2.2'), 1000), false);
});

Deno.test('the window resets after a minute', () => {
  const limited = makeLimiter(1);
  assertEquals(limited(req('1.1.1.1'), 0), false);
  assertEquals(limited(req('1.1.1.1'), 1000), true);
  assertEquals(limited(req('1.1.1.1'), 61000), false);
});
