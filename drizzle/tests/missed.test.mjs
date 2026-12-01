// Batch 7 (0012): sessions never started become "missed" (Not attended); no-show reports; cancellation limits.
import postgres from 'postgres';
import { prep } from './_prep.mjs';
const sql = postgres({ onnotice: () => {} });
const id = n => `00000000-0000-0000-0000-0000000012${String(n).padStart(2, '0')}`;
const K = id(1), A = id(2), C = id(3), O = id(4);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
async function as(uid, fn) {
  try { return await sql.begin(async t => { await t`select set_config('request.jwt.claim.sub', ${uid ?? ''}, true)`; await t.unsafe('set local role authenticated'); return { ok: true, v: await fn(t) }; }); }
  catch (e) { return { ok: false, err: e.message }; }
}
await sql`truncate auth.users cascade`; await sql`delete from catalog`; await sql`delete from bookings`; await sql`delete from payments`; await sql`delete from notices`;
for (const [u, r] of [[K, 'senior'], [A, 'family'], [C, 'partner'], [O, 'senior']]) {
  await sql`insert into auth.users (id, email) values (${u}, ${u + '@x.test'})`;
  await sql`insert into user_roles (user_id, role) values (${u}, ${r})`;
}
await sql`update profiles set pincode = '560011' where id in (${K}, ${O})`;
await sql`insert into family_links (family_id, senior_id) values (${A}, ${K})`;
await sql`insert into catalog (kind, id, data) values ('coach', 'co-1', ${sql.json({ id: 'co-1', name: 'Meera', verified: true, ownerId: C, servicePincodes: ['560011'], price: 299 })})`;
const at = h => new Date(Date.now() + h * 3600e3).toISOString();
// Book in the future (as the customer, with a payment), then move the time into the past as the "clock".
const book = async (bid, hours) => {
  const d = await prep(sql, { id: bid, type: 'fitness', partnerId: 'co-1', partnerName: 'Meera', status: 'confirmed', when: at(48), title: 'Yoga · Online live', videoUrl: 'https://meet.example/x' }, K, K);
  const r = await as(K, t => t`insert into bookings (id, senior_id, booked_by, data) values (${bid}, ${K}, ${K}, ${t.json(d)})`);
  await sql`update bookings set data = data || ${sql.json({ when: at(hours) })} where id = ${bid}`;
  return r;
};
ok((await book('past', -2)).ok && (await book('soon', -0.5)).ok && (await book('future', 30)).ok && (await book('started', -5)).ok, 'bookings set up');
await sql`update bookings set data = data || '{"status":"in_progress"}' where id = 'started'`;
const st = async (bid) => (await sql`select data->>'status' s from bookings where id = ${bid}`)[0].s;

ok((await as(null, t => t`select close_overdue_bookings() n`)).v?.[0]?.n === 0, 'does nothing without a signed-in user');
const r = await as(A, t => t`select close_overdue_bookings() n`);
ok(r.ok && r.v[0].n === 1, 'one overdue session found');
ok(await st('past') === 'missed', 'a session never started 2 hours ago is now "missed"');
ok(await st('soon') === 'confirmed', 'a session 30 minutes late is still waiting');
ok(await st('future') === 'confirmed', 'future sessions are untouched');
ok(await st('started') === 'completed', 'a session left "started" for 5 hours is closed as completed');
ok((await sql`select count(*)::int n from notices where data->>'title' like 'Session not attended%'`)[0].n === 2, 'senior and family are told');
ok((await as(A, t => t`select close_overdue_bookings() n`)).v[0].n === 0, 'running again changes nothing');

// Cancelling to claim a refund is blocked
ok(!(await as(K, t => t`update bookings set data = data || '{"status":"cancelled"}' where id = 'past'`)).ok, 'a missed session cannot be "cancelled"');
ok(!(await as(K, t => t`update bookings set data = data || '{"status":"cancelled"}' where id = 'started'`)).ok, 'a completed session cannot be cancelled');
ok((await as(K, t => t`update bookings set data = data || '{"status":"cancelled"}' where id = 'future'`)).ok, 'a future session can still be cancelled');
{ const r = await as(K, t => t`update bookings set data = data || '{"noShowReportedAt":"2026-01-01"}' where id = 'past'`); ok(!r.ok || !(await sql`select data ? 'noShowReportedAt' x from bookings where id = 'past'`)[0].x, 'no-show reports go through the app button only'); }

// No-show report and partner correction
ok(!(await as(O, t => t`select report_no_show('past')`)).ok, 'other seniors cannot report it');
ok(!(await as(K, t => t`select report_no_show('soon')`)).ok, 'only missed sessions can be reported');
ok((await as(A, t => t`select report_no_show('past')`)).ok, 'family reports the coach did not come');
ok(['refund_due', 'disputed'].includes((await sql`select payout from payments where booking_id = 'past'`)[0].payout), 'the payment is held for a refund decision (0015: a dispute the admin decides)');
ok(!(await as(A, t => t`select report_no_show('past')`)).ok, 'only once');
ok(!(await as(C, t => t`select partner_update_status('past', 'completed')`)).ok, 'the coach cannot overrule a no-show report');
await book('past2', -3);
await as(K, t => t`select close_overdue_bookings()`);
ok((await as(C, t => t`select partner_update_status('past2', 'completed')`)).ok && await st('past2') === 'completed', 'the coach marks an unreported missed session as held, within a day');

console.log(`${pass} passed, ${fail} failed`);
await sql.end(); process.exit(fail ? 1 : 0);
