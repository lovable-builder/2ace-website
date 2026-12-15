import { bearer, isUuid } from './validate.ts';
import { SITE, TEAM_INBOX } from './env.ts';


const ok = (c: unknown, m: string) => { if (!c) throw new Error(m); };

Deno.test('isUuid accepts uuids and rejects everything else', () => {
  ok(isUuid('0b9e8c2a-1f3d-4c5b-8a7e-123456789abc'), 'uuid');
  ok(!isUuid('nope') && !isUuid(null) && !isUuid(42) && !isUuid("0b9e8c2a-1f3d-4c5b-8a7e-123456789ab'"), 'not uuid');
});

Deno.test('env defaults are the production site and team inbox', () => {
  ok(SITE.startsWith('http'), 'site is a URL');
  ok(TEAM_INBOX.includes('@'), 'inbox is an address');
});

Deno.test('bearer strips the scheme, any case, and tolerates a missing header', () => {
  ok(bearer(new Request('http://x', { headers: { authorization: 'Bearer abc.def' } })) === 'abc.def', 'bearer');
  ok(bearer(new Request('http://x', { headers: { authorization: 'bearer abc' } })) === 'abc', 'lowercase');
  ok(bearer(new Request('http://x')) === '', 'none');
});
