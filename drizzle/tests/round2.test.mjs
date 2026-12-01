// Security round 2 (0015): demo accounts gone, credits server-only, no-show disputes, private links, own sessions only.
import postgres from 'postgres';
import { prep } from './_prep.mjs';
const sql = postgres({ onnotice: () => {} });
const id = n => `00000000-0000-0000-0000-0000000015${String(n).padStart(2, '0')}`;
const K = id(1), A = id(2), C = id(3), ADM = id(4), X = id(5), O = id(6);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
async function as(uid, fn) {
  try { return await sql.begin(async t => { await t`select set_config('request.jwt.claim.sub', ${uid ?? ''}, true)`; await t.unsafe('set local role authenticated'); return { ok: true, v: await fn(t) }; }); }
  catch (e) { return { ok: false, err: e.message }; }
}
await sql`truncate auth.users cascade`; await sql`delete from catalog`; await sql`delete from bookings`; await sql`delete from payments`; await sql`delete from care_items`;
for (const [u, r] of [[K, 'senior'], [A, 'family'], [C, 'partner'], [ADM, 'admin'], [X, 'family'], [O, 'senior']]) {
  await sql`insert into auth.users (id, email) values (${u}, ${u + '@x.test'})`;
  await sql`insert into user_roles (user_id, role) values (${u}, ${r})`;
}
await sql`update profiles set pincode = '560011' where id in (${K}, ${O})`;
await sql`insert into family_links (family_id, senior_id) values (${A}, ${K})`;
await sql`insert into catalog (kind, id, data) values ('coach', 'co-1', ${sql.json({ id: 'co-1', name: 'Meera', verified: true, ownerId: C, servicePincodes: ['560011'], price: 299 })})`;

// Family links can't be probed
ok((await as(X, t => t`select is_family_of(${A}, ${K}) v`)).v[0].v === false, 'an outsider can’t find out who is linked to whom');
ok((await as(A, t => t`select is_family_of(${A}, ${K}) v`)).v[0].v === true, 'the people involved still can');

// Pack credits: used and returned by the server only
const sub = { id: 's1', seniorId: K, coachId: 'co-1', sessions: 4, remaining: 4, starts: new Date(Date.now() - 3600e3).toISOString(), ends: new Date(Date.now() + 20 * 86400e3).toISOString(), cancelled: false };
await sql`insert into care_items (id, kind, senior_id, data) values ('s1', 'subscription', ${K}, ${sql.json(sub)})`;
const left = async () => (await sql`select (data->>'remaining')::int n from care_items where id = 's1'`)[0].n;
await as(K, t => t`update care_items set data = data || '{"remaining": 4}' where id = 's1'`);
const when = new Date(Date.now() + 3 * 86400e3).toISOString();
const d = await prep(sql, { id: 'b1', type: 'fitness', partnerId: 'co-1', status: 'confirmed', when, title: 'Yoga', subscriptionId: 's1', amount: 0 }, K, K, { keepAmount: true });
ok((await as(K, t => t`insert into bookings (id, senior_id, booked_by, data) values ('b1', ${K}, ${K}, ${t.json(d)})`)).ok, 'a credit booking is made');
ok(await left() === 3, 'the server uses one credit');
await as(K, t => t`update care_items set data = data || '{"remaining": 4}' where id = 's1'`);
ok(await left() === 3, 'the customer can’t give the credit back without cancelling');
await as(K, t => t`update bookings set data = data || '{"status": "cancelled"}' where id = 'b1'`);
ok(await left() === 4, 'cancelling the booking returns the credit');
ok((await as(K, t => t`update care_items set data = data || '{"cancelled": true}' where id = 's1'`)).ok && (await sql`select data->>'cancelled' c from care_items where id = 's1'`)[0].c === 'true', 'customers can still cancel a pack');

// No-show reports are disputes for the admin
const past = async (bid) => {
  const b = await prep(sql, { id: bid, type: 'fitness', partnerId: 'co-1', partnerName: 'Meera', status: 'confirmed', when: new Date(Date.now() + 48 * 3600e3).toISOString(), title: 'Yoga · Online live', videoUrl: 'https://meet.example/x' }, K, K);
  await as(K, t => t`insert into bookings (id, senior_id, booked_by, data) values (${bid}, ${K}, ${K}, ${t.json(b)})`);
  await sql`update bookings set data = data || ${sql.json({ when: new Date(Date.now() - 2 * 3600e3).toISOString() })} where id = ${bid}`;
};
await past('m1'); await past('m2'); await past('mo');
await sql`update bookings set senior_id = ${O}, booked_by = ${O} where id = 'mo'`;
ok((await as(X, t => t`select close_overdue_bookings() n`)).v[0].n === 0, 'an outsider can’t close other people’s sessions');
ok((await as(A, t => t`select close_overdue_bookings() n`)).v[0].n === 2, 'family closes only their senior’s overdue sessions');
ok((await sql`select data->>'status' s from bookings where id = 'mo'`)[0].s === 'confirmed', '… and not anybody else’s');
await as(A, t => t`select report_no_show('m1')`); await as(A, t => t`select report_no_show('m2')`);
const payout = async (bid) => (await sql`select payout from payments where booking_id = ${bid}`)[0].payout;
ok(await payout('m1') === 'disputed', 'a no-show report holds the payment instead of refunding it');
ok(!(await as(K, t => t`select admin_resolve_no_show('m1', true)`)).ok, 'customers can’t decide their own report');
ok((await as(ADM, t => t`select admin_resolve_no_show('m1', true)`)).ok && await payout('m1') === 'refund_due', 'admin approves a refund');
ok((await as(ADM, t => t`select admin_resolve_no_show('m2', false)`)).ok && await payout('m2') === 'due', 'admin can side with the partner instead');
ok(!(await as(ADM, t => t`select admin_resolve_no_show('m2', true)`)).ok, 'a decision is final');

console.log(`${pass} passed, ${fail} failed`);
await sql.end(); process.exit(fail ? 1 : 0);
