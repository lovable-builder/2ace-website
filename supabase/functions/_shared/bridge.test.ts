// deno test supabase/functions/_shared/bridge.test.ts
import { bearer, lineIdentity, uniqueSkus, validAin, errorBody, routePath, statusFor, validRefundIdempotencyKey, validReturnIdempotencyKey, validSku, validateOrderPricesRequest, validateRefundRequest, validateReturnRequest } from './bridge.ts';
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

Deno.test('return API validation accepts the v1.2 payload and exact idempotency key', () => {
  const parsed = validateReturnRequest({
    external_ref: 'WD-1234',
    order_external_ref: 'WC-1801',
    reason: 'Changed my mind',
    buyer: { name: 'Jan Nowak', phone: '+48600100200', line1: 'Prosta 1', postal: '00-001', city: 'Warszawa', country: 'PL', email: 'jan@example.pl' },
    lines: [{ sku: 'ABC-1', qty: 1 }],
  });
  assertEquals(parsed.ok, true);
  assertEquals(parsed.ok && parsed.value.lines, [{ sku: 'ABC-1', qty: 1 }]);
  assertEquals(validReturnIdempotencyKey('return:WD-1234', 'WD-1234'), true);
  assertEquals(validReturnIdempotencyKey('return:WD-1235', 'WD-1234'), false);
  assertEquals(validReturnIdempotencyKey(null, 'WD-1234'), false);
});

Deno.test('return API validation rejects malformed references and lines', () => {
  const valid = {
    external_ref: 'WD-1234',
    order_external_ref: 'WC-1801',
    reason: '',
    buyer: { name: 'Jan Nowak', phone: '+48600100200', line1: 'Prosta 1', postal: '00-001', city: 'Warszawa', country: 'PL' },
    lines: [{ sku: 'ABC-1', qty: 1 }],
  };
  assertEquals(validateReturnRequest({ ...valid, external_ref: '1234' }).ok, false);
  assertEquals(validateReturnRequest({ ...valid, lines: [{ sku: 'ABC-1', qty: 1.5 }] }).ok, false);
  assertEquals(validateReturnRequest({ ...valid, lines: [{ sku: 'ABC-1', qty: 1 }, { sku: ' ABC-1 ', qty: 2 }] }).ok, false);
  assertEquals(validateReturnRequest({ ...valid, buyer: { ...valid.buyer, email: 'not-an-email' } }).ok, false);
});

Deno.test('refund API validation accepts the v1.3 payload and the exact idempotency key', () => {
  const parsed = validateRefundRequest({
    external_ref: 'RF-77', order_external_ref: 'WC-1801', refunded_at: '2026-12-15T10:00:00+01:00',
    lines: [{ sku: ' ABC-1 ', qty: 1, line_gross: 49.99, line_net: 40.64, tax_percent: 23 }, { sku: 'ABC-2', line_gross: '5.00', tax_percent: '23' }],
  });
  assertEquals(parsed.ok, true);
  if (parsed.ok) {
    assertEquals(parsed.value.refunded_at, '2026-12-15T09:00:00.000Z');
    assertEquals(parsed.value.lines, [{ sku: 'ABC-1', qty: 1, line_gross: 49.99, line_net: 40.64, tax_percent: 23 }, { sku: 'ABC-2', qty: 0, line_gross: 5, line_net: null, tax_percent: 23 }]);
  }
  assertEquals(validRefundIdempotencyKey('refund:RF-77', 'RF-77'), true);
  assertEquals(validRefundIdempotencyKey('return:RF-77', 'RF-77'), false);
  assertEquals(statusFor('refund_exceeds_order'), 422);
});

Deno.test('refund API validation rejects bad references, amounts and lines', () => {
  const valid = { external_ref: 'RF-1', order_external_ref: 'WC-1', lines: [{ sku: 'ABC-1', qty: 1, line_gross: 10, tax_percent: 23 }] };
  const bad = (patch: Record<string, unknown>) => assertEquals(validateRefundRequest({ ...valid, ...patch }).ok, false);
  bad({ external_ref: 'WD-1' });
  bad({ order_external_ref: '1' });
  bad({ currency: 'EUR' });
  bad({ refunded_at: 'yesterday' });
  bad({ lines: [] });
  bad({ lines: [{ sku: 'ABC-1', qty: 1, line_gross: -1, tax_percent: 23 }] });
  bad({ lines: [{ sku: 'ABC-1', qty: 1, line_gross: 10.001, tax_percent: 23 }] });
  bad({ lines: [{ sku: 'ABC-1', qty: 1, line_gross: 10, tax_percent: 123 }] });
  bad({ lines: [{ sku: 'ABC-1', qty: 1, line_gross: 10, line_net: 11, tax_percent: 23 }] });
  bad({ lines: [{ sku: 'ABC-1', qty: 1.5, line_gross: 10, tax_percent: 23 }] });
  bad({ lines: [{ sku: 'ABC-1', qty: 1, tax_percent: 23 }] });
  bad({ lines: [{ sku: 'ABC-1', qty: 1, line_gross: 1, tax_percent: 23 }, { sku: 'ABC-1', qty: 1, line_gross: 1, tax_percent: 23 }] });
});

Deno.test('late order prices: whole lines with gross and VAT, in PLN', () => {
  const ok = validateOrderPricesRequest({ currency: 'PLN', lines: [{ sku: ' ABC-1 ', qty: 2, line_gross: '99.98', tax_percent: '23', currency: 'PLN' }] });
  assertEquals(ok.ok, true);
  if (ok.ok) assertEquals(ok.value.lines, [{ sku: 'ABC-1', qty: 2, line_gross: 99.98, line_net: null, tax_percent: 23 }]);
  const bad = (lines: unknown[], extra: Record<string, unknown> = {}) => assertEquals(validateOrderPricesRequest({ lines, ...extra }).ok, false);
  bad([]);
  bad([{ sku: 'ABC-1', qty: 0, line_gross: 1, tax_percent: 23 }]);
  bad([{ sku: 'ABC-1', qty: 1, tax_percent: 23 }]);
  bad([{ sku: 'ABC-1', qty: 1, line_gross: 1, tax_percent: 23, currency: 'EUR' }]);
  bad([{ sku: 'ABC-1', qty: 1, line_gross: 1, line_net: 2, tax_percent: 23 }]);
  bad([{ sku: 'ABC-1', qty: 1, line_gross: 1, tax_percent: 23 }, { sku: 'ABC-1', qty: 1, line_gross: 1, tax_percent: 23 }]);
  bad([{ sku: 'ABC-1', qty: 1, line_gross: 1, tax_percent: 23 }], { currency: 'EUR' });
});

Deno.test('v1.5: a line may name its product by AIN', () => {
  assertEquals(validAin('2A-000123'), true);
  assertEquals(validAin(' 2a-000123 '), true);
  assertEquals(validAin('5901234123457'), false);
  assertEquals(lineIdentity({ ain: '2a-000123' }), { sku: '', ain: '2A-000123' });
  assertEquals(lineIdentity({ sku: 'ABC-1', ain: '2A-000123' }), { sku: 'ABC-1', ain: '2A-000123' });
  assertEquals(lineIdentity({ sku: 'ABC-1' }), { sku: 'ABC-1' });
  assertEquals(lineIdentity({ ain: '5901234123457' }), null);
  assertEquals(lineIdentity({}), null);
  const ret = { external_ref: 'WD-1', order_external_ref: 'WC-1', reason: '', buyer: { name: 'A', phone: '1', line1: 'x', postal: '00-001', city: 'W', country: 'PL' } };
  const r = validateReturnRequest({ ...ret, lines: [{ ain: '2A-000123', qty: 1 }] });
  assertEquals(r.ok && r.value.lines, [{ sku: '', ain: '2A-000123', qty: 1 }]);
  assertEquals(validateReturnRequest({ ...ret, lines: [{ ain: '2A-000123', qty: 1 }, { ain: '2a-000123', qty: 1 }] }).ok, false);
  assertEquals(validateReturnRequest({ ...ret, lines: [{ ain: 'EAN-1', qty: 1 }] }).ok, false);
  const rf = validateRefundRequest({ external_ref: 'RF-1', order_external_ref: 'WC-1', lines: [{ ain: '2A-000123', qty: 1, line_gross: 10, tax_percent: 23 }] });
  assertEquals(rf.ok && rf.value.lines[0].ain, '2A-000123');
  const pr = validateOrderPricesRequest({ lines: [{ sku: 'ABC-1', ain: '2A-000123', qty: 1, line_gross: 10, tax_percent: 23 }] });
  assertEquals(pr.ok && pr.value.lines[0], { sku: 'ABC-1', ain: '2A-000123', qty: 1, line_gross: 10, line_net: null, tax_percent: 23 });
  assertEquals(uniqueSkus([{ sku: 'A' }, { sku: 'A' }]), false);
  assertEquals(uniqueSkus([{ sku: 'A' }, { sku: 'B' }]), true);
  assertEquals(statusFor('ain_unknown'), 422);
  assertEquals(statusFor('ain_mismatch'), 422);
});
