// Hyper-request testing (0016): the same request fired many times at the same moment, on separate database
// connections, the way double taps, network retries or a deliberate flood would arrive. Each case checks that
// exactly the right number succeed and that nothing is counted twice.
import postgres from 'postgres';
import { prep } from './_prep.mjs';
const sql = postgres({ onnotice: () => {}, max: 40 });
const id = n => `00000000-0000-0000-0000-0000000016${String(n).padStart(2, '0')}`;
const K = id(1), A = id(2), C = id(3), ADM = id(4), O = id(5);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
async function as(uid, fn) {
  try { return await sql.begin(async t => { await t`select set_config('request.jwt.claim.sub', ${uid ?? ''}, true)`; await t.unsafe('set local role authenticated'); return { ok: true, v: await fn(t) }; }); }
  catch (e) { return { ok: false, err: e.message }; }
}
async function svc(fn) { try { return { ok: true, v: await sql.begin(async t => { await t.unsafe('set local role service_role'); return fn(t); }) }; } catch (e) { return { ok: false, err: e.message }; } }
/** Fire n copies of a request at once; returns how many succeeded and the results. */
const burst = async (n, f) => { const r = await Promise.all(Array.from({ length: n }, (_, i) => f(i))); return { wins: r.filter(x => x.ok).length, r }; };

await sql`truncate auth.users cascade`; await sql`delete from catalog`; await sql`delete from bookings`; await sql`delete from payments`; await sql`delete from care_items`;
await sql`delete from otp_requests`; await sql`delete from otp_codes`;
for (const [u, r] of [[K, 'senior'], [A, 'family'], [C, 'partner'], [ADM, 'admin'], [O, 'senior']]) {
  await sql`insert into auth.users (id, email) values (${u}, ${u + '@x.test'})`;
  await sql`insert into user_roles (user_id, role) values (${u}, ${r})`;
}
await sql`update profiles set pincode = '560011' where id in (${K}, ${O})`;
await sql`insert into family_links (family_id, senior_id) values (${A}, ${K})`;
await sql`insert into catalog (kind, id, data) values ('coach', 'co-1', ${sql.json({ id: 'co-1', name: 'Meera', verified: true, ownerId: C, servicePincodes: ['560011'], price: 299, slots: ['07:00', '10:00', '16:00'] })})`;
const at = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const draft = (bid, when, extra = {}) => ({ id: bid, type: 'fitness', partnerId: 'co-1', partnerName: 'Meera', status: 'confirmed', when, title: 'Yoga · Home visit', ...extra });
const insert = (u, d) => as(u, t => t`insert into bookings (id, senior_id, booked_by, data) values (${d.id}, ${K}, ${u}, ${t.json(d)})`);

// 1. Ten people (or ten taps) booking the same slot at once, each with their own payment: one wins.
{
  const when = at(30);
  const ds = []; for (let i = 0; i < 10; i++) ds.push(await prep(sql, draft('slot' + i, when), K, K));
  const { wins } = await burst(10, i => insert(K, ds[i]));
  const n = (await sql`select count(*)::int n from bookings where data->>'when' = ${when} and data->>'status' <> 'cancelled'`)[0].n;
  ok(wins === 1 && n === 1, `same slot ×10 at once → exactly one booking (${wins} accepted, ${n} saved)`);
  const used = (await sql`select count(*)::int n from payments where id = any(${ds.map(d => d.upiRef)}) and booking_id is not null`)[0].n;
  ok(used === 1, 'only the winning payment is tied to a booking; the other nine stay unused for refund/reuse');
}

// 2. The same payment sent for several bookings at once: used once.
{
  const d0 = await prep(sql, draft('pay0', at(31)), K, K);
  const { wins } = await burst(8, i => insert(K, { ...d0, id: 'pay' + i, when: at(31 + i * 24) }));
  ok(wins === 1, `one payment, 8 bookings at once → ${wins} accepted (want 1)`);
}

// 3. The same booking (same id) sent 10 times: saved once.
{
  const d = await prep(sql, draft('dup', at(55)), K, K);
  const { wins } = await burst(10, () => insert(K, d));
  ok(wins === 1 && (await sql`select count(*)::int n from bookings where id = 'dup'`)[0].n === 1, `same booking ×10 → saved once (${wins} accepted)`);
}

// 4. The last pack credit, spent by 10 bookings at once (different slots): one gets it, none go negative.
{
  const sub = { id: 's1', seniorId: K, coachId: 'co-1', sessions: 4, remaining: 1, starts: at(-1), ends: at(24 * 20), cancelled: false };
  await sql`insert into care_items (id, kind, senior_id, data) values ('s1', 'subscription', ${K}, ${sql.json(sub)})`;
  const ds = []; for (let i = 0; i < 10; i++) ds.push(await prep(sql, draft('cr' + i, at(80 + i * 24), { subscriptionId: 's1', amount: 0 }), K, K, { keepAmount: true }));
  const { wins } = await burst(10, i => insert(K, ds[i]));
  const left = (await sql`select (data->>'remaining')::int n from care_items where id = 's1'`)[0].n;
  ok(wins === 1 && left === 0, `last credit ×10 at once → ${wins} booked, ${left} left (want 1 and 0)`);
}

// 5. Cancelling the same credit booking 10 times at once: the credit comes back once.
{
  const won = (await sql`select id from bookings where data->>'subscriptionId' = 's1'`)[0].id;
  await burst(10, () => as(K, t => t`update bookings set data = data || '{"status": "cancelled"}' where id = ${won}`));
  const left = (await sql`select (data->>'remaining')::int n from care_items where id = 's1'`)[0].n;
  ok(left === 1, `cancel ×10 at once → credit returned once (remaining ${left}, want 1)`);
  const p = await prep(sql, draft('cx', at(130)), K, K);
  await insert(K, p);
  await burst(10, () => as(A, t => t`update bookings set data = data || '{"status": "cancelled"}' where id = 'cx'`));
  ok((await sql`select payout from payments where booking_id = 'cx'`)[0].payout === 'refund_due', 'a paid booking cancelled ×10 is owed one refund');
}

// 6. Ten reviews of the same session at once: one is kept.
{
  const d = await prep(sql, draft('rv', at(140)), K, K);
  await insert(K, d);
  await sql`update bookings set data = data || '{"status": "completed"}' where id = 'rv'`;
  const full = { rating: 4, text: 'Kind and on time', punctuality: 5, safety: 4, explanation: 4 };
  const { wins } = await burst(10, i => as(i % 2 ? A : K, t => t`update bookings set data = data || ${t.json({ review: { ...full, text: 'Review ' + i } })} where id = 'rv'`));
  ok(wins === 1, `review ×10 at once → ${wins} accepted (want 1)`);
}

// 7. Partner taps "Arrived" 10 times: one step forward, one alert.
{
  const d = await prep(sql, draft('st', at(150)), K, K);
  await insert(K, d);
  const before = (await sql`select count(*)::int n from notices where user_id = ${K}`)[0].n;
  const { wins } = await burst(10, () => as(C, t => t`select partner_update_status('st', 'in_progress')`));
  const after = (await sql`select count(*)::int n from notices where user_id = ${K}`)[0].n;
  ok(wins === 1 && after - before === 1, `partner status ×10 → ${wins} change, ${after - before} alert (want 1 and 1)`);
}

// 8. No-show report ×10, then two admins deciding opposite ways at once.
{
  const d = await prep(sql, draft('ns', at(160), { videoUrl: 'https://meet.example/x', title: 'Yoga · Online live' }), K, K);
  await insert(K, d);
  await sql`update bookings set data = data || ${sql.json({ when: at(-2), status: 'missed' })} where id = 'ns'`;
  const { wins } = await burst(10, () => as(A, t => t`select report_no_show('ns')`));
  const pay = (await sql`select payout, payout_before_dispute b from payments where booking_id = 'ns'`)[0];
  ok(wins === 1 && pay.payout === 'disputed' && pay.b === 'due', `no-show report ×10 → ${wins} report, payment held (was ${pay.b})`);
  const r = await burst(2, i => as(ADM, t => t`select admin_resolve_no_show('ns', ${i === 0})`));
  const final = (await sql`select payout from payments where booking_id = 'ns'`)[0].payout;
  ok(r.wins === 1 && ['refund_due', 'due'].includes(final), `two admins deciding at once → ${r.wins} decision (final: ${final})`);
}

// 9. Sessions need notice; past times are refused.
{
  const soon = await prep(sql, draft('soon', at(0.25)), K, K);
  ok(!(await insert(K, soon)).ok, 'a session 15 minutes away is refused (needs an hour’s notice)');
  const past = await prep(sql, draft('past', at(-1)), K, K);
  ok(!(await insert(K, past)).ok, 'a session in the past is refused');
}

// 10. SMS: 20 code requests for one number at once → only 3 texts allowed (limit 3 per 15 min).
{
  const { r } = await burst(20, () => svc(t => t`select otp_take('9876500010', '1.2.3.4', 'sign_in') v`));
  const allowed = r.filter(x => x.ok && x.v[0].v === null).length;
  const rows = (await sql`select count(*)::int n from otp_requests where phone = '9876500010'`)[0].n;
  ok(allowed === 3 && rows === 3, `20 SMS requests at once → ${allowed} sent, ${rows} recorded (want 3)`);
  // 25 requests from one network for different numbers → at most 20 per hour.
  const net = await burst(25, i => svc(t => t`select otp_take(${'98765001' + String(i).padStart(2, '0')}, '5.6.7.8', 'sign_in') v`));
  ok(net.r.filter(x => x.ok && x.v[0].v === null).length === 20, 'one network flooding 25 numbers → 20 texts, then blocked');
  ok(!(await as(K, t => t`select otp_take('9876500011', null, 'x')`)).ok, 'signed-in users can’t call the SMS limiter directly');
}

// 11. Guessing one code 50 times at once → only 5 guesses are checked; the code works once.
{
  const cid = '11111111-1111-1111-1111-111111111111';
  await sql`insert into otp_codes (id, phone, code_hash, expires_at) values (${cid}, '9876500012', 'h', now() + interval '10 minutes')`;
  const { r } = await burst(50, () => svc(t => t`select otp_try(${cid}, '9876500012', 5) v`));
  const checked = r.filter(x => x.ok && x.v[0].v.hash).length;
  ok(checked === 5, `50 guesses at once → ${checked} checked (want 5), the rest refused`);
  const c2 = '22222222-2222-2222-2222-222222222222';
  await sql`insert into otp_codes (id, phone, code_hash, expires_at) values (${c2}, '9876500013', 'h', now() + interval '10 minutes')`;
  const used = await burst(10, () => svc(t => t`select otp_use(${c2}) v`));
  ok(used.r.filter(x => x.ok && x.v[0].v === true).length === 1, 'the right code sent 10 times at once signs in once');
  ok((await svc(t => t`select otp_try(${c2}, '9876500013', 5) v`)).v[0].v.error === 'used', '… and is then reported as used');
  ok(!(await as(K, t => t`select otp_try(${c2}, '9876500013', 5)`)).ok, 'signed-in users can’t read code hashes');
}

// 12. Care Plan: the same payment confirmed 10 times → one plan; 4 payments at once → 4 plans back to back.
{
  await sql`delete from care_plans where senior_id = ${O}`;
  const r = await burst(10, () => svc(t => t`select record_care_plan(${O}, 'pay_same', 199, true) v`));
  ok(r.wins === 10 && (await sql`select count(*)::int n from care_plans where payment_id = 'pay_same'`)[0].n === 1, 'one payment confirmed ×10 → one Care Plan');
  await burst(4, i => svc(t => t`select record_care_plan(${O}, ${'pay_m' + i}, 199, true) v`));
  const plans = await sql`select starts, ends from care_plans where senior_id = ${O} order by starts`;
  const contiguous = plans.every((p, i) => i === 0 || p.starts.getTime() === plans[i - 1].ends.getTime());
  ok(plans.length === 5 && contiguous, `5 paid plans → ${plans.length} plans, ${contiguous ? 'back to back' : 'overlapping!'}`);
  ok(!(await as(K, t => t`select record_care_plan(${K}, 'pay_free', 0, true)`)).ok, 'customers can’t record a Care Plan themselves');
}

console.log(`${pass} passed, ${fail} failed`);
await sql.end();
