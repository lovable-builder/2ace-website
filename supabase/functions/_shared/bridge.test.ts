// deno test supabase/functions/_shared/bridge.test.ts
import { bearer, errorBody, routePath, statusFor, validSku } from './bridge.ts';
const assertEquals = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };

Deno.test('routePath finds the API path under any prefix', () => {
  assertEquals(routePath('/functions/v1/bridge-api/v1/pair'), '/pair');
  assertEquals(routePath('/bridge-api/v1/connection/'), '/connection');
  assertEquals(routePath('/v1/connection/rotate-key'), '/connection/rotate-key');
});

Deno.test('bearer accepts only a well-formed bridge key', () => {
  assertEquals(bearer('Bearer ace_bk_live_' + 'a'.repeat(43)), 'ace_bk_live_' + 'a'.repeat(43));
  assertEquals(bearer('Bearer eyJhbGciOi'), '');
  assertEquals(bearer(null), '');
  assertEquals(bearer('ace_bk_live_' + 'a'.repeat(43)), '');
});

Deno.test('error codes map to the contract statuses and the body has a request id', () => {
  assertEquals(statusFor('invalid_code'), 400);
  assertEquals(statusFor('unauthorized'), 401);
  assertEquals(statusFor('something_else'), 500);
  assertEquals(errorBody('not_found', 'x', 'r1').error.request_id, 'r1');
});

Deno.test('validSku accepts URL-safe skus only', () => {
  assertEquals(validSku('AB-1.x_9'), true);
  assertEquals(validSku('a b'), false);
  assertEquals(validSku('../x'), false);
  assertEquals(validSku(''), false);
  assertEquals(validSku('x'.repeat(61)), false);
});
