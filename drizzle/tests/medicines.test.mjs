// 0018: one editable medicine list (what customers see = what they're charged), the AI reading limit, and
// prescription file checks.
import postgres from 'postgres';
import { prep } from './_prep.mjs';
const sql = postgres({ onnotice: () => {}, max: 20 });
const id = n => `00000000-0000-0000-0000-0000000018${String(n).padStart(2, '0')}`;
const ADM = id(1), K = id(2);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
async function as(uid, fn) {
  try { return await sql.begin(async t => { await t`select set_config('request.jwt.claim.sub', ${uid ?? ''}, true)`; await t.unsafe('set local role authenticated'); return { ok: true, v: await fn(t) }; }); }
  catch (e) { return { ok: false, err: e.message }; }
}
async function svc(fn) { try { return { ok: true, v: await sql.begin(async t => { await t.unsafe('set local role service_role'); return fn(t); }) }; } catch (e) { return { ok: false, err: e.message }; } }

await sql`truncate auth.users cascade`; await sql`delete from catalog`; await sql`delete from bookings`; await sql`delete from payments`; await sql`delete from rx_reads`;
await sql`delete from medicine_prices where id like 'm-%'`; await sql`update medicine_prices set active = true, price = 45 where id = 'm1'`;
for (const [u, r] of [[ADM, 'admin'], [K, 'senior']]) {
  await sql`insert into auth.users (id, email) values (${u}, ${u + '@x.test'})`;
  await sql`insert into user_roles (user_id, role) values (${u}, ${r})`;
}
await sql`update profiles set pincode = '560011' where id = ${K}`;
await sql`insert into catalog (kind, id, data) values ('pharmacy', 'ph-18', ${sql.json({ id: 'ph-18', name: 'Apollo', verified: true, servicePincodes: ['560011'] })})`;

// 1. The list customers see.
{
  const r = await as(K, t => t`select * from medicine_list()`);
  ok(r.ok && r.v.length >= 8 && r.v[0].id === 'm1' && r.v[0].dose === '500 mg · 30 tabs', 'customers get the medicine list with strength and pack');
  ok(!(await as(null, t => t`select * from medicine_list()`)).v?.length, 'signed-out visitors get nothing');
  ok(!(await as(K, t => t`select * from medicine_prices`)).ok, 'the table itself stays closed to customers');
}
// 2. Only admins change it.
{
  ok(!(await as(K, t => t`select admin_upsert_medicine(null, 'Fake', '', 1)`)).ok, 'customers can’t add medicines');
  ok(!(await as(K, t => t`select * from admin_medicines()`)).ok, 'customers can’t see the admin list');
  const add = await as(ADM, t => t`select admin_upsert_medicine(null, 'Pantoprazole', '40 mg · 15 tabs', 85) id`);
  ok(add.ok && /^m-/.test(add.v[0].id), 'admin adds a medicine');
  const newId = add.v[0].id;
  ok((await as(K, t => t`select * from medicine_list()`)).v.some(m => m.id === newId && m.price === 85), 'customers see it straight away');
  ok(!(await as(ADM, t => t`select admin_upsert_medicine(null, 'X', '', 0)`)).ok, 'a zero price or one-letter name is refused');
  ok((await as(ADM, t => t`select admin_upsert_medicine('m1', 'Metformin', '500 mg · 30 tabs', 50, true)`)).ok, 'admin changes a price');
  const q = await as(K, t => t`select booking_quote(${t.json({ type: 'medicine', partnerId: 'ph-18', items: [{ medicineId: 'm1', qty: 2 }] })}) q`);
  ok(q.ok && q.v[0].q.base === 100, `new price is charged (base ${q.v?.[0]?.q?.base}, want 100)`);
  await as(ADM, t => t`select admin_upsert_medicine('m1', 'Metformin', '500 mg · 30 tabs', 50, false)`);
  ok(!(await as(K, t => t`select * from medicine_list()`)).v.some(m => m.id === 'm1'), 'a hidden medicine disappears from the list');
  ok(!(await as(K, t => t`select booking_quote(${t.json({ type: 'medicine', partnerId: 'ph-18', items: [{ medicineId: 'm1', qty: 1 }] })})`)).ok, '… and can’t be ordered');
  ok((await as(ADM, t => t`select * from admin_medicines()`)).v.some(m => m.id === 'm1' && m.active === false), 'admins still see hidden ones');
  await as(ADM, t => t`select admin_upsert_medicine('m1', 'Metformin', '500 mg · 30 tabs', 45, true)`);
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
