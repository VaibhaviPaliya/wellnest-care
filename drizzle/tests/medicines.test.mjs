// 0018 + 0019: each pharmacy's medicine list (WellNest's defaults + its own changes and additions; what customers
// see = what they're charged), the AI reading limit, and prescription file checks.
import postgres from 'postgres';
import { prep } from './_prep.mjs';
const sql = postgres({ onnotice: () => {}, max: 20 });
const id = n => `00000000-0000-0000-0000-0000000018${String(n).padStart(2, '0')}`;
const ADM = id(1), K = id(2), PH = id(3), PH2 = id(4);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
async function as(uid, fn) {
  try { return await sql.begin(async t => { await t`select set_config('request.jwt.claim.sub', ${uid ?? ''}, true)`; await t.unsafe('set local role authenticated'); return { ok: true, v: await fn(t) }; }); }
  catch (e) { return { ok: false, err: e.message }; }
}
async function svc(fn) { try { return { ok: true, v: await sql.begin(async t => { await t.unsafe('set local role service_role'); return fn(t); }) }; } catch (e) { return { ok: false, err: e.message }; } }

await sql`truncate auth.users cascade`; await sql`delete from catalog`; await sql`delete from bookings`; await sql`delete from payments`; await sql`delete from rx_reads`;
await sql`delete from pharmacy_medicines`;
for (const [u, r] of [[ADM, 'admin'], [K, 'senior'], [PH, 'partner'], [PH2, 'partner']]) {
  await sql`insert into auth.users (id, email) values (${u}, ${u + '@x.test'})`;
  await sql`insert into user_roles (user_id, role) values (${u}, ${r})`;
}
await sql`update profiles set pincode = '560011' where id = ${K}`;
await sql`insert into catalog (kind, id, data) values ('pharmacy', 'ph-18', ${sql.json({ id: 'ph-18', name: 'Apollo', verified: true, ownerId: PH, servicePincodes: ['560011'] })})`;
await sql`insert into catalog (kind, id, data) values ('pharmacy', 'ph-19', ${sql.json({ id: 'ph-19', name: 'MedPlus', verified: true, ownerId: PH2, servicePincodes: ['560011'] })})`;

// 1. Every pharmacy starts with WellNest's default list.
const list = async (u, ph) => (await as(u, t => t`select * from medicine_list(${ph})`)).v ?? [];
const quote = (ph, items) => as(K, t => t`select booking_quote(${t.json({ type: 'medicine', partnerId: ph, items })}) q`);
{
  const r = await list(K, 'ph-18');
  ok(r.length >= 8 && r[0].id === 'm1' && r[0].dose === '500 mg · 30 tabs', 'a new pharmacy shows the default list with strength and pack');
  ok((await list(K, null)).length === r.length, 'without a pharmacy, customers see the default list');
  ok((await list(null, 'ph-18')).length === 0, 'signed-out visitors get nothing');
  ok(!(await as(K, t => t`select * from pharmacy_medicines`)).ok && !(await as(K, t => t`select * from medicine_prices`)).ok, 'the tables stay closed to customers');
}
// 2. A pharmacy changes its own list only.
{
  ok(!(await as(K, t => t`select partner_upsert_medicine(null, 'Fake', '', 1)`)).ok, 'customers can’t add medicines');
  ok(!(await as(ADM, t => t`select partner_upsert_medicine(null, 'Fake', '', 1)`)).ok, 'admins don’t manage pharmacy lists any more');
  ok((await sql`select to_regprocedure('public.admin_medicines()') is null and to_regprocedure('public.admin_upsert_medicine(text,text,text,integer,boolean,integer)') is null as gone`)[0].gone, 'the admin medicine functions are removed');
  const add = await as(PH, t => t`select partner_upsert_medicine(null, 'Pantoprazole', '40 mg · 15 tabs', 85) id`);
  ok(add.ok && /^pm-/.test(add.v[0].id), 'a pharmacy adds a medicine it stocks');
  const newId = add.v[0].id;
  ok((await list(K, 'ph-18')).some(m => m.id === newId && m.price === 85), 'its customers see it straight away');
  ok(!(await list(K, 'ph-19')).some(m => m.id === newId), 'other pharmacies’ customers don’t');
  ok(!(await as(PH2, t => t`select partner_upsert_medicine(${newId}, 'Hijack', '', 1)`)).ok, 'another pharmacy can’t change it');
  ok(!(await as(PH, t => t`select partner_upsert_medicine(null, 'X', '', 0)`)).ok, 'a zero price or one-letter name is refused');
  ok((await as(PH, t => t`select partner_upsert_medicine('m1', 'Metformin', '500 mg · 30 tabs', 50, true)`)).ok, 'a pharmacy changes the price of a default medicine');
  let q = await quote('ph-18', [{ medicineId: 'm1', qty: 2 }, { medicineId: newId, qty: 1 }]);
  ok(q.ok && q.v[0].q.base === 185, `its price is charged (base ${q.v?.[0]?.q?.base}, want 2×50 + 85 = 185)`);
  q = await quote('ph-19', [{ medicineId: 'm1', qty: 2 }]);
  ok(q.ok && q.v[0].q.base === 90, 'the other pharmacy still charges the default price');
  ok(!(await quote('ph-19', [{ medicineId: newId, qty: 1 }])).ok, 'a medicine can’t be ordered from a pharmacy that doesn’t list it');
  await as(PH, t => t`select partner_upsert_medicine('m1', 'Metformin', '500 mg · 30 tabs', 50, false)`);
  ok(!(await list(K, 'ph-18')).some(m => m.id === 'm1'), 'marked “not available” → hidden from its customers');
  ok(!(await quote('ph-18', [{ medicineId: 'm1', qty: 1 }])).ok, '… and can’t be ordered there');
  ok((await as(PH, t => t`select * from my_pharmacy_medicines()`)).v.some(m => m.id === 'm1' && m.active === false && m.is_default), 'the pharmacy still sees it, marked as a default medicine');
  ok((await as(PH, t => t`select partner_reset_medicine('m1')`)).ok && (await list(K, 'ph-18')).some(m => m.id === 'm1' && m.price === 45), 'resetting brings back the default price');
  ok(!(await as(K, t => t`select * from my_pharmacy_medicines()`)).ok, 'customers can’t open a pharmacy’s medicine screen');
  await sql`delete from catalog where id = 'ph-19'`;
  ok((await sql`select count(*)::int n from pharmacy_medicines where pharmacy_id = 'ph-19'`)[0].n === 0, 'a removed pharmacy’s list is removed too');
}
// 3. AI reading limit: 10 an hour, even when fired at once.
{
  const r = await Promise.all(Array.from({ length: 15 }, () => svc(t => t`select rx_read_take(${K}) v`)));
  const allowed = r.filter(x => x.ok && x.v[0].v === null).length;
  ok(allowed === 10, `15 reads at once → ${allowed} allowed (want 10)`);
  ok(r.some(x => x.v?.[0]?.v === 'hour'), 'the rest are told to wait');
  ok(!(await as(K, t => t`select rx_read_take(${K})`)).ok, 'customers can’t call the limiter');
}
// 4. Prescription files.
{
  const base = { type: 'medicine', partnerId: 'ph-18', partnerName: 'Apollo', status: 'pending_review', when: new Date(Date.now() + 864e5).toISOString(), title: 'Prescription order', prescription: 'rx.jpg' };
  const ins = async (bid, extra) => { const d = await prep(sql, { ...base, id: bid, ...extra }, K, K); return as(K, t => t`insert into bookings (id, senior_id, booked_by, data) values (${bid}, ${K}, ${K}, ${t.json(d)})`); };
  ok((await ins('rx-ok', { prescriptionData: 'data:image/jpeg;base64,' + 'A'.repeat(4000) })).ok, 'a JPG prescription is accepted');
  ok(!(await ins('rx-html', { prescriptionData: 'data:text/html;base64,PHNjcmlwdD4=' })).ok, 'an HTML file pretending to be a prescription is refused');
  ok(!(await ins('rx-big', { prescriptionData: 'data:image/png;base64,' + 'A'.repeat(2100000) })).ok, 'a file over the size limit is refused');
}
console.log(`\n${pass} passed, ${fail} failed`);
await sql.end();
process.exit(fail ? 1 : 0);
