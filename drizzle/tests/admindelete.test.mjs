// 0017: an administrator deletes a user (any type). The server calls admin_delete_user_data after checking the
// admin's OTP, then deletes the sign-in. These tests run the same two steps against the database.
import postgres from 'postgres';
import { prep } from './_prep.mjs';
const sql = postgres({ onnotice: () => {} });
const id = n => `00000000-0000-0000-0000-0000000017${String(n).padStart(2, '0')}`;
const ADM = id(1), ADM2 = id(2), K = id(3), A = id(4), C = id(5), R = id(6), X = id(7);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
async function as(uid, fn) {
  try { return await sql.begin(async t => { await t`select set_config('request.jwt.claim.sub', ${uid ?? ''}, true)`; await t.unsafe('set local role authenticated'); return { ok: true, v: await fn(t) }; }); }
  catch (e) { return { ok: false, err: e.message }; }
}
async function svc(fn) { try { return { ok: true, v: await sql.begin(async t => { await t.unsafe('set local role service_role'); return fn(t); }) }; } catch (e) { return { ok: false, err: e.message }; } }
const del = (admin, target, reason = 'test') => svc(t => t`select public.admin_delete_user_data(${admin}, ${target}, ${reason}) as s`);
const signInGone = (u) => sql`delete from auth.users where id = ${u}`; // what auth.admin.deleteUser does

await sql`truncate auth.users cascade`; await sql`delete from catalog`; await sql`delete from bookings`; await sql`delete from payments`;
await sql`delete from care_items`; await sql`delete from admin_audit`;
for (const [u, r, phone, name] of [[ADM, 'admin', '9000001701', 'Chinmay'], [ADM2, 'admin', '9000001702', 'Second admin'], [K, 'senior', '9000001703', 'Kamala'],
  [A, 'family', '9000001704', 'Arjun'], [C, 'partner', '9000001705', 'Meera'], [R, 'delivery', '9000001706', 'Ravi'], [X, 'senior', '9000001707', 'Other senior']]) {
  await sql`insert into auth.users (id, email) values (${u}, ${u + '@x.test'})`;
  await sql`insert into user_roles (user_id, role) values (${u}, ${r})`;
  await sql`update profiles set phone = ${phone}, name = ${name}, username = ${name.toLowerCase().replace(/\s/g, '_')}, pincode = '560011' where id = ${u}`;
}
await sql`insert into family_links (family_id, senior_id) values (${A}, ${K})`;
await sql`insert into catalog (kind, id, data) values ('coach', 'co-17', ${sql.json({ id: 'co-17', name: 'Meera', verified: true, ownerId: C, servicePincodes: ['560011'], price: 299, slots: ['07:00', '10:00', '16:00'] })})`;
await sql`insert into catalog (kind, id, data) values ('plan', 'pl-17', ${sql.json({ id: 'pl-17', coachId: 'co-17', title: 'Chair yoga' })})`;
await sql`insert into catalog (kind, id, data) values ('coach', 'co-other', ${sql.json({ id: 'co-other', name: 'Vikram', verified: true, servicePincodes: ['560011'], price: 499, slots: ['07:00'] })})`;
const at = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const draft = (bid, when, partner = 'co-17') => ({ id: bid, type: 'fitness', partnerId: partner, partnerName: partner === 'co-17' ? 'Meera' : 'Vikram', status: 'confirmed', when, title: 'Yoga · Home visit' });
const book = async (senior, d) => { const p = await prep(sql, d, senior, senior); return as(senior, t => t`insert into bookings (id, senior_id, booked_by, data) values (${p.id}, ${senior}, ${senior}, ${t.json(p)})`); };

// Bookings: X has a future paid session with Meera (C) and a past completed one; K has a future one with Vikram.
ok((await book(X, draft('b-open', at(30)))).ok, 'setup: future booking with the partner');
await book(X, draft('b-done', at(54)));
await sql`update bookings set data = data || '{"status":"completed"}' where id = 'b-done'`;
ok((await book(K, draft('b-k', at(30), 'co-other'))).ok, 'setup: senior has their own future booking');

// 1. Only the server can run it; customers and admins can't call it from the app.
for (const u of [K, ADM]) {
  const r = await as(u, t => t`select public.admin_delete_user_data(${ADM}, ${X}, 'x')`);
  ok(!r.ok, `signed-in ${u === ADM ? 'admin' : 'customer'} can't call the delete function directly`);
}
ok(!(await del(K, X)).ok, 'a non-admin id passed by mistake is refused');
ok(!(await del(ADM, ADM)).ok, 'an admin can’t delete themselves here');

// 2. Deleting a partner: listing, plan, open bookings cancelled and refunded, history kept, audit written.
{
  const r = await del(ADM, C, 'Licence expired');
  ok(r.ok, 'admin deletes a partner account');
  const s = r.v?.[0]?.s ?? {};
  ok(s.cancelled_bookings === 1 && s.refunds_marked === 1 && s.listings_removed === 1 && s.dishes_and_plans_removed === 1, `summary counts are right (${JSON.stringify(s)})`);
  await signInGone(C);
  const open = (await sql`select data->>'status' s from bookings where id = 'b-open'`)[0];
  ok(open?.s === 'cancelled', 'the partner’s open booking is cancelled');
  ok((await sql`select payout from payments where booking_id = 'b-open'`)[0]?.payout === 'refund_due', '… and its payment is marked for refund');
  ok((await sql`select data->>'status' s from bookings where id = 'b-done'`)[0]?.s === 'completed', 'completed history stays with the senior');
  ok((await sql`select count(*)::int n from catalog where id in ('co-17', 'pl-17')`)[0].n === 0, 'listing and its plan are removed');
  ok((await sql`select count(*)::int n from notices where senior_id = ${X} and data->>'title' like 'Cancelled:%'`)[0].n >= 1, 'the senior is told the booking was cancelled');
  const a = (await sql`select * from admin_audit where target_id = ${C}`)[0];
  ok(a && a.action === 'delete_user' && a.target_role === 'partner' && a.reason === 'Licence expired' && /Meera/.test(a.target_label) && /xxxxx/.test(a.target_label), 'audit row records who, whom, role, reason (phone masked)');
  ok(!/9000001705/.test(JSON.stringify(a)), 'the audit row doesn’t hold the full phone number');
}

// 3. Deleting a senior: their open booking cancelled + refund marked, payments kept without the person, all else gone.
{
  const pays = (await sql`select count(*)::int n from payments where user_id = ${K}`)[0].n;
  const r = await del(ADM, K, 'Asked by family');
  ok(r.ok && r.v[0].s.cancelled_bookings === 1, 'admin deletes a senior; their open booking is cancelled first');
  ok((await sql`select payout from payments where booking_id = 'b-k'`)[0]?.payout === 'refund_due', 'their paid booking is marked for refund');
  await signInGone(K);
  ok((await sql`select count(*)::int n from profiles where id = ${K}`)[0].n === 0, 'profile and health record are gone');
  ok((await sql`select count(*)::int n from family_links where senior_id = ${K}`)[0].n === 0, 'family links are gone');
  ok((await sql`select count(*)::int n from bookings where senior_id = ${K}`)[0].n === 0, 'their bookings are gone');
  ok(pays > 0 && (await sql`select count(*)::int n from payments where booking_id = 'b-k' and user_id is null`)[0].n === 1, 'payment records are kept (financial records), unlinked from the person');
}

// 4. Deleting a delivery rider and a family member, and another admin.
{
  await sql`insert into rider_private (delivery_id, owner_user, owner_partner_id, phone, rider_user) values ('dl-17', ${ADM2}, 'ph-x', '9000001706', ${R})`;
  await sql`insert into catalog (kind, id, data) values ('delivery', 'dl-17', ${sql.json({ id: 'dl-17', name: 'Ravi', verified: true, vehicle: 'Motorbike', area: '' })})`;
  const r = await del(ADM, R);
  ok(r.ok && r.v[0].s.riders_removed === 1, 'deleting a rider removes their rider listing');
  ok((await sql`select count(*)::int n from rider_private where delivery_id = 'dl-17'`)[0].n === 0, '… and their private rider record (Aadhaar)');
  ok((await del(ADM, A)).ok, 'admin deletes a family member');
  ok((await del(ADM, ADM2)).ok, 'admin can delete another admin');
  ok((await sql`select count(*)::int n from admin_audit`)[0].n === 5, 'every deletion is in the audit log');
}

// 5. The audit log: admins read it, others don't, nobody edits it.
{
  ok((await as(ADM, t => t`select count(*)::int n from admin_audit`)).v?.[0]?.n === 5, 'admins can read the audit log');
  ok((await as(X, t => t`select count(*)::int n from admin_audit`)).v?.[0]?.n === 0, 'customers see nothing in it');
  ok(!(await as(ADM, t => t`delete from admin_audit`)).ok, 'even admins can’t delete audit rows from the app');
  ok(!(await as(ADM, t => t`update admin_audit set reason = 'x'`)).ok, '… or change them');
}

console.log(`\n${pass} passed, ${fail} failed`);
await sql.end();
process.exit(fail ? 1 : 0);
