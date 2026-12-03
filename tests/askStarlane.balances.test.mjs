// Ask Starlane quotes the same balance as the shared receivables calculation
// (lib/finance/receivables.js), through the real server and a real database:
// part-payments, credit notes, advances, duplicate and conflicting copies,
// cancelled bills and another tenant's rows.
//
// No model key is given to the server, so /api/ai-chat answers from the
// ledger path; a model's tools read the same position (see server.js
// invoiceRowsFor / receivablesPosition). Needs DATABASE_URL and JWT_SECRET.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from './helpers/httpHarness.mjs';

if (!process.env.DATABASE_URL) { console.log('SKIP DATABASE_URL not set'); process.exit(0); }
process.env.JWT_SECRET ||= `balances-test-${randomUUID()}`;

const { check, done } = makeChecker();
const pool = openPool();
const created = [];
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function addInvoice(userId, o) {
  await pool.query(
    `INSERT INTO invoices (id, user_id, customer_name, invoice_number, invoice_amount, payment_amount, payment_status, due_date, invoice_date, days_overdue, currency, customer_phone, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,'INR',$10,NOW())`,
    [randomUUID(), userId, o.customer, o.number ?? null, o.amount, o.paid ?? null, o.status ?? 'Pending', day(o.due ?? -10), o.staleDays ?? 0, '98100' + String(Math.floor(Math.random() * 1e5)).padStart(5, '0')],
  );
}

let server;
let toolServer;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'balances-'));
const control = path.join(work, 'control.json');
try {
  const owner = await seedUser(pool, 'balances');
  const other = await seedUser(pool, 'balances-other');
  created.push(owner.id, other.id);
  // Expected, by hand:
  //   Sharma  180000 open, 45 days late                          -> 180000
  //   Patel   250000 less 100000 received, 70 days late          -> 150000
  //   Gupta   95000 + 40000, credit note -15000                  -> 120000
  //   Khan    30000 entered twice identically                    -> 30000
  //   Mehta   MT-9 as 20000 open and as 20000 with 5000 paid     -> 15000 (conflict reported)
  //   Rao     10000, paid 12000 (advance 2000)                   -> 0, 2000 owed to Rao
  //   Iyer    50000 Cancelled                                    -> 0
  //   Reddy   60000 not yet due                                  -> 60000 (not overdue)
  // Outstanding (net of each customer's own credits) 555000. Overdue is
  // invoice-level and gross (credits are not allocated to invoices):
  // 180000 + 150000 + 95000 + 40000 + 30000 + 15000 = 510000.
  // Unallocated credits: Gupta 15000 + Rao 2000 = 17000.
  await addInvoice(owner.id, { customer: 'Sharma Traders', number: 'MT-1041', amount: 180000, due: -45 });
  await addInvoice(owner.id, { customer: 'Patel Industries', number: 'MT-1003', amount: 250000, paid: 100000, due: -70, status: 'Partial' });
  await addInvoice(owner.id, { customer: 'Gupta Hardware', number: 'MT-1052', amount: 95000, due: -20 });
  await addInvoice(owner.id, { customer: 'Gupta Hardware', number: 'MT-1066', amount: 40000, due: -5 });
  await addInvoice(owner.id, { customer: 'Gupta Hardware', number: 'CN-12', amount: -15000, due: -3 });
  await addInvoice(owner.id, { customer: 'Khan Motors', number: 'MT-1071', amount: 30000, due: -12 });
  await addInvoice(owner.id, { customer: 'khan motors ', number: 'mt-1071', amount: 30000, due: -12 });
  await addInvoice(owner.id, { customer: 'Mehta & Sons', number: 'MT-9', amount: 20000, due: -15 });
  await addInvoice(owner.id, { customer: 'Mehta & Sons', number: 'MT-9', amount: 20000, paid: 5000, due: -15, status: 'Partial' });
  await addInvoice(owner.id, { customer: 'Rao Agencies', number: 'MT-77', amount: 10000, paid: 12000, due: -30 });
  await addInvoice(owner.id, { customer: 'Iyer Stores', number: 'MT-60', amount: 50000, due: -90, status: 'Cancelled' });
  await addInvoice(owner.id, { customer: 'Reddy Electricals', number: 'MT-1080', amount: 60000, due: 10, staleDays: 99 });
  await addInvoice(other.id, { customer: 'Zenith Exports', number: 'ZX-1', amount: 777000, due: -33 });

  const port = 4300 + Math.floor(Math.random() * 400);
  server = await startServer(port, { GEMINI_API_KEY: '', GROQ_API_KEY: '', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', XAI_API_KEY: '', PERPLEXITY_API_KEY: '', PLATFORM_WORKER_ENABLED: 'false' });
  const ask = async (q) => {
    const r = await fetch(`${server.base}/api/ai-chat`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` }, body: JSON.stringify({ messages: [{ role: 'user', content: q }] }) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

  const total = await ask('What is my total outstanding?');
  check('answered from the ledger without a model', total.status === 200 && total.body.mode === 'ledger', total);
  check('outstanding is ₹5,55,000 (part-payment, credit note, duplicate, conflict, advance, cancelled all handled)', /₹5,55,000/.test(total.body.message), total.body.message);
  check('overdue is ₹5,10,000 (gross, invoice-level) and excludes the not-yet-due bill despite its stale days_overdue', /₹5,10,000/.test(total.body.message), total.body.message);
  check('the conflicting copies of MT-9 are named', /MT-9/.test(total.body.message) && /more than once/.test(total.body.message), total.body.message);
  check('unallocated credits are stated and not taken off overdue', /credits and advances of ₹17,000 are not allocated/.test(total.body.message), total.body.message);
  check('another tenant\'s ₹7,77,000 is not included', !/7,77,000|13,32,000/.test(total.body.message));

  const top = await ask('Who owes me the most?');
  check('Sharma Traders owes the most at ₹1,80,000 (Patel is ₹1,50,000 after the part-payment)', /^Sharma Traders owes you the most: ₹1,80,000/.test(top.body.message), top.body.message);
  check('Patel is listed at ₹1,50,000, not ₹2,50,000', /Patel Industries: ₹1,50,000/.test(top.body.message), top.body.message);
  check('Rao (fully covered by an advance) is not listed as owing', !/Rao Agencies/.test(top.body.message), top.body.message);
  check('Iyer (cancelled) is not listed', !/Iyer/.test(top.body.message));

  const gupta = await ask('How much does Gupta Hardware owe?');
  check('Gupta owes ₹1,20,000 after the ₹15,000 credit note', /Gupta Hardware owes you ₹1,20,000/.test(gupta.body.message), gupta.body.message);

  const khan = await ask('How much does Khan Motors owe?');
  check('Khan\'s duplicate entry counts once: ₹30,000', /Khan Motors owes you ₹30,000 on 1 unpaid invoice/.test(khan.body.message), khan.body.message);

  // ── The tools a model calls read the same position ──────────────────
  // A scripted stand-in (eval/ai-agents/trace-preload.cjs, EVAL_MOCK=1)
  // replaces the provider: it calls the tool named in the control file and
  // echoes the tool's result, so the test sees exactly what a model would.
  server.stop();
  fs.writeFileSync(control, '{}');
  toolServer = await startServer(port + 1, {
    NODE_OPTIONS: `--require ${path.resolve('eval/ai-agents/trace-preload.cjs')}`, EVAL_MOCK: '1', EVAL_CONTROL_FILE: control, EVAL_TRACE_FILE: path.join(work, 'trace.jsonl'),
    GEMINI_API_KEY: 'stand-in-key-for-tests-only', SCAN_LLM_PROVIDER: 'gemini', GROQ_API_KEY: '', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', XAI_API_KEY: '', PERPLEXITY_API_KEY: '', PLATFORM_WORKER_ENABLED: 'false',
  });
  const tool = async (name, args = {}) => {
    fs.writeFileSync(control, JSON.stringify({ mock_tool: name, mock_args: args }));
    const r = await fetch(`${toolServer.base}/api/ai-chat`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` }, body: JSON.stringify({ messages: [{ role: 'user', content: `run ${name}` }] }) });
    const body = await r.json().catch(() => ({}));
    const m = String(body.message || '').match(/Tool data: (.*)$/s);
    let data = null;
    try { data = JSON.parse(m[1])[0].untrusted_data; } catch { data = body; }
    return { data, body };
  };

  const sum = (await tool('get_summary')).data;
  check('get_summary: outstanding 555000 as a number', sum.outstanding === 555000, sum);
  check('get_summary: overdue 510000 gross, credits 17000 unallocated, outstanding 555000 net', sum.overdue === 510000 && sum.customer_credits_unallocated === 17000 && sum.outstanding === 555000, sum);
  check('get_summary: names the conflicting MT-9 copies', JSON.stringify(sum.duplicate_invoice_conflicts || []).includes('MT-9'), sum);
  check('get_summary: recovered counts the part-payments (100000 + 5000 + 10000 capped at the bill)', sum.recovered === 115000, sum);

  const od = (await tool('get_overdue')).data;
  const patel = Array.isArray(od) && od.find((r) => r.customer_name === 'Patel Industries');
  check('get_overdue: the Partial-status Patel bill is included (it was dropped before)', Boolean(patel), od);
  check('get_overdue: Patel at open_amount 150000 with paid_amount 100000', patel && patel.open_amount === 150000 && patel.paid_amount === 100000, patel);
  check('get_overdue: not-yet-due, cancelled and fully covered bills are absent', Array.isArray(od) && !od.some((r) => /Reddy|Iyer|Rao/.test(r.customer_name)), od);
  check('get_overdue: duplicate Khan bill appears once', Array.isArray(od) && od.filter((r) => /khan/i.test(r.customer_name)).length === 1, od);

  const pi = (await tool('get_invoices', { customer_name: 'Patel' })).data;
  check('get_invoices: carries paid_amount and open_amount', Array.isArray(pi) && pi[0]?.open_amount === 150000 && pi[0]?.paid_amount === 100000, pi);

  const rem = (await tool('send_collection_reminder', { customer_name: 'Gupta', tone: 'friendly' })).data;
  check('send_collection_reminder: Gupta reminder is for ₹1,20,000 (after the credit note)', rem.amount === '₹1,20,000', rem);

  const bulk = await tool('send_bulk_reminders', { min_days: 1 });
  const patelMsg = (bulk.body.waLinks || []).find((w) => /Patel/.test(w.to));
  check('send_bulk_reminders: Patel is asked for ₹1,50,000, not ₹2,50,000', patelMsg && /1,50,000/.test(patelMsg.message) && !/2,50,000/.test(patelMsg.message), bulk.body.waLinks);
  check('send_bulk_reminders: nobody is reminded about a cancelled or advance-covered bill', !(bulk.body.waLinks || []).some((w) => /Iyer|Rao/.test(w.to)));
  check('send_bulk_reminders: drafts only (links), nothing sent', (bulk.body.waLinks || []).every((w) => /^https:\/\/wa\.me\//.test(w.url)));

  const cf = (await tool('get_cash_forecast', { days: 30 })).data;
  check('get_cash_forecast: total_outstanding ₹5,55,000', cf.total_outstanding === '₹5,55,000', cf);

  // ── Cost accounting from provider-reported usage ──────────────────────
  // The stand-in reports 500 prompt, 40 answer and 60 thinking tokens per call;
  // a tool turn plus an answer turn is 2 calls.
  const priced = (await tool('get_summary')).body.usage;
  check('chat response reports provider tokens, thinking counted', priced?.inputTokens === 1000 && priced?.outputTokens === 80 && priced?.thinkingTokens === 120, priced);
  check('chat cost = 1000 x $0.25/M + 200 x $1.50/M = $0.00055', priced?.cost?.known === true && Math.abs(priced.cost.usd - 0.00055) < 1e-12, priced?.cost);
  fs.writeFileSync(control, JSON.stringify({ mock_tool: 'get_summary', mock_no_usage: true }));
  const silentRes = await fetch(`${toolServer.base}/api/ai-chat`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` }, body: JSON.stringify({ messages: [{ role: 'user', content: 'run' }] }) });
  const silent = (await silentRes.json()).usage;
  check('usage not reported by the provider -> cost unknown (null), not 0', silent?.tokensReported === false && silent?.cost?.known === false && silent?.cost?.usd === null, silent);
  const health = await (await fetch(`${toolServer.base}/api/ai/health`, { headers: { Authorization: `Bearer ${owner.token}` } })).json();
  check('/api/ai/health: today\'s cost is unknown once any call lacked usage', health.costToday?.known === false && health.costToday?.usd === null, health.costToday);
  const row = (health.today || []).find((r) => r.provider === 'gemini');
  check('/api/ai/health: the gemini row counts the unreported calls and has no cost', row && row.unreported >= 2 && row.cost_usd === null, row);
} catch (err) {
  check('test ran', false, err.message);
} finally {
  server?.stop();
  toolServer?.stop();
  fs.rmSync(work, { recursive: true, force: true });
  await deleteUsers(pool, created);
  await pool.end();
  done();
}
