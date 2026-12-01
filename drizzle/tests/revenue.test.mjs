// Batch 6 (0011): Care Plan required, server prices, payments matched once, commission and delivery fee, payouts.
import postgres from 'postgres';
const sql = postgres({ onnotice: () => {} });
const id = n => `00000000-0000-0000-0000-0000000011${String(n).padStart(2, '0')}`;
const K = id(1), A = id(2), C = id(3), S = id(4), ADM = id(5), X = id(6);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
async function as(uid, fn) {
  try { return await sql.begin(async t => { await t`select set_config('request.jwt.claim.sub', ${uid ?? ''}, true)`; await t.unsafe('set local role authenticated'); return { ok: true, v: await fn(t) }; }); }
  catch (e) { return { ok: false, err: e.message }; }
}
await sql`truncate auth.users cascade`; await sql`delete from catalog`; await sql`delete from bookings`; await sql`delete from payments`; await sql`delete from care_plans`;
for (const [u, r] of [[K, 'senior'], [A, 'family'], [C, 'partner'], [S, 'partner'], [ADM, 'admin'], [X, 'senior']]) {
  await sql`insert into auth.users (id, email) values (${u}, ${u + '@x.test'})`;
  await sql`insert into user_roles (user_id, role) values (${u}, ${r})`;
}
await sql`update profiles set pincode = '560011', consent_at = now(), health = '{"conditions":[],"mobility":"independent"}' where id in (${K}, ${X})`;
await sql`insert into family_links (family_id, senior_id) values (${A}, ${K})`;
await sql`insert into catalog (kind, id, data) values
  ('coach', 'co-1', ${sql.json({ id: 'co-1', name: 'Meera', verified: true, ownerId: C, servicePincodes: ['560011'], price: 299 })}),
  ('kitchen', 'ki-1', ${sql.json({ id: 'ki-1', name: 'Annapoorna', verified: true, ownerId: S, servicePincodes: ['560011'] })}),
  ('dish', 'd-1', ${sql.json({ id: 'd-1', kitchenId: 'ki-1', name: 'Khichdi', price: 150 })}),
  ('pharmacy', 'ph-1', ${sql.json({ id: 'ph-1', name: 'Apollo', verified: true, servicePincodes: ['560011'] })})`;
const when = new Date(Date.now() + 2 * 86400e3).toISOString();
const quote = (u, d) => as(u, t => t`select booking_quote(${t.json(d)}) q`).then(r => r.ok ? r.v[0].q : r.err);

// Prices come from the catalogue
let q = await quote(K, { type: 'fitness', partnerId: 'co-1' });
ok(q.amount === 299 && q.commission === 36 && q.partnerShare === 263 && q.deliveryFee === 0, 'coach session: ₹299, 12% commission ₹36, coach gets ₹263');
q = await quote(K, { type: 'meal', partnerId: 'ki-1', items: [{ dishId: 'd-1', qty: 2 }] });
ok(q.amount === 330 && q.base === 300 && q.deliveryFee === 30 && q.commission === 36, 'meal: 2 × ₹150 + ₹30 delivery; commission only on food');
q = await quote(K, { type: 'medicine', partnerId: 'ph-1', items: [{ medicineId: 'm1', qty: 1 }, { medicineId: 'm3', qty: 1 }] });
ok(q.amount === 175 && q.deliveryFee === 20, 'medicines: ₹45 + ₹110 + ₹20 delivery');
q = await quote(K, { type: 'medicine', partnerId: 'ph-1', prescription: 'rx.jpg' });
ok(q.amount === 270, 'prescription order: ₹250 estimate + ₹20 delivery');
ok(typeof (await quote(K, { type: 'meal', partnerId: 'ki-1', items: [{ dishId: 'd-1', qty: 99 }] })) === 'string', 'silly quantities are refused');
ok(typeof (await quote(K, { type: 'meal', partnerId: 'ki-1', items: [{ dishId: 'nope', qty: 1 }] })) === 'string', 'dishes from another menu are refused');

// Care Plan required
const book = (u, senior, bid, extra) => as(u, t => t`insert into bookings (id, senior_id, booked_by, data) values (${bid}, ${senior}, ${u}, ${t.json({ id: bid, type: 'fitness', partnerId: 'co-1', partnerName: 'Meera', status: 'confirmed', when, title: 'Yoga', amount: 299, ...extra })})`);
const r0 = await book(K, K, 'b0', { upiRef: 'pay_x' });
ok(!r0.ok && /Care Plan/.test(r0.err), 'no booking without an active Care Plan');
ok(!(await as(K, t => t`insert into care_plans (id, senior_id, starts, ends, price) values ('cp-x', ${K}, now(), now() + interval '30 days', 199)`)).ok, 'families cannot give themselves a Care Plan');
await sql`insert into care_plans (id, senior_id, starts, ends, price, payment_id, verified) values ('cp-1', ${K}, now(), now() + interval '30 days', 199, 'pay_plan1', true)`; // server, after payment
ok((await as(A, t => t`select * from care_plans`)).v.length === 1, 'family sees the senior’s Care Plan');
ok((await as(X, t => t`select * from care_plans`)).v.length === 0, 'other seniors don’t');

// Payment matching
ok(!(await book(K, K, 'b1', { upiRef: 'pay_fake' })).ok, 'a booking without a server-recorded payment is refused');
await sql`insert into payments (id, user_id, kind, amount, base, commission, partner_kind, partner_id, partner_share, payout, verified) values
  ('pay_A1', ${K}, 'booking', 299, 299, 36, 'coach', 'co-1', 263, 'due', true),
  ('pay_A2', ${K}, 'booking', 1, 1, 0, 'coach', 'co-1', 1, 'due', true),
  ('pay_A3', ${A}, 'booking', 299, 299, 36, 'coach', 'co-1', 263, 'route', true)`;
ok(!(await book(K, K, 'b2', { upiRef: 'pay_A1', amount: 1 })).ok, 'a booking can’t claim a lower price');
ok(!(await book(K, K, 'b2', { upiRef: 'pay_A2', amount: 299 })).ok, 'a ₹1 payment can’t pay for a ₹299 session');
ok(!(await book(K, K, 'b2', { upiRef: 'pay_A3' })).ok, 'someone else’s payment can’t be used');
const ok1 = await book(K, K, 'b2', { upiRef: 'pay_A1' });
ok(ok1.ok, 'a matching payment books the session');
const [b2] = await sql`select data from bookings where id = 'b2'`;
ok(b2.data.money?.commission === 36 && b2.data.money?.partnerShare === 263, 'the booking stores the price breakdown');
ok(!(await book(K, K, 'b3', { upiRef: 'pay_A1', when: new Date(Date.now() + 3 * 86400e3).toISOString() })).ok, 'a payment can be used only once');
{ const r = await as(K, t => t`update bookings set data = data || '{"amount": 1}' where id = 'b2'`); ok(!r.ok || (await sql`select data->>'amount' a from bookings where id = 'b2'`)[0].a === '299', 'the price can’t be edited afterwards'); }
ok((await as(K, t => t`update bookings set data = (data - 'money') || '{"note": 1}' where id = 'b2'`)).ok && (await sql`select data->'money' m from bookings where id = 'b2'`)[0].m?.commission === 36, 'an older copy without the breakdown keeps the server’s breakdown');
ok(!(await as(K, t => t`update payments set payout = 'paid' where id = 'pay_A1'`)).v?.count, 'customers can’t edit payments');

// Partner earnings, cancellation, payouts
const earn = await as(C, t => t`select * from partner_earnings()`);
ok(earn.ok && earn.v.length === 1 && earn.v[0].partner_share === 263 && earn.v[0].payout === 'due', 'the coach sees their share and that it is due');
ok((await as(S, t => t`select * from partner_earnings()`)).v.length === 0, 'other partners don’t see it');
await as(K, t => t`update bookings set data = data || '{"status": "cancelled"}' where id = 'b2'`);
const [p1] = await sql`select payout from payments where id = 'pay_A1'`;
ok(p1.payout === 'refund_due', 'cancelling a paid booking marks a refund due instead of a payout');
ok(!(await as(K, t => t`select admin_mark_payout(array['pay_A1'], 'RF123', 'refunded')`)).ok, 'only admins record refunds and payouts');
ok((await as(ADM, t => t`select admin_mark_payout(array['pay_A1'], 'RF123', 'refunded') n`)).v[0].n === 1, 'admin records the refund');

// Settings and admin tools
ok(!(await as(K, t => t`select admin_set_setting('commission_pct', 1)`)).ok, 'customers can’t change the commission');
ok(!(await as(ADM, t => t`select admin_set_setting('commission_pct', 90)`)).ok, 'commission is capped at 30%');
ok((await as(ADM, t => t`select admin_set_setting('commission_pct', 15)`)).ok, 'admin changes the commission');
ok((await quote(K, { type: 'fitness', partnerId: 'co-1' })).commission === 45, 'new rate applies to new quotes');
await as(ADM, t => t`select admin_set_setting('commission_pct', 12)`);
ok((await as(ADM, t => t`select admin_grant_care_plan(${X}, 30)`)).ok, 'admin gives a free Care Plan');
ok((await as(X, t => t`select has_care_plan(${X}) h`)).v[0].h === true, '… and it is active');
ok(!(await as(ADM, t => t`select admin_set_route_account('co-1', 'bank-123')`)).ok, 'route accounts must look like acc_…');
ok((await as(ADM, t => t`select admin_set_route_account('co-1', 'acc_ABCDEF123456')`)).ok, 'admin links a Route account');
ok((await as(C, t => t`select * from partner_payout_accounts`)).v.length === 0, 'partners and customers can’t read payout accounts');

// Pack credits still book at ₹0 (Care Plan needed)
await sql`insert into care_items (id, kind, senior_id, data) values ('s1', 'subscription', ${K}, ${sql.json({ id: 's1', seniorId: K, coachId: 'co-1', remaining: 4, sessions: 4, starts: new Date(Date.now() - 3600e3).toISOString(), ends: new Date(Date.now() + 20 * 86400e3).toISOString(), cancelled: false })})`;
ok((await book(K, K, 'b4', { subscriptionId: 's1', amount: 0, when: new Date(Date.now() + 4 * 86400e3).toISOString() })).ok, 'a pack credit books at ₹0 without a new payment');

console.log(`${pass} passed, ${fail} failed`);
await sql.end(); process.exit(fail ? 1 : 0);
