// Test helper for suites written before 0011: once Batch 6 is installed, a booking also needs an active
// Care Plan, the catalogue price and a server-recorded payment. This adds them (as the server would) so the
// older suites keep testing what they were written for. Does nothing on databases without 0011.
export async function prep(sql, data, senior, by, { keepAmount = false } = {}) {
  const [{ r }] = await sql`select to_regclass('public.care_plans') r`;
  if (!r) return data;
  await sql`insert into care_plans (id, senior_id, starts, ends, price, verified)
    select ${'cp-t-' + senior}, ${senior}, now() - interval '1 hour', now() + interval '60 days', 0, true
    where exists (select 1 from auth.users where id = ${senior}) on conflict (id) do nothing`;
  if (data.type === 'medicine' && !data.items && !data.prescription) data = { ...data, prescription: 'test.jpg' };
  let q;
  try { [{ q }] = await sql`select booking_quote(${sql.json(data)}) q`; } catch { return data; }
  const out = { ...data };
  if (!keepAmount || out.amount === undefined) out.amount = q.amount;
  if (q.amount > 0 && out.amount === q.amount && !String(out.upiRef ?? '').startsWith('pay_')) {
    const pid = 'pay_t' + Math.random().toString(36).slice(2, 12);
    await sql`insert into payments (id, user_id, kind, amount, partner_id, payout, verified) values (${pid}, ${by}, 'booking', ${q.amount}, ${data.partnerId}, 'due', true)`;
    out.upiRef = pid;
  }
  return out;
}
