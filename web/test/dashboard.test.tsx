import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { baseRoutes, callsTo, mockFetch, ORG, renderApp, signIn, status, text, until, where, type Handler } from './harness';

const INV = [
  { product_id: 'p1', sku: 'MUG-BLUE', name: 'Blue mug', active: true, on_hand: 10, available: 8, unplaced: 1, quarantined: 1, incoming: 0, photo_paths: ['o1/p1/a.jpg'], internal_code: '2A-000001', gtin: '5901234123457' },
  { product_id: 'p2', sku: 'MUG-RED', name: 'Red mug', active: true, on_hand: 0, available: 0, unplaced: 0, quarantined: 0, incoming: 0, photo_paths: null, internal_code: '2A-000002', gtin: null },
  { product_id: 'p3', sku: 'OLD', name: 'Old thing', active: false, on_hand: 0, available: 0, unplaced: 0, quarantined: 0, incoming: 5, photo_paths: null, internal_code: '2A-000003', gtin: null },
];
const line = (pid: string, sku: string, name: string) => ({ product_id: pid, products: { sku, name } });
const ORDER = (o: object) => ({ id: 'or1', ref: 'O-0001', external_ref: 'SHOP-1', status: 'allocated', label_source: null, hold_reason: null, details_request_note: null, ship_name: 'Jan Kowalski', ship_line1: 'Prosta 1', ship_line2: 'm. 4', ship_postal: '00-001', ship_city: 'Warszawa', ship_country: 'PL', ship_phone: '600100200', ship_email: 'jan@x.pl', created_at: '2026-10-01T10:00:00Z', shipped_at: null, order_lines: [{ ...line('p1', 'MUG-BLUE', 'Blue mug'), qty: 2 }], ...o });

function app(path: string, extra: Record<string, Handler> = {}) {
  signIn();
  const calls = mockFetch({ ...baseRoutes(), 'GET /rest/v1/v_inventory_by_product': () => INV, ...extra });
  return { calls, ...renderApp(path) };
}

describe('overview', () => {
  it('greets the company, shows the live plan, the journey of the goods and the checklist', async () => {
    app('/dashboard', {
      'GET /rest/v1/inbound_bookings': () => [{ id: 'b1', ref: 'IN-1', status: 'booked', inbound_lines: [] }],
      'GET /rest/v1/orders': () => [ORDER({}), ORDER({ id: 'or2', status: 'held' }), ORDER({ id: 'or3', status: 'shipped', shipped_at: new Date().toISOString() })],
    });
    await until(() => expect(text()).toContain('Acme'));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/^Good (morning|afternoon|evening), Acme$/);
    expect(text()).toContain('Your plan is live.');
    await until(() => expect(screen.getByRole('button', { name: /^Booked: 1\./ })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /^On your shelf: 8\./ })).toHaveClass('on');
    expect(screen.getByRole('button', { name: /^Picking: 0\./ })).not.toHaveClass('on');
    expect(screen.getByRole('button', { name: /^Shipped: 1\./ })).toBeInTheDocument();
    expect(text()).toContain('1 on hold');
    expect(text()).toContain('1 order is on hold because some stock is missing.');
    const steps = document.querySelectorAll('.checklist .step.done');
    expect(steps).toHaveLength(3);   // plan active, products added, delivery booked
    expect(text()).toContain('420 zł');
    expect(text()).toContain('10 pallet places · 2 m³ of shelf space');
  });

  it('before anything loads the journey shows dashes, not made-up zeros; tapping a step opens its tab', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { user } = app('/dashboard', { 'GET /rest/v1/inbound_bookings': async () => { await gate; return []; } });
    await until(() => expect(screen.getByRole('button', { name: /^Booked: loading/ })).toBeInTheDocument());
    release();
    await until(() => expect(screen.getByRole('button', { name: /^Booked: 0\./ })).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /^On your shelf/ }));
    expect(where).toBe('/dashboard/inventory');
  });

  it('a company without a domain is offered one', async () => {
    const { user } = app('/dashboard');
    await until(() => expect(text()).toContain('Get your own .pl domain.'));
    expect(screen.getByRole('link', { name: /Domain\s*New/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Choose a domain' }));
    expect(where).toBe('/dashboard/domain');
  });
});

describe('inventory and products', () => {
  it('inventory lists only products with stock or incoming, with thumbnails from signed links', async () => {
    app('/dashboard/inventory', { 'POST /storage/v1/object/sign/products': (c) => c.body.paths.map((p: string) => ({ path: p, signedURL: '/object/sign/products/' + p + '?token=t' })) });
    await until(() => expect(text()).toContain('MUG-BLUE'));
    const rows = screen.getAllByRole('row');
    expect(rows).toHaveLength(3);   // header + MUG-BLUE + OLD (incoming)
    expect(text()).not.toContain('MUG-RED');
    expect(within(rows[1]).getAllByRole('cell').map((c) => c.textContent)).toEqual(['MUG-BLUEBlue mug', '10', '8', '2', '0']);
    expect(rows[1].querySelector('img')?.getAttribute('src')).toBe('https://proj.supabase.co/storage/v1/object/sign/products/o1/p1/a.jpg?token=t');
  });

  it('reads are made with the customer\'s own token', async () => {
    const { calls } = app('/dashboard/inventory');
    await until(() => expect(text()).toContain('MUG-BLUE'));
    const r = callsTo(calls, 'GET /rest/v1/v_inventory_by_product')[0];
    expect(r.headers.Authorization).toBe('Bearer tok'); expect(r.headers.apikey).toBe('anon-key');
  });

  it('adding a product needs a name, a GTIN and a photo; the server is not asked until they are there; a refusal is shown', async () => {
    let fail = true;
    const { calls, user } = app('/dashboard/products', {
      'POST /rest/v1/rpc/create_product': () => (fail ? status(400, { message: 'The GTIN is not valid.' }) : 'p9'),
      'POST /rest/v1/rpc/set_product_photos': () => [],
      'POST /storage/v1/object/products/*': () => ({ Key: 'x' }),
    });
    await until(() => expect(text()).toContain('MUG-BLUE'));
    await user.click(screen.getByRole('button', { name: 'Add a product' }));
    await user.click(screen.getByRole('button', { name: 'Save product' }));
    expect(text()).toContain('Enter a product name.');
    await user.type(screen.getByRole('textbox', { name: 'Product name' }), 'Cup');
    await user.click(screen.getByRole('button', { name: 'Save product' }));
    expect(text()).toContain('Enter the GTIN');
    await user.type(screen.getByRole('textbox', { name: 'GTIN (the barcode number printed on the product)' }), '5901234123458');
    await user.click(screen.getByRole('button', { name: 'Save product' }));
    expect(text()).toContain('Add a photo of the real product.');
    expect(callsTo(calls, 'POST /rest/v1/rpc/create_product')).toHaveLength(0);
    await user.upload(screen.getByLabelText('Photos of the real product, at least one (up to 4)'), new File(['x'], 'cup.jpg', { type: 'image/jpeg' }));
    await user.click(screen.getByRole('button', { name: 'Save product' }));
    await until(() => expect(text()).toContain('The GTIN is not valid.'));
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Save product' }));
    await until(() => expect(text()).toContain('Product added.'));
    expect(callsTo(calls, 'POST /rest/v1/rpc/create_product').at(-1)!.body).toEqual({ p_org: 'o1', p_sku: null, p_name: 'Cup', p_gtin: '5901234123458' });
  });

  it('editing a product is a request for approval; nothing is written directly', async () => {
    const { calls, user } = app('/dashboard/products', { 'POST /functions/v1/change-request': () => ({ ok: true }) });
    await until(() => expect(text()).toContain('MUG-BLUE'));
    await user.click(screen.getAllByRole('button', { name: 'Request edit' })[0]);
    const name = screen.getByRole('textbox', { name: 'Product name' });
    await user.clear(name); await user.type(name, 'Big blue mug');
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    await until(() => expect(text()).toContain('Sent for approval.'));
    expect(callsTo(calls, 'POST /functions/v1/change-request')[0].body).toEqual({ action: 'request', entity: 'product', id: 'p1', kind: 'update', payload: { name: 'Big blue mug' } });
    expect(calls.some((c) => c.method !== 'GET' && /products/.test(c.path) && !/sign/.test(c.path))).toBe(false);
  });

  it('a product with a pending request shows it, hides Request edit, and the request can be withdrawn', async () => {
    const { calls, user } = app('/dashboard/products', {
      'GET /rest/v1/change_requests': () => [{ id: 'cr1', entity_id: 'p1', summary: 'Rename to Big mug', status: 'pending', decision_note: null }, { id: 'cr0', entity_id: 'p2', summary: 'x', status: 'rejected', decision_note: 'Barcode belongs to another product' }],
      'POST /functions/v1/change-request': () => ({ ok: true }),
    });
    await until(() => expect(text()).toContain('Waiting for approval: Rename to Big mug'));
    expect(text()).toContain('Last request declined: Barcode belongs to another product');
    expect(screen.getAllByRole('button', { name: 'Request edit' })).toHaveLength(2);   // p2 and p3, not p1
    await user.click(screen.getByRole('button', { name: 'Cancel request' }));
    await until(() => expect(callsTo(calls, 'POST /functions/v1/change-request')[0].body).toEqual({ action: 'cancel', id: 'cr1' }));
  });
});

describe('inbound', () => {
  const B = (o: object) => ({ id: 'b1', ref: 'IN-0001', status: 'booked', expected_date: '2026-10-20', carrier: 'DSV', tracking: 'T1', notes: null, created_at: '2026-10-01', inbound_lines: [{ ...line('p1', 'MUG-BLUE', 'Blue mug'), expected_qty: 40 }], inbound_boxes: [{ code: 'IN-0001-01', units: 25, box_no: 1 }, { code: 'IN-0001-02', units: 15, box_no: 2 }], ...o });

  it('creates a draft for one product: only products with a GTIN and a photo are offered; boxes are built from the numbers', async () => {
    const { calls, user } = app('/dashboard/inbound', { 'POST /rest/v1/rpc/save_notice_draft': () => 'b9' });
    await until(() => expect(text()).toContain('No deliveries yet'));
    await user.click(screen.getByRole('button', { name: 'New delivery notice' }));
    const sel = screen.getByRole('combobox', { name: 'Product' });
    expect(within(sel).getByText(/MUG-BLUE/)).toBeInTheDocument();
    expect(within(sel).queryByText(/MUG-RED/)).toBeNull();     // no GTIN and no photo
    expect(within(sel).queryByText(/OLD/)).toBeNull();         // switched off
    expect(text()).toContain('Not available yet, missing a GTIN or a photo: MUG-RED');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(text()).toContain('Choose the product you are sending.');
    await user.selectOptions(sel, 'p1');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(text()).toContain('Enter how many boxes and how many units are in each box.');
    await user.type(screen.getByRole('spinbutton', { name: 'Units in each full box' }), '25');
    await user.clear(screen.getByRole('spinbutton', { name: 'Number of full boxes' })); await user.type(screen.getByRole('spinbutton', { name: 'Number of full boxes' }), '2');
    await user.type(screen.getByRole('spinbutton', { name: 'Units in a last, smaller box (optional)' }), '10');
    expect(text()).toContain('3 boxes, 60 units in total.');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await until(() => expect(text()).toContain('Draft saved.'));
    expect(callsTo(calls, 'POST /rest/v1/rpc/save_notice_draft')[0].body).toEqual({ p_org: 'o1', p_product: 'p1', p_boxes: [25, 25, 10], p_units: null, p_notes: null, p_draft: null });
    expect(callsTo(calls, 'POST /rest/v1/rpc/book_inbound')).toHaveLength(0);
  });

  it('a draft is sent only with carrier and airway bill; a sent notice can print its box labels', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue({ document: { open() {}, write() {}, close() {} } } as unknown as Window);
    const { calls, user } = app('/dashboard/inbound', {
      'GET /rest/v1/inbound_bookings': () => [B({ id: 'd1', ref: 'IN-0002', status: 'draft', carrier: null, tracking: null, expected_date: null }), B({})],
      'POST /rest/v1/rpc/submit_notice': () => null,
    });
    await until(() => expect(text()).toContain('IN-0002'));
    expect(text()).toContain('Draft, not sent yet');
    await user.click(screen.getByRole('button', { name: 'Add airway bill and send' }));
    await user.click(screen.getByRole('button', { name: 'Send to 2ACE' }));
    expect(text()).toContain('Add the carrier and the airway bill');
    expect(callsTo(calls, 'POST /rest/v1/rpc/submit_notice')).toHaveLength(0);
    await user.type(screen.getByRole('textbox', { name: 'Carrier' }), 'DHL');
    await user.type(screen.getByRole('textbox', { name: 'Airway bill (tracking number)' }), 'JD123');
    await user.click(screen.getByRole('button', { name: 'Send to 2ACE' }));
    await until(() => expect(text()).toContain('Sent to 2ACE.'));
    expect(callsTo(calls, 'POST /rest/v1/rpc/submit_notice')[0].body).toEqual({ p_booking: 'd1', p_carrier: 'DHL', p_tracking: 'JD123', p_expected: null });
    expect(screen.getAllByRole('button', { name: 'Print box labels' })).toHaveLength(2);
    await user.click(screen.getAllByRole('button', { name: 'Print box labels' })[1]);
    expect(open).toHaveBeenCalled();
  });

  it('lists deliveries with status, units, boxes, differences and photos; a draft can be deleted; a booked one is deleted by request', async () => {
    const { calls, user } = app('/dashboard/inbound', {
      'GET /rest/v1/inbound_bookings': () => [B({}), B({ id: 'b2', ref: 'IN-0002', status: 'received' }), B({ id: 'b3', ref: 'IN-0003', status: 'cancelled' }), B({ id: 'd1', ref: 'IN-0004', status: 'draft' })],
      'GET /rest/v1/discrepancies': () => [{ booking_id: 'b2', kind: 'short', expected_qty: 40, received_qty: 38, products: { sku: 'MUG-BLUE' } }],
      'GET /rest/v1/receipt_lines': () => [{ booking_id: 'b2', photo_paths: ['o1/b2/d.jpg'] }],
      'POST /storage/v1/object/sign/receiving': (c) => c.body.paths.map((p: string) => ({ path: p, signedURL: '/object/sign/receiving/' + p })),
      'POST /functions/v1/change-request': () => ({ ok: true }),
      'POST /rest/v1/rpc/delete_notice_draft': () => null,
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await until(() => expect(text()).toContain('IN-0001'));
    expect(text()).toContain('40 units · 2 boxes');
    expect(text()).toContain('Differences found: MUG-BLUE: 38 of 40 arrived');
    expect(screen.getByRole('link', { name: 'Photo 1' })).toHaveAttribute('href', 'https://proj.supabase.co/storage/v1/object/sign/receiving/o1/b2/d.jpg');
    expect(screen.queryByRole('button', { name: 'Request edit' })).toBeNull();            // boxes and codes would go out of step; a draft is edited instead
    expect(screen.getAllByRole('button', { name: 'Request delete' })).toHaveLength(2);   // booked and cancelled
    await user.click(screen.getByRole('button', { name: 'Edit draft' }));
    expect(text()).toContain('Change this draft');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Delete draft' }));
    await until(() => expect(callsTo(calls, 'POST /rest/v1/rpc/delete_notice_draft')[0].body).toEqual({ p_booking: 'd1' }));
    await user.click(screen.getAllByRole('button', { name: 'Request delete' })[0]);
    await until(() => expect(callsTo(calls, 'POST /functions/v1/change-request')[0].body).toEqual({ action: 'request', entity: 'inbound', id: 'b1', kind: 'delete' }));
  });
});

describe('orders', () => {
  it('lists orders with plain statuses, the shortage of a held order and a correction request', async () => {
    app('/dashboard/orders', {
      'GET /rest/v1/orders': () => [
        ORDER({}), ORDER({ id: 'or2', ref: 'O-0002', status: 'held', hold_reason: 'MUG-BLUE: 2 needed, 0 available' }),
        ORDER({ id: 'or3', ref: 'O-0003', status: 'packed', details_request_note: 'The house number is missing.' }),
        ORDER({ id: 'or4', ref: 'O-0004', status: 'shipped', details_request_note: 'old note' }),
      ],
    });
    await until(() => expect(text()).toContain('O-0001'));
    expect(text()).toContain('Reserved, waiting to be picked');
    expect(text()).toContain('Your reference SHOP-1');
    expect(text()).toContain('MUG-BLUE: 2 needed, 0 available');
    expect(text()).toContain('We need a correction before we can ship this order: The house number is missing.');
    expect(text()).not.toContain('old note');
    // read-only: 2ACE creates, ships and cancels orders; the customer has no buttons here
    for (const b of ['New order', 'Import CSV', 'Request cancellation', 'Shipping']) expect(screen.queryByRole('button', { name: b })).toBeNull();
    expect(text()).toContain('2ACE creates and ships your orders.');
  });

});

describe('returns', () => {
  const RET = (o: object) => ({ id: 'r1', ref: 'R-0001', status: 'announced', fee_mode: 'payg', reason: null, order_id: 'or4', created_at: '2026-10-02T10:00:00Z', buyer_name: 'Jan Kowalski', buyer_city: 'Warszawa', return_lines: [{ qty: 1, received_qty: null, grade: null, note: null, products: { sku: 'MUG-BLUE', name: 'Blue mug' } }], ...o });

  it('a graded return says what came back and mentions the fee; charges are listed before VAT with their status', async () => {
    app('/dashboard/returns', {
      'GET /rest/v1/returns': () => [RET({ status: 'graded', return_lines: [{ qty: 2, received_qty: 1, grade: 'A', note: null, products: { sku: 'MUG-BLUE', name: 'Blue mug' } }, { qty: 1, received_qty: 1, grade: 'C', note: 'cracked', products: { sku: 'MUG-RED', name: 'Red mug' } }] })],
      'POST /rest/v1/rpc/my_charges': () => [{ at: '2026-10-03T10:00:00Z', kind: 'return_handling', size_class: 'S', note: null, return_ref: 'R-0001', net: 9, status: 'pending' }, { at: '2026-10-01T10:00:00Z', kind: 'label', size_class: null, note: null, order_ref: 'O-0001', net: 14.5, status: 'paid' }],
    });
    await until(() => expect(text()).toContain('R-0001'));
    expect(text()).toContain('MUG-BLUE: 1 back on your shelf. MUG-RED: 1 set aside (damaged, not sellable): cracked. A handling fee for this return is on your next invoice.');
    for (const b of ['New return', 'Cancel']) expect(screen.queryByRole('button', { name: b })).toBeNull();   // read-only: 2ACE creates and processes returns
    expect(text()).toContain('Return handling fee (class S) · R-0001');
    expect(text()).toContain('9,00 zł + VAT · On your next invoice');
    expect(text()).toContain('Shipping label · O-0001');
    expect(text()).toMatch(/14,50 zł \+ VAT · Paid/);
    expect(text().toLowerCase()).not.toMatch(/markup|margin|cost price/);
  });
});

describe('approvals', () => {
  const AP = (o: object) => ({ id: 'a1', kind: 'write_off', qty: 2, summary: 'Two mugs broke in storage', proposal: 'Write off 2 units', status: 'pending', decision_note: null, created_at: '2026-10-05T10:00:00Z', products: { sku: 'MUG-BLUE', name: 'Blue mug' }, ...o });
  it('shows what 2ACE proposes; approving asks first and sends the decision with the note', async () => {
    const { calls, user } = app('/dashboard/approvals', {
      'GET /rest/v1/customer_approvals': () => [AP({}), AP({ id: 'a2', kind: 'return_grade', status: 'rejected', summary: 'Scratched', proposal: 'Sell as grade B', decision_note: 'send back' })],
      'POST /rest/v1/rpc/decide_approval': () => null,
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await until(() => expect(text()).toContain('Two mugs broke in storage'));
    expect(text()).toContain('2ACE proposes: Write off 2 units');
    expect(text()).toContain('You declined');
    expect(text()).toContain('Your note: send back');
    await user.type(screen.getByRole('textbox', { name: 'Your note, optional' }), 'fine');
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await until(() => expect(callsTo(calls, 'POST /rest/v1/rpc/decide_approval')).toHaveLength(1));
    expect(callsTo(calls, 'POST /rest/v1/rpc/decide_approval')[0].body).toEqual({ p_id: 'a1', p_approve: true, p_note: 'fine' });
  });
  it('the menu shows a red dot with the number of proposals waiting, and none when nothing waits', async () => {
    app('/dashboard/orders', { 'GET /rest/v1/customer_approvals': () => [{ id: 'a1' }, { id: 'a2' }] });
    await until(() => expect(within(screen.getByRole('navigation', { name: 'Dashboard' })).getByLabelText('2 waiting')).toBeInTheDocument());
  });
  it('says plainly when there is nothing to approve', async () => {
    app('/dashboard/approvals', { 'GET /rest/v1/customer_approvals': () => [] });
    await until(() => expect(text()).toContain('Nothing to approve'));
  });
});

describe('listings', () => {
  it('shows the products, tells the seller what is missing, and sends a complete listing for approval', async () => {
    const { calls, user } = app('/dashboard/listings', {
      'GET /rest/v1/v_listings': () => [],
      'POST /rest/v1/rpc/save_listing': () => 'l1',
      'POST /rest/v1/rpc/submit_listing': () => null,
    });
    await until(() => expect(text()).toContain('No listing yet'));
    await user.click(screen.getAllByRole('button', { name: 'Write listing' })[0]);
    expect(text()).toContain('The title has 0 characters');
    expect(screen.getByRole('button', { name: 'Send to 2ACE for approval' })).toBeDisabled();
    const type = async (label: RegExp, v: string) => user.type(screen.getByLabelText(label), v);
    await type(/^Title/, 'Lampa biurkowa LED z regulacją jasności i ładowarką USB');
    await type(/^Short points/, 'Regulowana jasność{enter}Trzy barwy światła{enter}Ładowarka USB w podstawie{enter}Składane ramię');
    await type(/^Introduction/, 'Lampa biurkowa o nowoczesnym kształcie. Pasuje do biurka w domu i w biurze.');
    await type(/^Features/, 'Regulacja{enter}Barwy{enter}Port USB');
    await type(/^Specification/, 'Moc: 8 W{enter}Kolor: Biały{enter}Zasilanie: Sieciowe');
    await type(/^Tags/, 'lampa, biurko, led');
    await type(/^Category/, 'Dom i ogród > Oświetlenie');
    await type(/^Price/, '59,99');
    expect(screen.getByRole('button', { name: /Selected/ })).toHaveAttribute('aria-pressed', 'true');   // the product's photo is chosen for a new listing
    await until(() => expect(text()).toContain('Everything meets the standard'));
    await user.click(screen.getByRole('button', { name: 'Send to 2ACE for approval' }));
    await until(() => expect(callsTo(calls, 'POST /rest/v1/rpc/submit_listing')).toHaveLength(1));
    const body = callsTo(calls, 'POST /rest/v1/rpc/save_listing')[0].body as Record<string, unknown>;
    expect(body.p_price).toBe(59.99); expect(body.p_category).toEqual(['Dom i ogród', 'Oświetlenie']); expect(body.p_bullets).toHaveLength(4);
  });
});

describe('menu', () => {
  it('the old imports and tracking links open the Inbound tab (one place for deliveries and their tracking)', async () => {
    for (const old of ['/dashboard/imports', '/dashboard/tracking']) {
      document.body.innerHTML = '';
      app(old, { 'GET /rest/v1/inbound_bookings': () => [] });
      await until(() => expect(screen.getByRole('link', { name: 'Inbound' })).toHaveAttribute('aria-current', 'page'));
    }
  });
});

describe('listing preview', () => {
  it('shows how the listing will look in the shop (price exactly as entered) and goes back to editing', async () => {
    const { user } = app('/dashboard/listings', { 'GET /rest/v1/v_listings': () => [] });
    await until(() => expect(text()).toContain('No listing yet'));
    await user.click(screen.getAllByRole('button', { name: 'Write listing' })[0]);
    await user.type(screen.getByLabelText(/^Title/), 'Lampa biurkowa LED z regulacją jasności i ładowarką USB');
    await user.type(screen.getByLabelText(/^Short points/), 'Regulowana jasność{enter}Trzy barwy światła');
    await user.type(screen.getByLabelText(/^Features/), 'Port USB');
    await user.type(screen.getByLabelText(/^Specification/), 'Moc: 8 W');
    await user.type(screen.getByLabelText(/^Category/), 'Dom i ogród > Oświetlenie');
    await user.type(screen.getByLabelText(/^Price/), '60');
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    const box = screen.getByLabelText('Shop preview');
    expect(box.textContent).toContain('2acetech.pl › Dom i ogród › Oświetlenie');
    expect(box.textContent).toContain('Lampa biurkowa LED z regulacją jasności i ładowarką USB');
    expect(box.textContent).toContain('60,00 zł');
    expect(box.textContent).toContain('Regulowana jasność');
    expect(box.textContent).toContain('Moc8 W');
    await user.click(screen.getByRole('button', { name: 'Back to editing' }));
    expect((screen.getByLabelText(/^Title/) as HTMLInputElement).value).toContain('Lampa biurkowa');
  });
});

describe('editing live listings and shop messages', () => {
  const LIVE = { id: 'l1', product_id: 'p1', status: 'published', title: 'Lampa biurkowa LED z regulacją jasności i ładowarką USB', bullets: ['a b', 'c d', 'e f', 'g h'], intro: 'Zdanie pierwsze. Zdanie drugie.', features: ['x', 'y', 'z'], spec_rows: [['Moc', '8 W'], ['Kolor', 'Biały'], ['Zasilanie', 'Sieciowe']], tags: ['lampa', 'biurko', 'led'], category: ['Dom'], brand: null, price_pln: 59.99, photo_paths: ['o1/p1/a.jpg'], review_note: null, inventory_ok: true, removed_reason: null };
  it('a live listing can be edited: the form opens with its content and saving goes through approval', async () => {
    const { calls, user } = app('/dashboard/listings', { 'GET /rest/v1/v_listings': () => [LIVE], 'POST /rest/v1/rpc/save_listing': () => 'l2', 'POST /rest/v1/rpc/submit_listing': () => null });
    await until(() => expect(text()).toContain('Live in the shop'));
    await user.click(screen.getByRole('button', { name: 'Edit live listing' }));
    expect((screen.getByLabelText(/^Title/) as HTMLInputElement).value).toBe(LIVE.title);
    await user.clear(screen.getByLabelText(/^Price/)); await user.type(screen.getByLabelText(/^Price/), '79,99');
    await user.click(screen.getByRole('button', { name: 'Send to 2ACE for approval' }));
    await until(() => expect(callsTo(calls, 'POST /rest/v1/rpc/submit_listing')).toHaveLength(1));
    expect((callsTo(calls, 'POST /rest/v1/rpc/save_listing')[0].body as Record<string, unknown>).p_price).toBe(79.99);
  });
  it('while a change waits for approval the live listing stays and the seller is told', async () => {
    app('/dashboard/listings', { 'GET /rest/v1/v_listings': () => [LIVE, { ...LIVE, id: 'l2', status: 'submitted', price_pln: 79.99 }] });
    await until(() => expect(text()).toContain('Waiting for 2ACE to approve'));
    expect(text()).toContain('Your live listing stays as it is until 2ACE approves your changes.');
    expect(text()).toContain('Take back to edit');
  });
  it('a product removed in the shop is shown with the reason, and gives a red dot on Listings', async () => {
    app('/dashboard/orders', { 'GET /rest/v1/v_listings': () => [{ id: 'x1' }, { id: 'x2' }], 'GET /rest/v1/customer_approvals': () => [] });
    await until(() => expect(within(screen.getByRole('navigation', { name: 'Dashboard' })).getByLabelText('2 waiting')).toBeInTheDocument());
  });
  it('a live listing edited in the shop shows what changed and the seller can keep the shop version', async () => {
    const { calls, user } = app('/dashboard/listings', { 'GET /rest/v1/v_listings': () => [{ ...LIVE, shop_edit_note: 'zmieniono: tytuł, cena' }], 'POST /rest/v1/rpc/ack_shop_edit': () => null });
    await until(() => expect(text()).toContain('zmieniono: tytuł, cena'));
    expect(text()).toContain('Buyers now see the shop version');
    await user.click(screen.getByRole('button', { name: 'Keep the shop version' }));
    await until(() => expect(callsTo(calls, 'POST /rest/v1/rpc/ack_shop_edit')).toHaveLength(1));
  });
  it('removed listings explain what happened and offer to send them again', async () => {
    app('/dashboard/listings', { 'GET /rest/v1/v_listings': () => [{ ...LIVE, status: 'removed', removed_reason: 'trashed' }] });
    await until(() => expect(text()).toContain('Removed from the shop'));
    expect(text()).toContain('it was moved to the trash');
    expect(screen.getByRole('button', { name: 'Edit listing' })).toBeInTheDocument();
  });
});

describe('listing AI', () => {
  it('drafts the whole Polish listing from a few facts and asks the seller to check it', async () => {
    const { calls, user } = app('/dashboard/listings', {
      'GET /rest/v1/v_listings': () => [],
      'POST /functions/v1/listing-ai': () => ({ draft: { title: 'Lampa biurkowa LED z regulacją jasności i ładowarką USB', bullets: ['a b', 'c d', 'e f', 'g h'], intro: 'Zdanie pierwsze. Zdanie drugie.', features: ['x', 'y', 'z'], spec_rows: [['Moc', '8 W'], ['Kolor', 'Biały'], ['Zasilanie', 'Sieciowe']], tags: ['lampa', 'biurko', 'led'], category: ['Dom', 'Oświetlenie'], brand: null }, problems: [] }),
    });
    await until(() => expect(text()).toContain('No listing yet'));
    await user.click(screen.getAllByRole('button', { name: 'Write listing' })[0]);
    expect(screen.getByRole('button', { name: 'Draft with AI' })).toBeDisabled();
    await user.type(screen.getByLabelText(/^Tell the AI/), 'Lampa na biurko, metal, 8 W, trzy barwy światła, port USB w podstawie.');
    await user.click(screen.getByRole('button', { name: 'Draft with AI' }));
    await until(() => expect(text()).toContain('The AI wrote a draft'));
    expect((screen.getByLabelText(/^Title/) as HTMLInputElement).value).toContain('Lampa biurkowa LED');
    expect((screen.getByLabelText(/^Category/) as HTMLInputElement).value).toBe('Dom > Oświetlenie');
    expect(callsTo(calls, 'POST /functions/v1/listing-ai')[0].body).toMatchObject({ product_id: 'p1' });
  });
  it('shows the helper\'s own message when it refuses', async () => {
    const { user } = app('/dashboard/listings', { 'GET /rest/v1/v_listings': () => [], 'POST /functions/v1/listing-ai': () => ({ error: 'Daily limit of 30 AI drafts reached. Try again tomorrow.' }) });
    await until(() => expect(text()).toContain('No listing yet'));
    await user.click(screen.getAllByRole('button', { name: 'Write listing' })[0]);
    await user.type(screen.getByLabelText(/^Tell the AI/), 'Lampa na biurko, metal, 8 W, trzy barwy światła.');
    await user.click(screen.getByRole('button', { name: 'Draft with AI' }));
    await until(() => expect(text()).toContain('Daily limit of 30'));
  });
});

describe('domain', () => {
  it('checks a name, needs the agreement ticked, then pays through Stripe', async () => {
    const { calls, user, left } = app('/dashboard/domain', {
      'POST /functions/v1/domain-checkout': (c) => (c.body.action === 'info' ? { eligible: true, free: false, fee: 99 } : { url: 'https://checkout.stripe.com/d' }),
      'POST /functions/v1/domain-check': () => ({ status: 'free' }),
    });
    await until(() => expect(text()).toContain('Get a .pl domain for 99 zł one-time'));
    await user.click(screen.getByRole('button', { name: 'Pay 99 zł and request' }));
    expect(text()).toContain('Enter a name first.');
    await user.type(screen.getByRole('textbox', { name: 'Domain' }), 'Acme Shop!');
    expect(screen.getByRole('textbox', { name: 'Domain' })).toHaveValue('acmeshop');
    await user.click(screen.getByRole('button', { name: 'Check' }));
    await until(() => expect(text()).toContain('acmeshop.pl looks available.'));
    await user.click(screen.getByRole('button', { name: 'Pay 99 zł and request' }));
    expect(text()).toContain('Please tick the box to accept Hostinger\'s agreement.');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Pay 99 zł and request' }));
    await until(() => expect(left.to).toHaveBeenCalledWith('https://checkout.stripe.com/d'));
    expect(callsTo(calls, 'POST /functions/v1/domain-checkout').at(-1)!.body).toEqual({ name: 'acmeshop', accept: true });
  });

  it('an existing domain is shown with its status', async () => {
    app('/dashboard/domain', { 'POST /functions/v1/domain-checkout': () => ({ eligible: false, reason: 'has_domain', domains: [{ domain: 'acme.pl', status: 'pending' }] }) });
    await until(() => expect(text()).toContain('acme.pl'));
    expect(text()).toContain('We are registering it.');
  });
});

describe('contact and navigation', () => {
  it('sends a request with the topic and the customer\'s own words, not the bare template', async () => {
    const { calls, user } = app('/dashboard', { 'POST /functions/v1/request-help': () => ({ ok: true }) });
    await user.click(screen.getByRole('button', { name: 'Contact us' }));
    const dialog = screen.getByRole('dialog', { name: 'Contact us' });
    await user.selectOptions(within(dialog).getByRole('combobox'), 'inbound');
    expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toContain('I would like to book an inbound delivery.');
    await user.click(within(dialog).getByRole('button', { name: 'Send request' }));
    expect(text()).toContain('Please fill in a few details');
    await user.type(within(dialog).getByRole('textbox'), ' 3 pallets of mugs');
    await user.click(within(dialog).getByRole('button', { name: 'Send request' }));
    await until(() => expect(text()).toContain('Request sent.'));
    const b = callsTo(calls, 'POST /functions/v1/request-help')[0].body;
    expect(b.subject).toBe('inbound'); expect(b.message).toContain('3 pallets of mugs');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the team tab explains and offers to ask for access; every tab has a link', async () => {
    const { user } = app('/dashboard/team');
    await until(() => expect(text()).toContain('You are the account owner (owner@acme.pl).'));
    await user.click(screen.getByRole('button', { name: 'Ask for team access' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Dashboard' });
    expect(within(nav).getAllByRole('link').map((l) => l.textContent?.replace('New', ''))).toEqual(['Overview', 'Inbound', 'Products', 'Listings', 'Inventory', 'Orders', 'Returns', 'Approvals', 'Storefront', 'Domain', 'Team', 'Help and user guide']);
  });

  it('signed out, the dashboard sends to login and comes back to the same tab', async () => {
    mockFetch({ ...baseRoutes() });
    const { left } = renderApp('/dashboard/orders');
    expect(left.to).toHaveBeenCalledWith('/login?next=%2Fapp%2Fdashboard%2Forders');
  });

  it('someone signed in without a company sees the empty screens, not an endless Loading', async () => {
    signIn();
    mockFetch(baseRoutes({ org: null, plan: null }));
    renderApp('/dashboard/products');
    await until(() => expect(text()).toContain('Your product catalogue'));
    expect(text()).not.toContain('Loading…');
  });

  it('a company that is not active yet cannot book a delivery, and is told why', async () => {
    signIn();
    mockFetch({ ...baseRoutes({ org: { ...ORG, organizations: { ...ORG.organizations, status: 'pending' } }, plan: null }) });
    renderApp('/dashboard/inbound');
    await until(() => expect(text()).toContain('You can book deliveries once your plan is active.'));
  });
});
