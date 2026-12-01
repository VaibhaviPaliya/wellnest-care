// Security hardening (0013): private partner fields, linking, booking edits, function and table access.
import postgres from 'postgres';
import { prep } from './_prep.mjs';
const sql = postgres({ onnotice: () => {} });
const id = n => `00000000-0000-0000-0000-0000000013${String(n).padStart(2, '0')}`;
const K = id(1), A = id(2), P = id(3), ADM = id(4), Q = id(5);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
async function as(uid, fn, role = 'authenticated') {
  try { return await sql.begin(async t => { await t`select set_config('request.jwt.claim.sub', ${uid ?? ''}, true)`; await t.unsafe(`set local role ${role}`); return { ok: true, v: await fn(t) }; }); }
  catch (e) { return { ok: false, err: e.message }; }
}
await sql`truncate auth.users cascade`; await sql`delete from catalog`; await sql`delete from bookings`;
for (const [u, r] of [[K, 'senior'], [A, 'family'], [P, 'partner'], [ADM, 'admin'], [Q, 'partner']]) {
  await sql`insert into auth.users (id, email) values (${u}, ${u + '@x.test'})`;
  await sql`insert into user_roles (user_id, role) values (${u}, ${r})`;
}
await sql`update profiles set phone = '9876543210', pincode = '560011' where id = ${K}`;
const listing = { id: 'th-1', name: 'Lakshmi', verified: true, ownerId: P, servicePincodes: ['560011'], licence: 'LIC-123', contactPhone: '9000000001', address: { line: '12 Home St', city: 'Bengaluru', state: 'Karnataka', pincode: '560011' }, reviewNote: 'ok', pickupLat: 12.9, services: [{ id: 'sv-1', name: 'Massage', minutes: 60, price: 900 }], slots: ['10:00'] };
await sql`insert into catalog (kind, id, data) values ('therapist', 'th-1', ${sql.json(listing)}), ('coach', 'co-1', ${sql.json({ id: 'co-1', name: 'Meera', verified: true, ownerId: Q, price: 299, servicePincodes: ['560011'], licence: 'X' })})`;

// 1. Private partner fields
const mine = await as(K, t => t`select data from catalog_for_me() where id = 'th-1'`);
const d = mine.v?.[0]?.data ?? {};
ok(mine.ok && d.name === 'Lakshmi' && d.services?.length === 1, 'customers still see the listing, services and prices');
ok(!('licence' in d) && !('contactPhone' in d) && !('address' in d) && !('ownerId' in d) && !('reviewNote' in d) && !('pickupLat' in d), 'licence, mobile, address, account id, notes and pickup are removed');
ok((await as(K, t => t`select id from catalog where id = 'th-1'`)).v.length === 0, 'the raw table no longer shows other partners’ listings');
ok((await as(Q, t => t`select data from catalog_for_me() where id = 'th-1'`)).v[0].data.licence === undefined, 'other partners don’t see them either');
ok((await as(P, t => t`select data from catalog_for_me() where id = 'th-1'`)).v[0].data.licence === 'LIC-123', 'the owner sees their full listing');
ok((await as(ADM, t => t`select data from catalog_for_me() where id = 'th-1'`)).v[0].data.contactPhone === '9000000001', 'admins see everything');
ok((await as(null, t => t`select * from catalog_for_me()`, 'anon')).ok === false, 'signed-out visitors get nothing');

// 2. Linking only through the server
ok(!(await as(A, t => t`select link_senior('9876543210')`)).ok, 'family can’t link a senior without the SMS code (server only)');

// 3. Bookings: only cancel and review
await sql`insert into care_plans (id, senior_id, starts, ends, price, verified) values ('cp', ${K}, now() - interval '1 hour', now() + interval '30 days', 0, true)`;
const when = new Date(Date.now() + 3 * 86400e3); when.setUTCHours(4, 30, 0, 0); // 10:00 IST
const b = await prep(sql, { id: 'b1', type: 'therapy', partnerId: 'th-1', partnerName: 'Lakshmi', serviceId: 'sv-1', status: 'confirmed', when: when.toISOString(), title: 'Massage', prescriptionData: 'data:image/png;base64,AAAA' }, K, K);
ok((await as(K, t => t`insert into bookings (id, senior_id, booked_by, data) values ('b1', ${K}, ${K}, ${t.json(b)})`)).ok, 'booking made');
await as(K, t => t`update bookings set data = data || '{"prescriptionData":"javascript:alert(1)","videoUrl":"javascript:alert(2)","title":"Hacked","partnerName":"X"}' where id = 'b1'`);
const [row] = await sql`select data from bookings where id = 'b1'`;
ok(row.data.prescriptionData === 'data:image/png;base64,AAAA' && !row.data.videoUrl && row.data.title === 'Massage', 'customers can’t swap the prescription file, links or names afterwards');
ok((await as(K, t => t`update bookings set data = data || '{"status":"cancelled"}' where id = 'b1'`)).ok && (await sql`select data->>'status' s from bookings where id = 'b1'`)[0].s === 'cancelled', 'cancelling still works');

// 4. Functions and tables
const [{ n: anonFns }] = await sql`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and has_function_privilege('anon', p.oid, 'EXECUTE')`;
ok(anonFns === 0, 'signed-out visitors can’t call any database function');
const [{ n: trig }] = await sql`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.prorettype = 'trigger'::regtype and has_function_privilege('authenticated', p.oid, 'EXECUTE')`;
ok(trig === 0, 'trigger functions can’t be called directly');
const [{ n: nopath }] = await sql`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and not exists (select 1 from unnest(coalesce(p.proconfig,'{}')) c where c like 'search_path=%')`;
ok(nopath === 0, 'every function has a fixed search_path');
const [{ n: open }] = await sql`select count(*)::int n from pg_policies where schemaname = 'public' and qual = 'true'`;
ok(open === 0, 'no access rule lets every row through (USING true)');
ok(!(await as(K, t => t`select * from app_settings`)).ok && !(await as(K, t => t`select * from medicine_prices`)).ok, 'rates and medicine prices aren’t readable as tables');
ok((await as(K, t => t`select * from app_rates()`)).v.length >= 6, 'signed-in users get the rates through app_rates()');
ok((await as(null, t => t`select * from app_rates()`, 'anon')).ok === false, '… signed-out visitors don’t');
ok((await as(K, t => t`select booking_quote('{"type":"medicine","partnerId":"ph-x","items":[]}'::jsonb)`)).err?.includes('not available') ?? false, 'prices are still worked out on the server');

console.log(`${pass} passed, ${fail} failed`);
await sql.end(); process.exit(fail ? 1 : 0);
